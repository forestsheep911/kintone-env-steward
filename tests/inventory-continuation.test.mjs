import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createInventoryDevelopmentDeployer, readInventoryDeploymentJournal } from '../tools/inventory-deployment.mjs';
import { fixture as recoveryFixture, root, json, sha, digest, read, write, writes, originals } from './fixtures/inventory-recovery-chain.mjs';

const runtimeUrl = new URL('../tools/inventory-deployment.mjs', import.meta.url);
const historicalCode = readFileSync(runtimeUrl, 'utf8')
  .replaceAll('defaultNowValue: [false], unique: [false]', 'defaultNowValue: [false]')
  .replace('implementation_sha256: implementationDigest()', "implementation_sha256: 'f'.repeat(64)")
  .replaceAll('import.meta.url', JSON.stringify(runtimeUrl.href))
  .replace(/from '([^']+)'/g, (match, specifier) => `from '${specifier.startsWith('.') ? new URL(specifier, runtimeUrl).href : import.meta.resolve(specifier)}'`);
const { createInventoryDevelopmentDeployer: historicalFactory } = await import(`data:text/javascript;base64,${Buffer.from(historicalCode).toString('base64')}`);

async function fixture(t) {
  const f = await recoveryFixture(t, { factory: historicalFactory });
  const approved = await f.preview(); assert.equal(approved.kind, 'previewed', json(approved));
  const stopped = await f.execute(approved);
  assert.equal(stopped.kind, 'stopped', json(stopped));
  assert.equal(stopped.reason, 'unclassified-native-field-property:order_date');
  assert.equal(stopped.outcomeUnknown, false);
  assert.equal(writes(f).length, 3);
  const predecessor = { directory: f.directory, plan_path: join(f.workspace, f.sources.plan), capacity_path: join(f.workspace, f.sources.capacityEvidence) };
  const predecessorEvents = readInventoryDeploymentJournal(join(predecessor.directory, 'journal.jsonl'));
  assert.equal(predecessorEvents.length, 9);
  f.advance(1200000);
  const sources = { ...f.sources, plan: 'continuation-plan.json', capacityEvidence: 'continuation-capacity.json' };
  f.capacity.captured_at = new Date(f.dependencies.now()).toISOString().replace('.000Z', 'Z');
  f.plan.capacity.captured_at = f.capacity.captured_at;
  f.plan.capacity.quota.source_ref = `${sources.capacityEvidence}#/app_limit`;
  f.plan.capacity.usage.source_ref = `${sources.capacityEvidence}#/app_count`;
  write(join(f.workspace, sources.plan), f.plan); write(join(f.workspace, sources.capacityEvidence), f.capacity);
  const directory = join(f.workspace, 'outputs/kintone-env-steward/continuation');
  const deployer = createInventoryDevelopmentDeployer(f.dependencies);
  f.platform.calls.length = 0;
  return { ...f, sources, directory, predecessor, predecessorEvents, deployer,
    preview: (path = directory) => deployer.previewContinuation(f.target, sources, predecessor, path),
    execute: (preview, path = directory) => { f.setRunDirectory(path); return deployer.executeContinuation(f.target, sources, path, preview.sha256); },
    savePredecessorEvents: () => writeFileSync(join(predecessor.directory, 'journal.jsonl'), predecessorEvents.map((event) => JSON.stringify(event)).join('\n') + '\n'),
  };
}
async function previewed(f, path) { const result = await f.preview(path); assert.equal(result.kind, 'previewed', json(result)); return result; }
function history(f) {
  const paths = [`${f.lockPath}.recovery`, ...readdirSync(f.predecessor.directory).map((file) => join(f.predecessor.directory, file))];
  return { ...originals(f), ...Object.fromEntries(paths.map((path) => [path, sha(readFileSync(path))])) };
}

