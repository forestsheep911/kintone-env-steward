import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createInventoryDevelopmentDeployer } from '../tools/inventory-deployment.mjs';

import { fixture, root, json, sha, read, write, start, writes, previewed, originals } from './fixtures/inventory-recovery-chain.mjs';

test('bounded recovery keeps two returned IDs, performs 19 writes and four creates, and verifies all six', async (t) => {
  const f = await fixture(t, { firstAppId: 89143 }); const before = originals(f);
  const approved = await previewed(f); assert.equal(f.platform.calls.length, 7); assert.equal(writes(f).length, 0);
  const result = await f.execute(approved); assert.equal(result.kind, 'configuration-verified', json(result));
  assert.equal(writes(f).length, 19); assert.equal(writes(f).filter((call) => call.endpoint === '/k/v1/preview/app.json').length, 4);
  assert.ok(writes(f).every((call) => call.body.app !== f.product.app_id && call.body.apps?.[0]?.app !== f.product.app_id));
  assert.equal(f.platform.calls.length - 7, approved.requestEstimate.execution_minimum);
  const manifest = read(result.manifestPath), verification = read(result.evidencePath);
  assert.equal(verification.apps.length, 6); assert.equal(manifest.apps.length, 6);
  assert.deepEqual(manifest.apps.slice(0, 2).map((app) => app.app_id), [f.product.app_id, f.purchase.app_id]);
  assert.ok(manifest.apps.every((app) => app.phase === 'verified'));
  for (const item of verification.apps) assert.equal(sha(readFileSync(join(f.directory, `final-${item.app_id}.json`))), item.sha256);
  assert.deepEqual(originals(f), before);
  const count = writes(f).length; assert.equal((await f.execute(approved)).kind, 'refused'); assert.equal(writes(f).length, count);
});

for (const scenario of ['intent', 'response', 'order', 'extra-create', 'partial', 'target', 'manifest', 'lock', 'initial', 'native', 'readback', 'old-plan', 'old-capacity', 'duplicate-id', 'revision', 'bundle', 'product-bundle', 'new-plan', 'blueprint', 'operations']) test(`recovery refuses original or source tampering: ${scenario}`, async (t) => {
  const f = await fixture(t);
  if (scenario === 'intent') f.events[15].request_sha256 = 'a'.repeat(64);
  if (scenario === 'duplicate-id') f.events[13].binding.app_id = f.product.app_id;
  if (scenario === 'revision') f.events[5].binding.revision = f.events[2].binding.revision;
  if (scenario === 'response') f.events[13].response_sha256 = 'b'.repeat(64);
  if (scenario === 'order') [f.events[3], f.events[4]] = [f.events[4], f.events[3]];
  if (scenario === 'extra-create') f.events.splice(16, 0, { ...f.events[12] });
  if (scenario === 'target') f.events[4].target.space_id = '999';
  f.saveEvents();
  if (scenario === 'partial') writeFileSync(join(f.originalDirectory, 'journal.jsonl'), readFileSync(join(f.originalDirectory, 'journal.jsonl')).subarray(0, -1));
  if (scenario === 'manifest') { const m = read(join(f.originalDirectory, 'manifest.json')); m.apps[1].app_id = '888'; write(join(f.originalDirectory, 'manifest.json'), m); }
  if (scenario === 'lock') { const lock = read(f.lockPath); lock.directory = f.directory; write(f.lockPath, lock); }
  if (scenario === 'initial') { const p = join(f.originalDirectory, `initial-${f.purchase.app_id}.json`); const item = read(p); item.fields.revision = '9'; write(p, item); }
  if (scenario === 'native') { const p = join(f.originalDirectory, `native-${f.product.app_id}.json`); const item = read(p); item.layout.layout = []; write(p, item); }
  if (scenario === 'readback') { const p = join(f.originalDirectory, 'stopped-readback.json'); const item = read(p); item.origin = 'https://wrong.invalid'; write(p, item); }
  if (scenario === 'old-plan') { const value = read(f.original.plan_path); value.plan_id = 'changed'; write(f.original.plan_path, value); }
  if (scenario === 'old-capacity') { const value = read(f.original.capacity_path); value.app_count++; write(f.original.capacity_path, value); }
  if (['bundle', 'product-bundle'].includes(scenario)) { const p = join(f.originalDirectory, 'configuration.json'); const value = read(p); value.apps[scenario === 'bundle' ? 1 : 0].name = 'changed'; write(p, value); }
  if (scenario === 'new-plan') { f.plan.plan_id = 'changed'; write(join(f.workspace, f.sources.plan), f.plan); }
  if (['blueprint', 'operations'].includes(scenario)) writeFileSync(join(f.workspace, f.sources[scenario]), readFileSync(join(f.workspace, f.sources[scenario]), 'utf8') + ' ');
  const result = await f.preview(); assert.equal(result.kind, 'refused', json(result)); assert.equal(writes(f).length, 0);
});

