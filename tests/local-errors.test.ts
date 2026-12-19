import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cliFailure } from '../src/cli-output.js';
import { localPermissionError } from '../src/local-errors.js';
import { inspectLease } from '../src/lease.js';

test('permission diagnostics preserve code and stage without native command lines or paths', () => {
  const native = Object.assign(new Error('spawn secret-command EPERM'), {
    code: 'EPERM', syscall: 'spawn', path: 'private-path',
    spawnargs: ['Bearer secret-token'], stderr: 'private-content'
  });
  const error = cliFailure(localPermissionError(native, 'process_identity_inspection', 'powershell.exe'));
  assert.equal(error.code, 'EPERM');
  assert.deepEqual((error as any).details.stage, 'process_identity_inspection');
  assert.equal((error as any).details.syscall, 'spawn');
  assert.equal((error as any).details.executable, 'powershell.exe');
  assert.doesNotMatch(JSON.stringify(error), /secret|private/);
  assert.equal(cliFailure(native).code, 'EPERM');
  const missing = Object.assign(new Error('missing'), { code: 'ENOENT' });
  assert.equal(localPermissionError(missing, 'lease_file_access'), missing);
});

test('status retains permission diagnostics and preserves the existing runtime lock', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'saplink-permission-'));
  try {
    await writeFile(join(directory, 'runtime.lock'), '42');
    const status = await inspectLease(directory, 'runtime.lock', async () => {
      throw localPermissionError(Object.assign(new Error('denied'), { code: 'EPERM', syscall: 'spawn' }),
        'process_identity_inspection', 'powershell.exe');
    });
    assert.equal(status.state, 'unknown');
    assert.equal(status.diagnostic?.code, 'EPERM');
    assert.equal((status.diagnostic?.details as any).stage, 'process_identity_inspection');
    const { readFile } = await import('node:fs/promises');
    assert.equal(await readFile(join(directory, 'runtime.lock'), 'utf8'), '42');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