test('two-stage historical chain continues with sixteen writes, four creates, no writes to reused Apps, and all-six verification', async (t) => {
  const f = await fixture(t), before = history(f);
  const approved = await previewed(f); assert.equal(f.platform.calls.length, 7);
  const currentPreview = read(join(f.directory, 'preview.json')), priorPreview = read(join(f.predecessor.directory, 'preview.json'));
  assert.equal(priorPreview.compiler.implementation_sha256, 'f'.repeat(64));
  assert.notEqual(currentPreview.compiler.implementation_sha256, priorPreview.compiler.implementation_sha256);
  assert.ok(f.dependencies.now() - Date.parse(f.draft.captured_at) > 900000);
  assert.equal(approved.requestEstimate.execution_minimum, 69); assert.equal(approved.requestEstimate.execution_maximum, 305);
  const result = await f.execute(approved); assert.equal(result.kind, 'configuration-verified', json(result));
  assert.equal(writes(f).length, 16); assert.equal(writes(f).filter((call) => call.endpoint === '/k/v1/preview/app.json').length, 4);
  assert.equal(f.platform.calls.length - 7, 69);
  assert.ok(writes(f).every((call) => ![f.product.app_id, f.purchase.app_id].includes(call.body.app ?? call.body.apps?.[0]?.app)));
  assert.ok(read(result.manifestPath).apps.every((app) => app.phase === 'verified'));
  assert.equal(read(result.manifestPath).apps.length, 6);
  const verified = read(result.evidencePath); assert.equal(verified.apps.length, 6);
  for (const app of verified.apps) assert.equal(sha(readFileSync(join(f.directory, `final-${app.app_id}.json`))), app.sha256);
  assert.deepEqual(history(f), before);
  const claim = read(`${f.lockPath}.recovery.continuation`);
  assert.equal(claim.predecessor_claim_sha256, sha(readFileSync(`${f.lockPath}.recovery`)));
  assert.equal((await f.execute(approved)).kind, 'refused'); assert.equal(writes(f).length, 16);
});

for (const scenario of ['start-preview', 'start-config', 'target', 'timestamp', 'order', 'extra-intent', 'missing-result', 'partial', 'stop-code', 'stop-unknown', 'stop-http', ...[1, 3, 5].flatMap((index) => [`intent-${index}`, `step-${index}`, `method-${index}`, `endpoint-${index}`]), ...[2, 4, 6].flatMap((index) => [`response-${index}`, `binding-${index}`, `revision-${index}`])]) test(`continuation rejects predecessor journal tampering: ${scenario}`, async (t) => {
  const f = await fixture(t), events = f.predecessorEvents;
  if (scenario === 'start-preview') events[0].preview_sha256 = 'a'.repeat(64);
  if (scenario === 'start-config') events[0].configuration_sha256 = 'a'.repeat(64);
  if (scenario === 'target') events[3].target.thread_id = '999';
  if (scenario === 'timestamp') events[4].timestamp = '2020-01-01T00:00:00Z';
  if (scenario === 'order') [events[1], events[2]] = [events[2], events[1]];
  if (scenario === 'extra-intent') events.splice(8, 0, { ...events[1] });
  if (scenario === 'missing-result') events.splice(6, 1);
  if (scenario === 'stop-code') events[8].reason = 'unclassified-native-field-property:approved_at';
  if (scenario === 'stop-unknown') events[8].outcome_unknown = true;
  if (scenario === 'stop-http') events[8].http_error = { schema_version: '0.1', status: 400, code: null, field_paths: [], body_status: 'parsed' };
  const [kind, rawIndex] = scenario.split('-'), index = Number(rawIndex);
  if (kind === 'intent') events[index].request_sha256 = 'a'.repeat(64);
  if (kind === 'step') events[index].step = 'wrong-step';
  if (kind === 'method') events[index].method = events[index].method === 'POST' ? 'PUT' : 'POST';
  if (kind === 'endpoint') events[index].endpoint = 'create';
  if (kind === 'response') events[index].response_sha256 = 'b'.repeat(64);
  if (kind === 'binding') events[index].binding.app_id = '999';
  if (kind === 'revision') events[index].binding.revision = index === 6 ? '999' : '1';
  for (const [i, event] of events.entries()) event.seq = i + 1;
  f.savePredecessorEvents();
  if (scenario === 'partial') { const path = join(f.predecessor.directory, 'journal.jsonl'); writeFileSync(path, readFileSync(path).subarray(0, -1)); }
  const result = await f.preview(); assert.equal(result.kind, 'refused', json(result)); assert.equal(f.platform.calls.length, 0);
});

