import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { acquireProcessLock } from '../tools/source-business/process-lock.mjs';
import { runtimeHarness, preparation, payload } from './fixtures/source-business-runtime-fake.mjs';

test('OS lock excludes another holder and keeps one stable backing inode', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'source-lock-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'process.lock'), first = await acquireProcessLock(path), inode = statSync(path).ino;
  await assert.rejects(acquireProcessLock(path), { code: 'scope-already-claimed' });
  first.assertHeld(); await first.release();
  const second = await acquireProcessLock(path); second.assertHeld(); await second.release(); assert.equal(statSync(path).ino, inode);
});

test('killing a Node owner releases the OS lock without deleting its backing file', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'source-lock-kill-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'process.lock'), module = new URL('../tools/source-business/process-lock.mjs', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `import {acquireProcessLock} from ${JSON.stringify(module)}; await acquireProcessLock(${JSON.stringify(path)}); console.log('ready'); setInterval(()=>{},1000);`], { stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => child.kill('SIGKILL'));
  await once(child.stdout, 'data'); const inode = statSync(path).ino;
  await assert.rejects(acquireProcessLock(path), { code: 'scope-already-claimed' });
  child.kill('SIGKILL'); await once(child, 'exit');
  let replacement;
  for (let attempt = 0; attempt < 30; attempt++) {
    try { replacement = await acquireProcessLock(path); break; } catch (error) { assert.equal(error.code, 'scope-already-claimed'); await new Promise((resolve) => setTimeout(resolve, 10)); }
  }
  assert.ok(replacement); replacement.assertHeld(); await replacement.release(); assert.equal(statSync(path).ino, inode);
});

test('invalid OS lock backing file fails closed', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'source-lock-invalid-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  await assert.rejects(acquireProcessLock(root), { code: 'process-lock-unavailable' });
});

test('unresolved scope claim blocks another workspace using the same trusted host state', async (t) => {
  const a = runtimeHarness(t); await a.prepare();
  const pending = await a.preview(preparation([payload('UNKNOWN')], 'unknown-prep')); a.server.fault = 'postcommit-loss';
  assert.equal((await a.execute(pending)).kind, 'outcome-unknown'); const count = a.server.bulkCount;
  const b = runtimeHarness(t, { stateRoot: a.stateRoot, server: a.server });
  const next = await b.preview(preparation([payload('OTHER-WORKSPACE')], 'another-prep'));
  assert.equal(next.reason, 'aggregate-outcome-unresolved'); assert.equal(a.server.bulkCount, count);
  const recovered = await a.runner.reconcile(a.target, pending.run, a.output('reconcile'));
  assert.equal(recovered.kind, 'reconciled-committed'); assert.equal(a.server.bulkCount, count);
});

test('a legacy PID marker cannot become the new OS lock or erase a durable claim', async (t) => {
  const h = runtimeHarness(t); await h.prepare(); writeFileSync(join(h.stateRoot, 'process.json'), '{"pid":999999999}\n');
  const result = await h.preview(preparation([payload('NEW')], 'next'));
  assert.equal(result.kind, 'previewed'); assert.ok(statSync(join(h.stateRoot, 'process.json')).isFile());
});

test('host state outside the workspace supports replay and refuses another workspace taking its history', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'source-host-history-'))); t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = runtimeHarness(t, { stateRoot: root }), initial = preparation(); await a.prepare(initial);
  assert.equal((await a.preview(initial)).kind, 'already-applied');
  const count = a.server.bulkCount, b = runtimeHarness(t, { stateRoot: root, server: a.server });
  const other = await b.preview(initial);
  assert.equal(other.reason, 'historical-workspace-mismatch'); assert.equal(a.server.bulkCount, count);
});
