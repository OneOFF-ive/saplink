import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { gzipSync } from 'node:zlib';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ConfigStore, type Credentials } from '../src/config.js';
import { startAdmin } from '../src/admin.js';
import { startHttp } from '../src/server.js';
import { Operations } from '../src/operations.js';

const credentials: Credentials = { get: async () => '', set: async () => {}, remove: async () => {} };
const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {
  protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'security-regression', version: '1' }
} };

test('remote access switch preserves the MCP port, stopped state and blocked hosts', async () => {
  const root = join(process.cwd(), '.saplink', 'tests');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'mcp-switch-'));
  const store = new ConfigStore(directory);
  await store.createToken();
  const runtime: { port: number; current?: Awaited<ReturnType<typeof startHttp>> } = { port: 8765 };
  const admin = await startAdmin(store, credentials, 0, undefined, undefined, {sharedRuntime: runtime});
  const url = new URL(admin.url);
  const headers = { 'X-Admin-Token': url.hash.slice(1), Origin: url.origin, 'Content-Type': 'application/json' };
  const status = async () => (await fetch(url.origin + '/api/state', { headers })).json();
  const toggle = async (remote_access: boolean) => {
    const response = await fetch(url.origin + '/api/settings/mcp-network', {
      method: 'PUT', headers, body: JSON.stringify({remote_access})
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  };
  try {
    assert.equal((await status()).mcp_bind_address, '127.0.0.1');
    await store.save({ ...await store.load(), mcp_network: {bind_address:'127.0.0.1', blocked_hosts:'blocked.example'} });
    assert.equal((await toggle(true)).restarted, false);
    assert.equal((await status()).running, false);
    assert.equal((await store.load()).mcp_network?.bind_address, '0.0.0.0');
    await toggle(false);
    runtime.current = await startHttp(store, new Operations(store, credentials), 0);
    runtime.port = (runtime.current.listener.address() as import('node:net').AddressInfo).port;
    const port = runtime.port;
    for (const enabled of [true, false]) {
      const old = runtime.current.listener;
      assert.equal((await toggle(enabled)).restarted, true);
      assert.equal(old.listening, false);
      const endpoint = runtime.current.listener.address() as import('node:net').AddressInfo;
      assert.equal(endpoint.port, port);
      assert.equal(endpoint.address, enabled ? '0.0.0.0' : '127.0.0.1');
      const state = await status();
      assert.equal(state.mcp_bind_address, endpoint.address);
      assert.ok(state.mcp_addresses.includes('127.0.0.1'));
      assert.ok(!state.mcp_addresses.includes('0.0.0.0'));
      assert.equal((await fetch('http://127.0.0.1:' + port + '/mcp')).status, 401);
      assert.equal((await toggle(enabled)).restarted, false);
      assert.equal((await store.load()).mcp_network?.blocked_hosts, 'blocked.example');
    }
  } finally {
    await admin.close();
    await runtime.current?.close();
    await rm(directory, {recursive:true,force:true});
  }
});

test('MCP LAN listener rejects only blocked or malformed hosts and retains authentication', async t => {
  const root = join(process.cwd(), '.saplink', 'tests');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'mcp-hosts-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new ConfigStore(directory);
  const operations = new Operations(store, credentials);
  await assert.rejects(startHttp(store, operations, 0, { SAPLINK_MCP_BLOCKED_HOSTS: '*.corp.example' }), /Host 黑名单/);
  const runtime = await startHttp(store, operations, 0, {
    SAPLINK_MCP_BIND_ADDRESS: '0.0.0.0', SAPLINK_MCP_BLOCKED_HOSTS: ' blocked.corp.example , 192.168.0.51 '
  });
  try {
    const { address, port } = runtime.listener.address() as import('node:net').AddressInfo;
    assert.equal(address, '0.0.0.0');
    const status = (host: string, origin?: string) => new Promise<number>((resolve, reject) => {
      const req = request(`http://127.0.0.1:${port}/mcp`, { headers: { Host: host,
        ...(origin === undefined ? {} : { Origin: origin }) } }, res => {
        res.resume();
        res.once('end', () => resolve(res.statusCode!));
      });
      req.once('error', reject);
      req.setTimeout(5000, () => req.destroy(new Error('MCP request timed out')));
      req.end();
    });
    assert.equal(await status(`127.0.0.1:${port}`), 401);
    assert.equal(await status(`SAPMCP.corp.example:${port}`), 401);
    assert.equal(await status(`192.168.0.50:${port}`), 401);
    assert.equal(await status(`other.corp.example:${port}`), 401);
    assert.equal(await status(`BLOCKED.corp.example.:${port}`), 403);
    assert.equal(await status(`192.168.0.51:${port}`), 403);
    assert.equal(await status('sapmcp.corp.example:99999'), 403);
    assert.equal(await status(`sapmcp.corp.example:${port}`, 'http://sapmcp.corp.example'), 403);
  } finally {
    await runtime.close();
  }
});