for (const scenario of ['configuration', 'manifest', 'observations', 'upgrade', 'plan', 'capacity', 'draft', 'recovery-claim', 'original-claim', 'native-hash', 'native-value', 'native-system', 'native-layout', 'native-revision', 'missing-neutral-default', 'blueprint', 'operations', 'current-plan']) test(`continuation rejects changed historical or accepted source evidence: ${scenario}`, async (t) => {
  const f = await fixture(t);
  const file = (name) => join(f.predecessor.directory, name);
  const change = (path, fn) => { const value = read(path); fn(value); write(path, value); };
  if (scenario === 'configuration') change(file('configuration.json'), (value) => { value.apps[1].name = 'changed'; });
  if (scenario === 'manifest') change(file('manifest.json'), (value) => { value.apps[1].phase = 'verified'; });
  if (scenario === 'observations') change(file('recovery-observations.json'), (value) => { value.product.metadata.name = 'changed'; });
  if (scenario === 'upgrade') change(file('source-upgrade.json'), (value) => { value.changes.pop(); });
  if (scenario === 'plan') change(f.predecessor.plan_path, (value) => { value.plan_id = 'changed'; });
  if (scenario === 'capacity') change(f.predecessor.capacity_path, (value) => { value.app_count++; });
  if (scenario === 'draft') change(f.draftPath, (value) => { value.app_id = f.product.app_id; });
  if (scenario === 'recovery-claim') change(`${f.lockPath}.recovery`, (value) => { value.original_preview_sha256 = 'a'.repeat(64); });
  if (scenario === 'original-claim') change(f.lockPath, (value) => { value.preview_sha256 = 'a'.repeat(64); });
  if (scenario.startsWith('native-') || scenario === 'missing-neutral-default') {
    const path = file(`native-${f.purchase.app_id}.json`), item = read(path);
    if (scenario === 'native-value') item.fields.properties.order_date.required = !item.fields.properties.order_date.required;
    if (scenario === 'native-system') item.fields.properties['创建时间'].label = 'changed';
    if (scenario === 'native-layout') item.layout.layout.reverse();
    if (scenario === 'native-revision') item.fields.revision = '999';
    if (scenario === 'missing-neutral-default') for (const field of Object.values(item.fields.properties)) if (['DATE', 'DATETIME'].includes(field.type)) delete field.unique;
    write(path, item);
    f.predecessorEvents[7].evidence_sha256 = scenario === 'native-hash' ? 'a'.repeat(64) : digest(item); f.savePredecessorEvents();
  }
  if (['blueprint', 'operations'].includes(scenario)) writeFileSync(join(f.workspace, f.sources[scenario]), readFileSync(join(f.workspace, f.sources[scenario]), 'utf8') + ' ');
  if (scenario === 'current-plan') change(join(f.workspace, f.sources.plan), (value) => { value.plan_id = 'changed'; });
  const result = await f.preview(); assert.equal(result.kind, 'refused', json(result)); assert.equal(f.platform.calls.length, 0);
});

for (const role of ['product', 'purchase']) for (const scenario of ['name', 'space', 'thread', 'revision', 'fields', 'layout', 'membership']) test(`continuation requires unchanged published ${role} ${scenario}`, async (t) => {
  const f = await fixture(t), binding = f[role], app = f.platform.apps.get(binding.app_id);
  if (scenario === 'name') app.name += ' changed';
  if (scenario === 'space') app.spaceId = '999';
  if (scenario === 'thread') app.threadId = '999';
  if (scenario === 'revision') app.revision++;
  if (scenario === 'fields') delete app.properties[role === 'product' ? 'product_code' : 'order_date'];
  if (scenario === 'layout') app.layout.reverse();
  if (scenario === 'membership') f.mutate((response, { endpoint }) => { if (endpoint.endsWith('/space.json')) response.attachedApps = response.attachedApps.filter((entry) => entry.appId !== binding.app_id); });
  const result = await f.preview(); assert.equal(result.kind, 'refused', json(result)); assert.equal(writes(f).length, 0);
});