for (const scenario of ['stale-draft', 'stale-capacity', 'capacity', 'draft-id', 'draft-status', 'draft-extra', 'draft-origin', 'draft-source', 'product-name', 'product-space', 'product-thread', 'product-fields', 'purchase-name', 'purchase-revision', 'purchase-fields', 'purchase-layout', 'already-live', 'space-permission']) test(`recovery requires fresh exact current evidence: ${scenario}`, async (t) => {
  const f = await fixture(t), product = f.platform.apps.get(f.product.app_id), purchase = f.platform.apps.get(f.purchase.app_id);
  if (scenario === 'stale-draft') f.draft.captured_at = new Date(start).toISOString().replace('.000Z', 'Z');
  if (scenario === 'draft-id') f.draft.app_id = '123';
  if (scenario === 'draft-status') f.draft.status = 'enabled';
  if (scenario === 'draft-extra') f.draft.claim = 'trusted';
  if (scenario === 'draft-origin') f.draft.origin = 'https://wrong.invalid';
  if (scenario === 'draft-source') f.draft.source_url += '?unknown=true';
  write(f.draftPath, f.draft);
  if (scenario === 'stale-capacity') { f.capacity.captured_at = new Date(start).toISOString().replace('.000Z', 'Z'); f.plan.capacity.captured_at = f.capacity.captured_at; }
  if (scenario === 'capacity') { f.capacity.app_limit = f.capacity.app_count + 4; f.plan.capacity.quota.app_limit = f.capacity.app_limit; }
  write(join(f.workspace, f.sources.capacityEvidence), f.capacity); write(join(f.workspace, f.sources.plan), f.plan);
  if (scenario === 'product-name') product.name = 'wrong';
  if (scenario === 'product-space') product.spaceId = '999';
  if (scenario === 'product-thread') product.threadId = '999';
  if (scenario === 'product-fields') delete product.properties.product_code;
  if (scenario === 'purchase-name') purchase.name = 'wrong';
  if (scenario === 'purchase-revision') purchase.revision++;
  if (scenario === 'purchase-fields') purchase.properties.extra = { type: 'SINGLE_LINE_TEXT', code: 'extra' };
  if (scenario === 'purchase-layout') purchase.layout = [];
  if (scenario === 'already-live') purchase.live = true;
  if (scenario === 'space-permission') f.mutate((response, { endpoint }) => { if (endpoint.endsWith('/space.json')) response.permissions.createApp = 'EVERYONE'; });
  const result = await f.preview(); assert.equal(result.kind, 'refused', json(result)); assert.equal(writes(f).length, 0);
});

for (const artifact of ['preview.json', 'configuration.json', 'source-upgrade.json', 'recovery-observations.json', 'draft.json', 'original-journal']) test(`execution binds reviewed artifact bytes: ${artifact}`, async (t) => {
  const f = await fixture(t), approved = await previewed(f);
  const path = artifact === 'draft.json' ? f.draftPath : artifact === 'original-journal' ? join(f.originalDirectory, 'journal.jsonl') : join(f.directory, artifact);
  writeFileSync(path, readFileSync(path, 'utf8') + ' ');
  const result = await f.execute(approved);
  assert.equal(result.kind, 'refused', json(result)); assert.equal(writes(f).length, 0);
});

test('two reviewed previews compete for one permanent scope claim', async (t) => {
  const f = await fixture(t), second = `${f.directory}-second`;
  const a = await previewed(f), b = await previewed(f, second);
  const separate = createInventoryDevelopmentDeployer({ ...f.dependencies, fetch: async (url, options) => {
    if (options.method !== 'GET') throw new Error('second claimant must never write');
    return f.platform.fetch(url, options);
  } });
  const results = await Promise.all([f.execute(a), separate.executeRecovery(f.target, f.sources, second, b.sha256)]);
  assert.equal(results.filter((result) => result.kind === 'configuration-verified').length, 1, json(results));
  assert.equal(results.filter((result) => result.kind === 'refused').length, 1, json(results));
  assert.equal(writes(f).length, 19);
});