function compressedPost(url: string, headers: Record<string, string>, body: Buffer): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json',
      'Content-Encoding': 'gzip', 'Content-Length': String(body.length) } }, response => {
      response.resume();
      response.once('error', reject);
      response.once('end', () => resolve(response.statusCode!));
    });
    req.once('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('Regression request timed out')));
    req.end(body);
  });
}

test('compressed bodies with trailing garbage cannot crash either authenticated HTTP listener', async () => {
  const root = join(process.cwd(), '.saplink', 'tests');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'http-security-'));
  const store = new ConfigStore(directory);
  const { token } = await store.createToken();
  const admin = await startAdmin(store, credentials, 0);
  const mcp = await startHttp(store, new Operations(store, credentials), 0);
  const adminUrl = new URL(admin.url);
  const mcpOrigin = 'http://127.0.0.1:' + (mcp.listener.address() as { port: number }).port;
  const adminHeaders = { 'X-Admin-Token': adminUrl.hash.slice(1), Origin: adminUrl.origin };
  const mcpHeaders = { Authorization: 'Bearer ' + token, Accept: 'application/json, text/event-stream' };
  try {
    // Authentication precedes parsing, but authorized clients can reach the decoder.
    for (const [url, headers, payload] of [
      [adminUrl.origin + '/unknown-route', {}, '{}'],
      [adminUrl.origin + '/api/updates/check', {}, '{}'],
      [adminUrl.origin + '/api/connections', adminHeaders, '{}'],
      [mcpOrigin + '/mcp', mcpHeaders, JSON.stringify(initialize)]
    ] as const) {
      const body = Buffer.concat([gzipSync(Buffer.from(payload)), Buffer.from('invalid trailing frame')]);
      const status = await compressedPost(url, headers, body);
      assert.ok(status >= 200 && status < 500);
      await delay(30); // The vulnerable stream's uncaught error happened after the response.
    }
    assert.equal((await fetch(adminUrl.origin + '/api/state', { headers: adminHeaders })).status, 200);
    const response = await fetch(mcpOrigin + '/mcp', { method: 'POST', headers: { ...mcpHeaders,
      'Content-Type': 'application/json' }, body: JSON.stringify(initialize) });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).result.serverInfo.name, 'saplink');
    const settingsUrl = adminUrl.origin + '/api/settings/mcp-network';
    const settings = { bind_address: '0.0.0.0', blocked_hosts: 'blocked.example' };
    const save = (headers: Record<string, string>, data: unknown) => fetch(settingsUrl, {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(data)
    });
    assert.equal((await save({}, settings)).status, 401);
    assert.equal((await save(adminHeaders, { ...settings, bind_address: 'localhost' })).status, 400);
    assert.equal((await save(adminHeaders, settings)).status, 200);
    assert.deepEqual((await (await fetch(settingsUrl, { headers: adminHeaders })).json()).settings, settings);
    const restarted = await startHttp(new ConfigStore(directory), new Operations(store, credentials), 0, {});
    try {
      assert.equal((restarted.listener.address() as import('node:net').AddressInfo).address, '0.0.0.0');
    } finally { await restarted.close(); }
  } finally {
    await admin.close();
    await mcp.close();
    await rm(directory, { recursive: true, force: true });
  }
});