for (const type of ['DATE', 'DATETIME']) for (const [label, value] of [['true', true], ['string', 'false'], ['null', null], ['number', 0], ['unknown-property', false]]) test(`${type} normalization refuses ${label}`, async (t) => {
  const f = await fixture(t);
  f.mutate((response, { endpoint }) => {
    if (endpoint === '/k/v1/app/form/fields.json') for (const field of Object.values(response.properties)) if (field.type === type) {
      if (label === 'unknown-property') field.unrecognized = false;
      else field.unique = value;
    }
  });
  const result = await f.preview(); assert.equal(result.kind, 'refused', json(result)); assert.match(result.diagnostics[0], /^unclassified-native-field-property:/); assert.equal(writes(f).length, 0);
});

for (const artifact of ['preview.json', 'configuration.json', 'continuation-observations.json', 'predecessor-journal', 'predecessor-native', 'predecessor-preview', 'predecessor-claim', 'original-claim', 'draft', 'plan', 'capacity']) test(`execution binds reviewed bytes for ${artifact}`, async (t) => {
  const f = await fixture(t), approved = await previewed(f);
  const paths = { 'predecessor-journal': join(f.predecessor.directory, 'journal.jsonl'), 'predecessor-native': join(f.predecessor.directory, `native-${f.purchase.app_id}.json`), 'predecessor-preview': join(f.predecessor.directory, 'preview.json'), 'predecessor-claim': `${f.lockPath}.recovery`, 'original-claim': f.lockPath, draft: f.draftPath, plan: join(f.workspace, f.sources.plan), capacity: join(f.workspace, f.sources.capacityEvidence) };
  const path = paths[artifact] ?? join(f.directory, artifact);
  writeFileSync(path, readFileSync(path, 'utf8') + ' ');
  const result = await f.execute(approved); assert.equal(result.kind, 'refused', json(result)); assert.equal(writes(f).length, 0); assert.equal(existsSync(`${f.lockPath}.recovery.continuation`), false);
});

for (const scenario of ['current-capacity', 'preview', 'historically-stale-draft']) test(`continuation refuses stale ${scenario}`, async (t) => {
  const f = await fixture(t);
  if (scenario === 'historically-stale-draft') { const draft = read(f.draftPath); draft.captured_at = '2020-01-01T00:00:00Z'; write(f.draftPath, draft); }
  if (scenario === 'current-capacity') f.advance(900001);
  const result = scenario === 'preview' ? await (async () => { const approved = await previewed(f); f.advance(900001); return f.execute(approved); })() : await f.preview();
  assert.equal(result.kind, 'refused', json(result)); assert.equal(writes(f).length, 0); assert.equal(existsSync(`${f.lockPath}.recovery.continuation`), false);
});

for (const boundary of ['after-continuation-claim-durability', 'before-run-started-durability', 'after-run-started-durability', 'before-write-intent-durability', 'after-write-intent-durability', 'after-write-response', 'before-write-result-durability', 'after-write-result-durability']) test(`continuation permanently consumes its claim at ${boundary}`, async (t) => {
  const f = await fixture(t), approved = await previewed(f); let once = false;
  f.fault((point) => { if (point === boundary && !once) { once = true; throw Error('injected interruption'); } });
  const result = await f.execute(approved); assert.ok(['stopped', 'refused'].includes(result.kind), json(result)); assert.ok(once);
  assert.ok(existsSync(`${f.lockPath}.recovery.continuation`)); const count = writes(f).length;
  assert.equal((await f.execute(approved)).kind, 'refused'); assert.equal((await f.preview(`${f.directory}-retry`)).kind, 'refused'); assert.equal(writes(f).length, count);
});

for (const scenario of ['source', 'published-product', 'published-purchase']) test(`post-claim validation catches ${scenario} drift before writes`, async (t) => {
  const f = await fixture(t), approved = await previewed(f);
  f.fault((point) => {
    if (point !== 'after-continuation-claim-durability') return;
    if (scenario === 'source') writeFileSync(join(f.workspace, f.sources.plan), readFileSync(join(f.workspace, f.sources.plan), 'utf8') + ' ');
    else f.platform.apps.get(f[scenario === 'published-product' ? 'product' : 'purchase'].app_id).name = 'changed';
  });
  const result = await f.execute(approved); assert.ok(['stopped', 'refused'].includes(result.kind), json(result));
  assert.equal(writes(f).length, 0); assert.ok(existsSync(`${f.lockPath}.recovery.continuation`)); assert.equal((await f.execute(approved)).kind, 'refused');
});