for (const boundary of ['after-recovery-claim-durability', 'before-run-started-durability', 'after-run-started-durability', 'before-write-intent-durability', 'after-write-intent-durability', 'after-write-response', 'before-write-result-durability', 'after-write-result-durability']) test(`a stopped recovery consumes its claim at ${boundary}`, async (t) => {
  const f = await fixture(t), approved = await previewed(f);
  let once = false;
  f.fault((point) => { if (point === boundary && !once) { once = true; throw Error('injected interruption'); } });
  const result = await f.execute(approved); assert.ok(['stopped', 'refused'].includes(result.kind), json(result)); assert.ok(once);
  assert.ok(existsSync(`${f.lockPath}.recovery`)); const count = writes(f).length;
  const repeated = await f.execute(approved); assert.equal(repeated.kind, 'refused', json(repeated)); assert.equal(writes(f).length, count);
});

test('post-claim readback catches a changed draft before any write', async (t) => {
  const f = await fixture(t), approved = await previewed(f);
  f.fault((point) => { if (point === 'after-recovery-claim-durability') f.platform.apps.get(f.purchase.app_id).revision++; });
  const result = await f.execute(approved); assert.equal(result.kind, 'stopped', json(result)); assert.equal(writes(f).length, 0);
});

for (const scenario of ['product-drift', 'metadata-drift']) test(`final all-six readback catches ${scenario}`, async (t) => {
  const f = await fixture(t), approved = await previewed(f);
  f.mutate((response, { method, endpoint, apps }) => {
    if (method === 'POST' && endpoint.endsWith('/deploy.json')) {
      if (scenario === 'product-drift') apps.get(f.product.app_id).properties.product_code.label = 'changed later';
      else apps.get(f.product.app_id).threadId = '999';
    }
  });
  const result = await f.execute(approved); assert.equal(result.kind, 'stopped', json(result)); assert.equal(writes(f).length, 19);
  assert.equal(read(join(f.directory, 'manifest.json')).status, 'stopped');
});

for (const scenario of ['429', 'lost-create', 'permission']) test(`recovery preserves write gates and never retries ${scenario}`, async (t) => {
  const f = await fixture(t), approved = await previewed(f);
  let requests = 0;
  if (scenario === 'permission') { f.config.environments[0].accessMode = 'read-only'; write(f.configPath, f.config); }
  else f.intercept(async (url, options) => {
    if (options.method !== 'GET' && (scenario === '429' || url.pathname === '/k/v1/preview/app.json')) {
      requests++;
      if (scenario === 'lost-create') throw Error('secret-password');
      return new Response('{}', { status: 429, headers: { 'Retry-After': '5' } });
    }
  });
  const result = await f.execute(approved);
  assert.equal(result.kind, scenario === 'permission' ? 'refused' : 'stopped', json(result));
  assert.equal(requests, scenario === 'permission' ? 0 : 1);
  if (scenario !== 'permission') { assert.equal(result.outcomeUnknown, true); assert.equal((await f.execute(approved)).kind, 'refused'); assert.equal(requests, 1); }
});

test('recovery CLI rejects unsupported or missing recovery inputs', () => {
  for (const mode of ['recovery-preview', 'recovery-execute']) {
    const child = spawnSync(process.execPath, ['tools/deploy-inventory-development.mjs', mode], { cwd: root, encoding: 'utf8' });
    assert.equal(child.status, 2); assert.match(child.stderr, /Usage:/);
  }
});


