import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { XMLParser } from 'fast-xml-parser';
import { AdtBackend } from '../src/adt.js';
import { connectionSchema } from '../src/config.js';

const owner = '/sap/bc/adt/oo/classes/zcl_demo';
const intf = '/sap/bc/adt/oo/interfaces/zif_demo';
const kinds = ['definitions', 'implementations', 'macros', 'testclasses'];

async function fixture(rejectFirstClassRead = false) {
  const drafts = new Map<string, string>();
  const creations: Record<string, any>[] = [];
  const activations: string[] = [];
  let foreign = false;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://local');
    const path = url.pathname;
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('Content-Type', 'application/xml');
    if (path.endsWith('/compatibility/graph')) {
      res.setHeader('x-csrf-token', 'test');
      res.end('<graph/>');
    } else if (path.endsWith('/oo/validation/objectname')) {
      res.end('<asx:abap xmlns:asx="http://www.sap.com/abapxml"><asx:values><DATA><CHECK_RESULT>X</CHECK_RESULT></DATA></asx:values></asx:abap>');
    } else if (req.method === 'POST' && ['/sap/bc/adt/oo/classes', '/sap/bc/adt/oo/interfaces'].includes(path)) {
      creations.push(new XMLParser({ ignoreAttributes: false }).parse(body));
      res.statusCode = 201;
      res.end();
    } else if (path === owner && url.searchParams.get('_action') === 'LOCK') {
      res.end('<asx:abap xmlns:asx="http://www.sap.com/abapxml"><asx:values><DATA><LOCK_HANDLE>class-lock</LOCK_HANDLE></DATA></asx:values></asx:abap>');
    } else if (path === owner && url.searchParams.get('_action') === 'UNLOCK') {
      res.end();
    } else if (path === owner && rejectFirstClassRead) {
      rejectFirstClassRead = false;
      res.statusCode = 400;
      res.end('<exc:exception xmlns:exc="test"><type id="ExceptionResourceWrongData"/><message>wrong input data for processing</message></exc:exception>');
    } else if (path === owner || path === intf) {
      const attrs = `xmlns:adtcore="http://www.sap.com/adt/core" adtcore:version="${url.searchParams.get('version') ?? 'active'}"`;
      const includes = ['main', ...kinds].map(kind => {
        const href = kind === 'main' ? 'source/main' : foreign ? '/sap/bc/adt/oo/classes/zother/includes/macros' : 'includes/' + kind;
        return `<class:include class:includeType="${kind}"><atom:link type="text/plain" href="${href}"/></class:include>`;
      }).join('');
      res.end(path === intf
        ? `<intf:abapInterface xmlns:intf="http://www.sap.com/adt/oo/interfaces" ${attrs} adtcore:name="ZIF_DEMO" adtcore:type="INTF/OI"/>`
        : `<class:abapClass xmlns:class="http://www.sap.com/adt/oo/classes" xmlns:atom="http://www.w3.org/2005/Atom" class:visibility="public" ${attrs} adtcore:name="ZCL_DEMO" adtcore:type="CLAS/OC">${includes}</class:abapClass>`);
    } else if (path.startsWith(owner + '/includes/') || path === owner + '/source/main') {
      if (req.method === 'PUT') {
        if (url.searchParams.get('lockHandle') !== 'class-lock') res.statusCode = 403;
        else drafts.set(path, body);
        res.end();
      } else {
        res.setHeader('Content-Type', 'text/plain');
        res.end(url.searchParams.get('version') === 'inactive' ? drafts.get(path) ?? '* original' : '* original');
      }
    } else if (path.endsWith('/logoff')) {
      res.end();
    } else if (path.endsWith('/activation')) {
      activations.push(body);
      res.statusCode = 204;
      res.end();
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const backend = new AdtBackend(connectionSchema.parse({ connection_id: randomUUID(), name: 'mock',
    base_url: 'http://127.0.0.1:' + address.port, client: '001', language: 'EN', username: 'TEST' }), 'fake');
  return { backend, creations, activations, drafts, redirect: () => { foreign = true; },
    async close() {
      try { await backend.close(); }
      finally { await new Promise<void>(resolve => server.close(() => resolve())); }
    } };
}

test('a rejected first class metadata read is retried without repeating creation', async () => {
  const f = await fixture(true);
  try {
    assert.equal(await f.backend.createOo('class', 'ZCL_DEMO', 'Example', '$TMP', undefined, () => {}), owner);
    assert.equal(f.creations.length, 1);
  } finally { await f.close(); }
});

test('ADT creates class and interface shells and verifies their identities', async () => {
  const f = await fixture();
  try {
    let dispatched = 0;
    for (const [kind, name, root, type, uri] of [
      ['class', 'ZCL_DEMO', 'class:abapClass', 'CLAS/OC', owner],
      ['interface', 'ZIF_DEMO', 'intf:abapInterface', 'INTF/OI', intf]
    ] as const) {
      assert.equal(await f.backend.createOo(kind, name, 'A & "B"', '$TMP', undefined, () => dispatched++), uri);
      const data = f.creations.at(-1)![root];
      assert.equal(data['@_adtcore:name'], name);
      assert.equal(data['@_adtcore:type'], type);
      assert.equal(data['@_adtcore:description'], 'A & "B"');
      assert.equal(data['adtcore:packageRef']['@_adtcore:name'], '$TMP');
    }
    assert.equal(dispatched, 2);
    assert.equal(f.activations.length, 0);
  } finally { await f.close(); }
});

test('class Includes are separately saved under the parent lock and activated as one reviewed set', async () => {
  const f = await fixture();
  try {
    const main = await f.backend.read(owner, 'active');
    const parts = main.class_includes!;
    assert.deepEqual(parts.map(p => p.kind), kinds);
    for (const { kind, object_uri } of parts) {
      const original = await f.backend.read(object_uri, 'active');
      assert.equal(original.source_uri, owner + '/includes/' + kind);
      const handle = await f.backend.lock(object_uri);
      await f.backend.save(original.source_uri, '* ' + kind, handle);
      await f.backend.unlock(object_uri, handle);
      assert.equal((await f.backend.read(object_uri, 'inactive')).source, '* ' + kind);
    }
    await assert.rejects(f.backend.activate(parts[0].object_uri), { code: 'ACTIVATION_SCOPE_INVALID' });
    f.drafts.set(owner + '/source/main', '* changed main');
    await assert.rejects(f.backend.activateBatch(parts), { code: 'ACTIVATION_SCOPE_INVALID' });
    assert.equal(f.activations.length, 0);
    await f.backend.activateBatch([...parts, { object_uri: owner }]);
    assert.equal(f.activations.length, 1);
    assert.equal(f.activations[0].split(owner).length, 2);
    assert.doesNotMatch(f.activations[0], /includes\//);
    f.redirect();
    await assert.rejects(f.backend.read(parts[0].object_uri, 'active'), { code: 'CAPABILITY_UNSUPPORTED' });
  } finally { await f.close(); }
});