test('two continuation previews compete for one exclusive scope claim', async (t) => {
  const f = await fixture(t), second = `${f.directory}-second`, a = await previewed(f), b = await previewed(f, second);
  const competitor = createInventoryDevelopmentDeployer({ ...f.dependencies, fetch: async (url, options) => {
    assert.equal(options.method, 'GET', 'second claimant must never write'); return f.platform.fetch(url, options);
  } });
  const result = await Promise.all([f.execute(a), competitor.executeContinuation(f.target, f.sources, second, b.sha256)]);
  assert.equal(result.filter((value) => value.kind === 'configuration-verified').length, 1, json(result));
  assert.equal(result.filter((value) => value.kind === 'refused').length, 1, json(result)); assert.equal(writes(f).length, 16);
});

for (const scenario of ['429', 'lost-create', 'permission']) test(`continuation preserves write gates without retry for ${scenario}`, async (t) => {
  const f = await fixture(t), approved = await previewed(f); let requests = 0;
  if (scenario === 'permission') { f.config.environments[0].accessMode = 'read-only'; write(f.configPath, f.config); }
  else f.intercept(async (url, options) => {
    if (options.method !== 'GET') { requests++; if (scenario === 'lost-create') throw Error('secret-password'); return new Response('{}', { status: 429 }); }
  });
  const result = await f.execute(approved); assert.equal(result.kind, scenario === 'permission' ? 'refused' : 'stopped', json(result));
  assert.equal(requests, scenario === 'permission' ? 0 : 1);
  if (scenario !== 'permission') { assert.equal(result.outcomeUnknown, true); assert.equal((await f.execute(approved)).kind, 'refused'); assert.equal(requests, 1); }
});

for (const role of ['product', 'purchase']) test(`final all-six verification catches late ${role} drift`, async (t) => {
  const f = await fixture(t), approved = await previewed(f);
  f.mutate((response, { method, endpoint, apps }) => { if (method === 'POST' && endpoint.endsWith('/deploy.json')) apps.get(f[role].app_id).threadId = '999'; });
  const result = await f.execute(approved); assert.equal(result.kind, 'stopped', json(result)); assert.equal(writes(f).length, 16);
  assert.equal((await f.preview(`${f.directory}-next`)).kind, 'refused');
  const other = createInventoryDevelopmentDeployer(f.dependencies);
  const result2 = await other.previewContinuation(f.target, f.sources, { directory: f.directory, plan_path: join(f.workspace, f.sources.plan), capacity_path: join(f.workspace, f.sources.capacityEvidence) }, `${f.directory}-unsupported`);
  assert.equal(result2.kind, 'refused', json(result2)); assert.equal(writes(f).length, 16);
});

test('a failure before the continuation claim leaves the reviewed execution available', async (t) => {
  const f = await fixture(t), approved = await previewed(f);
  f.fault((point) => { if (point === 'before-continuation-claim-durability') throw Error('stop before claim'); });
  assert.equal((await f.execute(approved)).kind, 'refused'); assert.equal(writes(f).length, 0); assert.equal(existsSync(`${f.lockPath}.recovery.continuation`), false);
  f.fault(() => {}); assert.equal((await f.execute(approved)).kind, 'configuration-verified'); assert.equal(writes(f).length, 16);
});