test('the real CLI previews and executes recovery using paths bound in its preview', async (t) => {
  const f = await fixture(t);
  const state = join(f.workspace, 'platform-state.json'); write(state, [...f.platform.apps]);
  const common = ['--workspace', f.workspace, '--environment', f.target.environmentId, '--origin', f.target.expectedOrigin, '--blueprint', f.sources.blueprint, '--operations', f.sources.operations, '--plan', f.sources.plan, '--capacity-evidence', f.sources.capacityEvidence];
  const env = { ...process.env, TEST_USER: 'test-user', TEST_PASS: 'secret-password', TEST_RUN: f.directory, TEST_STATE: state, TEST_NOW: f.capacity.captured_at, TEST_CALLS: join(f.workspace, 'calls.jsonl') };
  const invoke = (args) => spawnSync(process.execPath, ['--import', join(root, 'tests/fixtures/inventory-deployment-preload.mjs'), join(root, 'tools/deploy-inventory-development.mjs'), ...args], { env, encoding: 'utf8', timeout: 20000 });
  const preview = invoke(['recovery-preview', ...common, '--original-run', f.original.directory, '--original-plan', f.original.plan_path, '--original-capacity-evidence', f.original.capacity_path, '--draft-evidence', f.draftPath, '--output', f.directory]);
  assert.equal(preview.status, 0, preview.stdout + preview.stderr);
  const approved = JSON.parse(preview.stdout);
  env.TEST_NOW = read(join(f.directory, 'preview.json')).created_at;
  const executeArgs = ['recovery-execute', ...common, '--run', f.directory, '--expected-preview-sha256', approved.sha256];
  const execution = invoke(executeArgs); assert.equal(execution.status, 0, execution.stdout + execution.stderr);
  const calls = readFileSync(env.TEST_CALLS, 'utf8');
  assert.equal(calls.trim().split('\n').map(JSON.parse).filter((call) => call.method !== 'GET').length, 19);
  assert.equal(invoke(executeArgs).status, 1); assert.equal(readFileSync(env.TEST_CALLS, 'utf8'), calls);
});

for (const scenario of ['stale-preview', 'source-drift', 'current-draft-drift', 'read-error']) test(`execution refuses before claiming when ${scenario}`, async (t) => {
  const f = await fixture(t), approved = await previewed(f);
  if (scenario === 'stale-preview') f.advance(900001);
  if (scenario === 'source-drift') writeFileSync(join(f.workspace, f.sources.plan), readFileSync(join(f.workspace, f.sources.plan), 'utf8') + ' ');
  if (scenario === 'current-draft-drift') f.platform.apps.get(f.purchase.app_id).revision++;
  if (scenario === 'read-error') f.intercept(async () => new Response('{}', { status: 403 }));
  const result = await f.execute(approved); assert.equal(result.kind, 'refused', json(result));
  assert.equal(writes(f).length, 0); assert.equal(existsSync(`${f.lockPath}.recovery`), false);
});

test('a failure before the exclusive claim leaves no writes and permits a reviewed retry', async (t) => {
  const f = await fixture(t), approved = await previewed(f);
  f.fault((point) => { if (point === 'before-recovery-claim-durability') throw Error('injected before claim'); });
  assert.equal((await f.execute(approved)).kind, 'refused'); assert.equal(writes(f).length, 0); assert.equal(existsSync(`${f.lockPath}.recovery`), false);
  f.fault(() => {});
  assert.equal((await f.execute(approved)).kind, 'configuration-verified'); assert.equal(writes(f).length, 19);
});

for (const writeIndex of [4, 8, 12, 16]) test(`a durable new create at recovery action ${writeIndex} remains in a stopped manifest`, async (t) => {
  const f = await fixture(t), approved = await previewed(f); let results = 0;
  f.fault((point) => { if (point === 'after-write-result-durability' && ++results === writeIndex) throw Error('stop after durable create'); });
  const result = await f.execute(approved); assert.equal(result.kind, 'stopped', json(result)); assert.equal(result.outcomeUnknown, false);
  const manifest = read(join(f.directory, 'manifest.json'));
  assert.equal(manifest.apps.length, 2 + writeIndex / 4); assert.equal(manifest.apps.at(-1).phase, 'create_app');
  assert.equal((await f.execute(approved)).kind, 'refused'); assert.equal(writes(f).length, writeIndex);
});

for (const scenario of ['malformed-create', 'duplicate-create', 'final-membership', 'poll-failure']) test(`recovery stops without retry on ${scenario}`, async (t) => {
  const f = await fixture(t), approved = await previewed(f);
  f.mutate((response, { endpoint, method, calls }) => {
    if (endpoint === '/k/v1/preview/app.json') {
      if (scenario === 'malformed-create') response.app = 'invalid';
      if (scenario === 'duplicate-create') response.app = f.purchase.app_id;
    }
    if (scenario === 'poll-failure' && endpoint.endsWith('/deploy.json') && method === 'GET') response.apps[0].status = 'FAIL';
    if (scenario === 'final-membership' && endpoint.endsWith('/space.json') && calls.filter((call) => call.method !== 'GET').length === 19) response.attachedApps = response.attachedApps.filter((app) => app.appId !== f.product.app_id);
  });
  const result = await f.execute(approved); assert.equal(result.kind, 'stopped', json(result));
  const count = writes(f).length; assert.equal((await f.execute(approved)).kind, 'refused'); assert.equal(writes(f).length, count);
});