test('real CLI continuation modes derive predecessor paths from the reviewed preview', async (t) => {
  const f = await fixture(t), state = join(f.workspace, 'platform-state.json'); write(state, [...f.platform.apps]);
  const common = ['--workspace', f.workspace, '--environment', f.target.environmentId, '--origin', f.target.expectedOrigin, '--blueprint', f.sources.blueprint, '--operations', f.sources.operations, '--plan', f.sources.plan, '--capacity-evidence', f.sources.capacityEvidence];
  const env = { ...process.env, TEST_USER: 'test-user', TEST_PASS: 'secret-password', TEST_RUN: f.directory, TEST_STATE: state, TEST_NOW: f.capacity.captured_at, TEST_CALLS: join(f.workspace, 'calls.jsonl') };
  const invoke = (args) => spawnSync(process.execPath, ['--import', join(root, 'tests/fixtures/inventory-deployment-preload.mjs'), join(root, 'tools/deploy-inventory-development.mjs'), ...args], { env, encoding: 'utf8', timeout: 20000 });
  const preview = invoke(['continuation-preview', ...common, '--predecessor-run', f.predecessor.directory, '--predecessor-plan', f.predecessor.plan_path, '--predecessor-capacity-evidence', f.predecessor.capacity_path, '--output', f.directory]);
  assert.equal(preview.status, 0, preview.stdout + preview.stderr);
  const approved = JSON.parse(preview.stdout); env.TEST_NOW = read(join(f.directory, 'preview.json')).created_at;
  const executeArgs = ['continuation-execute', ...common, '--run', f.directory, '--expected-preview-sha256', approved.sha256];
  const execution = invoke(executeArgs); assert.equal(execution.status, 0, execution.stdout + execution.stderr);
  const calls = readFileSync(env.TEST_CALLS, 'utf8'); assert.equal(calls.trim().split('\n').map(JSON.parse).filter((call) => call.method !== 'GET').length, 16);
  assert.equal(invoke(executeArgs).status, 1); assert.equal(readFileSync(env.TEST_CALLS, 'utf8'), calls);
});

test('continuation CLI rejects missing or unrelated historical input options', () => {
  for (const mode of ['continuation-preview', 'continuation-execute']) {
    const result = spawnSync(process.execPath, [join(root, 'tools/deploy-inventory-development.mjs'), mode], { encoding: 'utf8' });
    assert.equal(result.status, 2); assert.match(result.stderr, /Usage:/);
  }
});

for (const role of ['product', 'purchase']) test(`execution refuses changed ${role} metadata before claiming`, async (t) => {
  const f = await fixture(t), approved = await previewed(f);
  f.platform.apps.get(f[role].app_id).name = 'changed after preview';
  const result = await f.execute(approved); assert.equal(result.kind, 'refused', json(result)); assert.equal(writes(f).length, 0); assert.equal(existsSync(`${f.lockPath}.recovery.continuation`), false);
});

test('the current implementation digest cannot be substituted by an approved historical digest', async (t) => {
  const f = await fixture(t), approved = await previewed(f), path = join(f.directory, 'preview.json'), preview = read(path);
  preview.compiler.implementation_sha256 = read(join(f.predecessor.directory, 'preview.json')).compiler.implementation_sha256;
  write(path, preview); approved.sha256 = digest(preview);
  const result = await f.execute(approved); assert.equal(result.kind, 'refused', json(result)); assert.match(result.diagnostics[0], /preview-inputs-changed/); assert.equal(writes(f).length, 0);
});

for (const role of ['product', 'purchase']) test(`a returned create ID cannot alias the reused ${role}`, async (t) => {
  const f = await fixture(t), approved = await previewed(f);
  f.mutate((response, { endpoint }) => { if (endpoint === '/k/v1/preview/app.json') response.app = f[role].app_id; });
  const result = await f.execute(approved); assert.equal(result.kind, 'stopped', json(result)); assert.equal(result.reason, 'duplicate-or-existing-app-id'); assert.equal(result.outcomeUnknown, true);
  assert.equal(writes(f).length, 1); assert.equal(read(join(f.directory, 'manifest.json')).apps.length, 2);
  assert.equal((await f.execute(approved)).kind, 'refused'); assert.equal(writes(f).length, 1);
});

test('capacity that expires during pre-claim observations refuses without consuming the claim', async (t) => {
  const f = await fixture(t), approved = await previewed(f); let once = false;
  f.mutate((response, { endpoint }) => { if (endpoint === '/k/v1/app.json' && !once) { once = true; f.advance(900001); } });
  const result = await f.execute(approved); assert.equal(result.kind, 'refused', json(result)); assert.equal(writes(f).length, 0); assert.equal(existsSync(`${f.lockPath}.recovery.continuation`), false);
});
