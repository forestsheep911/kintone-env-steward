import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inventoryDeploymentSchema } from '../tools/inventory-deployment-schema.mjs';
import { test } from 'node:test';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInventoryDevelopmentDeployer, readInventoryDeploymentJournal } from '../tools/inventory-deployment.mjs';
import { fakeInventoryPlatform } from './fixtures/inventory-deployment-fake.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const start = Date.parse('2026-11-11T00:00:00Z');
const json = (value) => JSON.stringify(value, null, 2) + '\n';
function fixture(t, options = {}) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'inventory-deployment-')));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  mkdirSync(join(workspace, '.kintone-env-steward'));
  const configPath = join(workspace, '.kintone-env-steward/environments.yaml');
  const config = { schemaVersion: '1.0', activeEnvironmentId: 'customer-source', engagement: { id: 'inventory-test', customerAlias: 'test', artifactRoot: 'outputs/kintone-env-steward' }, workflow: { mode: 'analysis-only', sourceEnvironmentId: 'customer-source', experimentEnvironmentIds: [], targetEnvironmentId: null }, environments: [{ id: 'customer-source', label: 'test', kind: 'customer-source', accessMode: 'read-write', baseUrl: 'https://inventory.synthetic.invalid', requiredRole: 'system-administrator', credentialRef: { method: 'password', usernameEnv: 'TEST_USER', passwordEnv: 'TEST_PASS' }, appScope: ['*'] }] };
  writeFileSync(configPath, json(config));
  const sources = { blueprint: 'blueprint.json', operations: 'operations.json', plan: 'plan.json', capacityEvidence: 'capacity.json' };
  for (const name of ['blueprint', 'operations', 'plan']) writeFileSync(join(workspace, sources[name]), readFileSync(join(root, `tests/fixtures/inventory/${name}.synthetic.json`)));
  const plan = JSON.parse(readFileSync(join(workspace, sources.plan)));
  plan.provenance = 'real';
  plan.capacity = { status: 'provided', environment_origin: config.environments[0].baseUrl, provenance: 'real', captured_at: '2026-11-11T00:00:00Z', scope: 'environment', coverage: 'complete', quota: { app_limit: 1000, source_ref: 'capacity.json#/app_limit' }, usage: { app_count: 10, source_ref: 'capacity.json#/app_count' } };
  const capacity = { schema_version: '0.1', kind: 'inventory-license-capacity', origin: config.environments[0].baseUrl, captured_at: plan.capacity.captured_at, app_limit: 1000, app_count: 10, coverage: 'complete-including-undeployed', source_url: `${config.environments[0].baseUrl}/k/admin/system/` };
  writeFileSync(join(workspace, sources.plan), json(plan)); writeFileSync(join(workspace, sources.capacityEvidence), json(capacity));
  let elapsed = 0;
  const clock = { now: () => elapsed, sleep: async (ms) => { elapsed += ms; } };
  const directory = join(workspace, 'outputs/kintone-env-steward/run');
  const platform = fakeInventoryPlatform({ ...options, now: clock.now, runDirectory: directory });
  const target = { workspace, environmentId: config.activeEnvironmentId, expectedOrigin: config.environments[0].baseUrl };
  const deployer = createInventoryDevelopmentDeployer({ fetch: platform.fetch, clock, now: () => start + elapsed, env: { TEST_USER: 'test-user', TEST_PASS: 'secret-password' }, ...options.dependencies });
  const preview = () => deployer.preview(target, sources, directory);
  return { workspace, target, sources, plan, capacity, config, configPath, directory, platform, deployer, preview, advance: (ms) => { elapsed += ms; }, write: (key, value) => writeFileSync(join(workspace, sources[key]), json(value)) };
}
async function run(f) { const preview = await f.preview(); assert.equal(preview.kind, 'previewed', json(preview)); return f.deployer.execute(f.target, f.sources, f.directory, preview.sha256); }

test('stateful six-App configuration, localized native fields, real revisions, durable identities and one shared limiter', async (t) => {
  const f = fixture(t); const result = await run(f); assert.equal(result.kind, 'configuration-verified', json(result));
  const { calls, apps } = f.platform;
  assert.equal(calls.length, 57); assert.equal(calls.filter((call) => call.method !== 'GET').length, 24);
  for (let i = 2; i < calls.length; i++) assert.ok(calls[i].time - calls[i - 1].time >= 1000);
  assert.equal(apps.size, 6);
  const manifest = JSON.parse(readFileSync(result.manifestPath));
  assert.deepEqual(manifest.apps.map((app) => app.app_id), [...apps.keys()]);
  assert.equal(manifest.business_execution, 'NOT IMPLEMENTED');
  assert.ok(manifest.apps.every((app) => app.phase === 'verified'));
  const journal = readInventoryDeploymentJournal(join(f.directory, 'journal.jsonl'));
  assert.equal(journal.at(-1).event, 'configuration-verified');
  assert.equal(journal.filter((entry) => entry.event === 'write-intent').length, 24);
  const verification = readFileSync(result.evidencePath, 'utf8'); assert.ok(verification.includes('NOT IMPLEMENTED'));
  assert.ok(!verification.includes('secret-password')); assert.ok(!verification.includes('excluded private HTML'));
  const repeat = await f.deployer.execute(f.target, f.sources, f.directory, 'a'.repeat(64)); assert.equal(repeat.kind, 'refused'); assert.equal(calls.length, 57);
});

test('read-only preview remains executable after persisted mode transition', async (t) => {
  const f = fixture(t); f.config.environments[0].accessMode = 'read-only'; writeFileSync(f.configPath, json(f.config));
  const preview = await f.preview(); assert.equal(preview.executionReady, false); assert.equal(f.platform.calls.length, 1);
  assert.equal((await f.deployer.execute(f.target, f.sources, f.directory, preview.sha256)).kind, 'refused');
  f.config.environments[0].accessMode = 'read-write'; writeFileSync(f.configPath, json(f.config));
  assert.equal((await f.deployer.execute(f.target, f.sources, f.directory, preview.sha256)).kind, 'configuration-verified');
});

for (const [name, change] of [
  ['synthetic provenance', (f) => { f.plan.provenance = 'synthetic'; f.write('plan', f.plan); }],
  ['capacity partial', (f) => { f.capacity.coverage = 'partial'; f.write('capacityEvidence', f.capacity); }],
  ['capacity expiry', (f) => f.advance(901000)],
  ['wrong capacity origin', (f) => { f.capacity.origin = 'https://foreign.invalid'; f.write('capacityEvidence', f.capacity); }],
  ['capacity mismatch', (f) => { f.capacity.app_count = 11; f.write('capacityEvidence', f.capacity); }],
  ['insufficient capacity', (f) => { f.capacity.app_limit = 15; f.plan.capacity.quota.app_limit = 15; f.write('capacityEvidence', f.capacity); f.write('plan', f.plan); }],
  ['malformed plan', (f) => { f.plan.steps.reverse(); f.write('plan', f.plan); }],
  ['foreign origin', (f) => { f.target.expectedOrigin = 'https://foreign.invalid'; }],
  ['guest origin', (f) => { f.target.expectedOrigin += '/k/guest/1'; }],
  ['wrong active environment', (f) => { f.target.environmentId = 'unknown'; }],
  ['API token', (f) => { f.config.environments[0].credentialRef = { method: 'api-token', apiTokenEnv: 'TEST_TOKEN' }; writeFileSync(f.configPath, json(f.config)); }],
]) test(`zero writes for ${name}`, async (t) => { const f = fixture(t); change(f); const result = await f.preview(); assert.equal(result.kind, 'refused', json(result)); assert.equal(f.platform.calls.length, 0); });

for (const [name, mutate] of [
  ['wrong Space', (response) => response.id = '12'], ['guest Space', (response) => response.isGuest = true], ['wrong default thread', (response) => response.defaultThread = '23'],
]) test(`preview rejects ${name}`, async (t) => { const f = fixture(t, { mutate: (response, request) => { if (request.endpoint.endsWith('/space.json')) mutate(response); } }); assert.equal((await f.preview()).kind, 'refused'); assert.equal(f.platform.calls.length, 1); });

test('missing injected aliases never load local passwords', async (t) => { const f = fixture(t, { dependencies: { env: {} } }); assert.equal((await f.preview()).kind, 'refused'); assert.equal(f.platform.calls.length, 0); });
for (const source of ['blueprint', 'operations', 'plan', 'capacityEvidence']) test(`editing exact ${source} bytes invalidates preview`, async (t) => {
  const f = fixture(t); const preview = await f.preview(); writeFileSync(join(f.workspace, f.sources[source]), readFileSync(join(f.workspace, f.sources[source]), 'utf8') + ' ');
  assert.equal((await f.deployer.execute(f.target, f.sources, f.directory, preview.sha256)).kind, 'refused'); assert.equal(f.platform.calls.length, 1);
});
for (const name of ['native_profile', 'version', 'name']) test(`editing preview ${name} cannot execute`, async (t) => {
  const f = fixture(t); const preview = await f.preview(); const path = join(f.directory, 'preview.json'); const doc = JSON.parse(readFileSync(path));
  if (name === 'name') doc.apps[0].name = 'other'; else doc.compiler[name] = 'other'; writeFileSync(path, json(doc));
  const editedHash = createHash('sha256').update(readFileSync(path)).digest('hex');
  assert.equal((await f.deployer.execute(f.target, f.sources, f.directory, editedHash)).kind, 'refused'); assert.equal(f.platform.calls.length, 1);
});
for (const scenario of ['drop-create', '429', 'redirect', 'existing-id', 'duplicate-id', 'deploy-fail', 'poll-timeout']) test(`terminal ${scenario} preserves and cannot restart from another directory`, async (t) => {
  const f = fixture(t, { scenario }); const result = await run(f); assert.equal(result.kind, 'stopped', json(result));
  const stoppedCalls = f.platform.calls.length;
  if (['drop-create', '429', 'redirect', 'existing-id'].includes(scenario)) { assert.equal(stoppedCalls, 3); assert.equal(result.outcomeUnknown, true); }
  const preview2 = await f.deployer.preview(f.target, f.sources, join(f.workspace, 'outputs/kintone-env-steward/run2'));
  assert.equal(preview2.kind, 'previewed');
  const repeated = await f.deployer.execute(f.target, f.sources, preview2.directory, preview2.sha256);
  assert.equal(repeated.kind, 'refused'); assert.equal(f.platform.calls.length, stoppedCalls + 1);
  assert.ok(!json(result).includes('secret-password'));
});
for (const point of ['before-write-intent-durability', 'after-write-response', 'before-write-result-durability', 'after-write-result-durability', 'before-manifest']) test(`fault ${point} stops dependent requests`, async (t) => {
  let tripped = false;
  const f = fixture(t, { dependencies: { fault: (stage) => { if (!tripped && stage === point) { tripped = true; throw Error('disk fault secret-password'); } } } });
  const result = await run(f); assert.equal(result.kind, 'stopped');
  assert.equal(f.platform.calls.filter((call) => call.method !== 'GET').length, point.includes('result') || point === 'after-write-response' ? 1 : 0);
  assert.ok(!json(result).includes('secret-password'));
});

const changes = [
  ['missing field', (fields) => delete fields[Object.keys(fields).find((key) => fields[key].required !== undefined)]],
  ['unique flag', (fields) => { Object.values(fields).find((field) => field.unique === true).unique = false; }],
  ['maximum length', (fields) => { Object.values(fields).find((field) => field.maxLength).maxLength = '63'; }],
  ['extra custom field', (fields) => fields.EXTRA = { type: 'SINGLE_LINE_TEXT', code: 'EXTRA', label: 'extra', required: false }],
  ['formula', (fields) => { Object.values(fields).find((field) => field.required !== undefined).expression = '1+1'; }],
  ['default', (fields) => { Object.values(fields).find((field) => field.required !== undefined).defaultValue = 'unexpected'; }],
  ['missing system field', (fields) => delete fields['记录编号']],
];
for (const [name, change] of changes) test(`readback rejects ${name}`, async (t) => {
  const f = fixture(t, { mutate: (response, request) => { if (request.endpoint === '/k/v1/app/form/fields.json') change(response.properties); } });
  const result = await run(f); assert.equal(result.kind, 'stopped', json(result)); assert.equal(f.platform.apps.size, 1);
});
for (const [name, mutate] of [
  ['layout order', (r, q) => { if (q.endpoint === '/k/v1/app/form/layout.json') r.layout.reverse(); }],
  ['initial revisions', (r, q) => { if (q.endpoint === '/k/v1/preview/app/form/layout.json' && q.method === 'GET') r.revision = '9'; }],
  ['deployed revisions', (r, q) => { if (q.endpoint === '/k/v1/app/form/layout.json') r.revision = '9'; }],
  ['malformed deploy status', (r, q) => { if (q.endpoint.endsWith('/deploy.json') && q.method === 'GET') r.apps.push(r.apps[0]); }],
]) test(`stops on ${name}`, async (t) => { const f = fixture(t, { mutate }); assert.equal((await run(f)).kind, 'stopped'); assert.equal(f.platform.apps.size, 1); });

test('journal rejects partial records, gaps, duplicates and unknown shape', async (t) => {
  const f = fixture(t); await run(f); const path = join(f.directory, 'journal.jsonl'), original = readFileSync(path, 'utf8');
  for (const broken of [original.slice(0, -2), original.replace('"seq":1', '"seq":2'), original.split('\n')[0] + '\n' + original, original.replace('"run-started"', '"unknown"')]) { writeFileSync(path, broken); assert.throws(() => readInventoryDeploymentJournal(path)); }
});

test('production CLI strictly rejects unknown and duplicate arguments without network', () => {
  for (const args of [['--resume'], ['execute', '--force'], ['preview', '--request', 'x'], ['execute', '--app', '3'], ['preview', '--workspace', 'a', '--workspace', 'b']]) {
    const result = spawnSync(process.execPath, [join(root, 'tools/deploy-inventory-development.mjs'), ...args], { encoding: 'utf8' });
    assert.equal(result.status, 2); assert.match(result.stderr, /Usage:/);
  }
});

test('real CLI child process previews, executes, preserves duplicate boundaries and sanitizes stops', (t) => {
  const f = fixture(t);
  const common = ['--workspace', f.workspace, '--environment', f.target.environmentId, '--origin', f.target.expectedOrigin, '--blueprint', f.sources.blueprint, '--operations', f.sources.operations, '--plan', f.sources.plan, '--capacity-evidence', f.sources.capacityEvidence];
  const env = { ...process.env, TEST_USER: 'test-user', TEST_PASS: 'secret-password', TEST_RUN: f.directory, TEST_CALLS: join(f.workspace, 'calls.jsonl') };
  const invoke = (args, injected = env) => spawnSync(process.execPath, ['--import', join(root, 'tests/fixtures/inventory-deployment-preload.mjs'), join(root, 'tools/deploy-inventory-development.mjs'), ...args], { env: injected, encoding: 'utf8', timeout: 20000 });
  const preview = invoke(['preview', ...common, '--output', f.directory]); assert.equal(preview.status, 0, preview.stdout + preview.stderr);
  const document = JSON.parse(preview.stdout); assert.equal(document.kind, 'previewed');
  const repeatedPreview = invoke(['preview', ...common, '--output', f.directory]); assert.equal(repeatedPreview.status, 1);
  const executeArgs = ['execute', ...common, '--run', f.directory, '--expected-preview-sha256', document.sha256];
  const execution = invoke(executeArgs); assert.equal(execution.status, 0, execution.stdout + execution.stderr);
  const before = readFileSync(env.TEST_CALLS, 'utf8'); assert.equal(before.trim().split('\n').length, 57);
  assert.equal(invoke(executeArgs).status, 1); assert.equal(readFileSync(env.TEST_CALLS, 'utf8'), before);
  assert.ok(!execution.stdout.includes('secret-password'));

  const g = fixture(t);
  const secondCommon = common.map((value) => value === f.workspace ? g.workspace : value);
  const secondEnv = { ...env, TEST_RUN: g.directory, TEST_CALLS: join(g.workspace, 'calls.jsonl'), TEST_SCENARIO: 'drop-create' };
  const pre = invoke(['preview', ...secondCommon, '--output', g.directory], secondEnv); assert.equal(pre.status, 0);
  const args = ['execute', ...secondCommon, '--run', g.directory, '--expected-preview-sha256', JSON.parse(pre.stdout).sha256];
  const failed = invoke(args, secondEnv); assert.equal(failed.status, 1); assert.equal(JSON.parse(failed.stdout).outcomeUnknown, true);
  assert.ok(!(failed.stdout + failed.stderr).includes('secret-password'));
  assert.equal(invoke(args, secondEnv).status, 1); assert.equal(readFileSync(secondEnv.TEST_CALLS, 'utf8').trim().split('\n').length, 3);
});

for (const [name, change] of [
  ['enum order', (fields) => { const field = Object.values(fields).find((entry) => entry.options); if (!field) return false; Object.values(field.options)[0].index = '2'; return true; }],
  ['decimal bound', (fields) => { const field = Object.values(fields).find((entry) => entry.type === 'NUMBER'); if (!field) return false; field.maxValue = '999999999999999999999999999'; return true; }],
  ['missing table child', (fields) => { const field = Object.values(fields).find((entry) => entry.type === 'SUBTABLE'); if (!field) return false; delete field.fields[Object.keys(field.fields)[0]]; return true; }],
]) test(`readback rejects ${name} in later Apps`, async (t) => {
  let changed = false;
  const f = fixture(t, { mutate: (response, request) => { if (request.endpoint === '/k/v1/app/form/fields.json') changed ||= change(response.properties); } });
  assert.equal((await run(f)).kind, 'stopped'); assert.ok(changed);
});

test('capacity that expires during execution stops before the next creation', async (t) => {
  let f;
  f = fixture(t, { mutate: (response, request) => { if (request.endpoint === '/k/v1/app/form/layout.json') f.advance(901000); } });
  const result = await run(f); assert.equal(result.kind, 'stopped'); assert.equal(result.reason, 'evidence-expired-or-future'); assert.equal(f.platform.apps.size, 1);
});
test('changed persisted permission stops subsequent writes', async (t) => {
  let f;
  f = fixture(t, { mutate: (response, request) => { if (request.endpoint === '/k/v1/preview/app/form/layout.json' && request.method === 'GET') { f.config.environments[0].accessMode = 'read-only'; writeFileSync(f.configPath, json(f.config)); } } });
  const result = await run(f); assert.equal(result.kind, 'stopped'); assert.equal(result.reason, 'read-write-required'); assert.equal(f.platform.calls.filter((call) => call.method !== 'GET').length, 1);
});
test('Space projection changes between preview and execution stop before creating Apps', async (t) => {
  let count = 0;
  const f = fixture(t, { mutate: (response, request) => { if (request.endpoint.endsWith('/space.json') && ++count === 2) response.name = 'Renamed'; } });
  const result = await run(f); assert.equal(result.kind, 'stopped'); assert.equal(f.platform.apps.size, 0);
});
test('concurrent execution uses one durable scope and never duplicates Apps', async (t) => {
  const f = fixture(t); const preview = await f.preview();
  const results = await Promise.all([f.deployer.execute(f.target, f.sources, f.directory, preview.sha256), f.deployer.execute(f.target, f.sources, f.directory, preview.sha256)]);
  assert.deepEqual(results.map((result) => result.kind).sort(), ['configuration-verified', 'refused']); assert.equal(f.platform.apps.size, 6);
});
test('malformed response and oversized response stop without dependent reads', async (t) => {
  for (const body of ['{', 'x'.repeat(2097153)]) {
    const f = fixture(t); const preview = await f.preview(); let calls = 0;
    let time = 0;
    const faultDeployer = createInventoryDevelopmentDeployer({ env: { TEST_USER: 'u', TEST_PASS: 'secret-password' }, now: () => start, clock: { now: () => time, sleep: async (ms) => { time += ms; } }, fetch: async (url, options) => { calls++; return options.method === 'GET' ? f.platform.fetch(url, options) : new Response(body); } });
    assert.equal((await faultDeployer.execute(f.target, f.sources, f.directory, preview.sha256)).kind, 'stopped'); assert.equal(calls, 2);
  }
});

test('native decimal strings compare without floating-point rounding', async (t) => {
  const f = fixture(t, { mutate: (response, request) => {
    if (request.endpoint !== '/k/v1/app/form/fields.json') return;
    const visit = (fields) => { for (const field of Object.values(fields)) { if (field.fields) visit(field.fields); if (field.type === 'NUMBER') for (const key of ['minValue', 'maxValue']) field[key] += field[key].includes('.') ? '0' : '.000'; } };
    visit(response.properties);
  } });
  assert.equal((await run(f)).kind, 'configuration-verified');
});
for (const property of ['isPrivate', 'createApp']) test(`preview binds Space ${property}`, async (t) => {
  let count = 0;
  const f = fixture(t, { mutate: (response, request) => { if (request.endpoint.endsWith('/space.json') && ++count === 2) { if (property === 'isPrivate') response.isPrivate = false; else response.permissions.createApp = 'EVERYONE'; } } });
  assert.equal((await run(f)).kind, 'stopped'); assert.equal(f.platform.apps.size, 0);
});
test('readback mismatch retains observed configuration with a journal hash', async (t) => {
  const f = fixture(t, { mutate: (response, request) => { if (request.endpoint === '/k/v1/app/form/fields.json') response.properties.product_name.defaultValue = 'changed'; } });
  const result = await run(f); assert.equal(result.kind, 'stopped');
  assert.ok(existsSync(join(f.directory, 'native-100.json')));
  assert.ok(readInventoryDeploymentJournal(result.journalPath).some((event) => event.event === 'read-observed' && event.stage === 'deployed'));
});

test('persisted deployment schema matches its generator', () => {
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'plugins/kintone-env-steward/skills/kintone-env-steward/references/inventory-deployment.schema.json'))), inventoryDeploymentSchema);
});
for (const mode of ['valid-partial', 'wrong-origin', 'changed-bytes', 'known-existing-id']) test(`baseline ${mode} keeps target identity bound`, async (t) => {
  const f = fixture(t, mode === 'known-existing-id' ? { mutate: (response, request) => { if (request.endpoint === '/k/v1/preview/app.json') response.app = '2'; } } : {});
  const baseline = { target: { base_url: mode === 'wrong-origin' ? 'https://foreign.invalid' : f.target.expectedOrigin, app_scope: ['2'] } };
  const bytes = json(baseline);
  writeFileSync(join(f.workspace, 'snapshot.json'), bytes + (mode === 'changed-bytes' ? ' ' : ''));
  f.plan.baseline = { status: 'referenced', source_ref: 'snapshot.json', sha256: createHash('sha256').update(bytes).digest('hex'), provenance: 'real', environment_origin: f.target.expectedOrigin, captured_at: f.plan.capacity.captured_at, coverage: 'partial' };
  f.write('plan', f.plan);
  if (['wrong-origin', 'changed-bytes'].includes(mode)) { assert.equal((await f.preview()).kind, 'refused'); assert.equal(f.platform.calls.length, 0); }
  else { const result = await run(f); assert.equal(result.kind, mode === 'valid-partial' ? 'configuration-verified' : 'stopped'); if (mode === 'known-existing-id') assert.equal(f.platform.calls.length, 3); }
});
test('transport refuses disabled HTTPS verification', async (t) => {
  const f = fixture(t, { dependencies: { env: { TEST_USER: 'u', TEST_PASS: 'secret-password', NODE_TLS_REJECT_UNAUTHORIZED: '0' } } });
  assert.equal((await f.preview()).kind, 'refused'); assert.equal(f.platform.calls.length, 0);
});


test('actual fetch starts stay one second apart after a slow immediate write gate', async (t) => {
  let f;
  f = fixture(t, { dependencies: { fault: (stage) => {
    if (stage === 'after-write-permission-check') f.advance(250);
  } } });
  assert.equal((await run(f)).kind, 'configuration-verified');
  const executionCalls = f.platform.calls.slice(1);
  for (let index = 1; index < executionCalls.length; index++) {
    const elapsed = executionCalls[index].time - executionCalls[index - 1].time;
    assert.ok(elapsed >= 1000, `actual fetch starts were only ${elapsed} ms apart`);
  }
});

for (const scenario of ['validation', 'sensitive-code', 'invalid-json', 'oversize', 'broken-stream']) test(`HTTP error diagnostics are bounded and sanitized: ${scenario}`, async (t) => {
  let f, failureCalls = 0, callsAfterFailure = 0;
  const password = scenario === 'sensitive-code' ? 'CB_VA01' : 'secret-password';
  const authorization = Buffer.from(`test-user:${password}`).toString('base64');
  f = fixture(t, { dependencies: {
    env: { TEST_USER: 'test-user', TEST_PASS: password },
    fetch: async (url, options) => {
      if (failureCalls) callsAfterFailure++;
      if (url.pathname === '/k/v1/preview/app/form/fields.json' && options.method === 'POST') {
        failureCalls++;
        const payload = { code: 'CB_VA01', id: password, message: `private ${password} ${authorization}`, errors: {
          'properties[product_code].maxLength': { messages: [password, authorization] },
          'properties.product_code.maxLength': { messages: ['private details'] },
          [`properties[${password}].maxLength`]: { messages: ['unknown path'] },
          'message': { messages: ['not a request path'] },
          'properties[product_code].maxLength.value': { messages: ['not a known request path'] },
        } };
        if (scenario === 'broken-stream') return new Response(new ReadableStream({ start(controller) { controller.error(new Error(password)); } }), { status: 400 });
        const body = scenario === 'invalid-json' ? `{${password}` : scenario === 'oversize' ? password.repeat(2097153) : JSON.stringify(payload);
        return new Response(body, { status: 400, headers: { 'X-Credential': authorization } });
      }
      return f.platform.fetch(url, options);
    },
  } });
  const result = await run(f);
  assert.equal(result.kind, 'stopped'); assert.equal(result.reason, 'http-request-failed:400');
  assert.equal(failureCalls, 1); assert.equal(callsAfterFailure, 0);
  const expectedBodyStatus = ({ 'invalid-json': 'invalid-json', oversize: 'too-large', 'broken-stream': 'unavailable' })[scenario] ?? 'parsed';
  assert.deepEqual(result.httpError, { schema_version: '0.1', status: 400, code: scenario === 'validation' ? 'CB_VA01' : null, field_paths: ['validation', 'sensitive-code'].includes(scenario) ? ['/properties/product_code/maxLength'] : [], body_status: expectedBodyStatus });
  const journal = readInventoryDeploymentJournal(result.journalPath);
  assert.deepEqual(journal.at(-1).http_error, result.httpError);
  assert.equal(journal.at(-1).schema_version, '0.2');
  const manifest = JSON.parse(readFileSync(join(f.directory, 'manifest.json')));
  assert.deepEqual(manifest.http_error, result.httpError); assert.equal(manifest.schema_version, '0.2');
  const persisted = json(result) + readFileSync(result.journalPath, 'utf8') + json(manifest);
  assert.ok(!persisted.includes(password)); assert.ok(!persisted.includes(authorization)); assert.ok(!persisted.includes('private details')); assert.ok(!persisted.includes('X-Credential'));
});

test('legacy version 0.1 journal records remain readable', async (t) => {
  const f = fixture(t, { scenario: 'drop-create' });
  const result = await run(f);
  const path = result.journalPath;
  writeFileSync(path, readFileSync(path, 'utf8').replaceAll('"schema_version":"0.2"', '"schema_version":"0.1"'));
  assert.equal(readInventoryDeploymentJournal(path).at(-1).event, 'stopped');
});

test('HTTP diagnostics retain a nested request field path without provider values', async (t) => {
  let f, writes = 0;
  f = fixture(t, { dependencies: { fetch: async (url, options) => {
    if (options.method !== 'GET') writes++;
    if (url.pathname === '/k/v1/preview/app/form/fields.json' && options.method === 'POST' && JSON.parse(options.body).properties.po_lines) {
      return new Response(JSON.stringify({ code: 'CB_VA01', message: 'secret-password', errors: {
        'properties[po_lines].fields[po_lines_ordered_qty].maxValue': { messages: ['999999999.999 is rejected secret-password'] },
        'properties[po_lines].fields[unknown_secret].maxValue': { messages: ['secret-password'] },
        'properties[business_state].options[pending].index': { messages: ['must not copy option values'] },
      } }), { status: 400 });
    }
    return f.platform.fetch(url, options);
  } } });
  const result = await run(f);
  assert.equal(result.kind, 'stopped'); assert.equal(writes, 6);
  assert.deepEqual(result.httpError.field_paths, ['/properties/po_lines/fields/po_lines_ordered_qty/maxValue']);
  assert.equal(f.platform.apps.size, 2);
  assert.ok(!json(result).includes('999999999.999')); assert.ok(!json(result).includes('secret-password'));
});

test('HTTP paths retain a declared field named options while excluding option values', async (t) => {
  let f;
  f = fixture(t, { dependencies: { fetch: async (url, options) => {
    if (url.pathname === '/k/v1/preview/app/form/fields.json' && options.method === 'POST') {
      return new Response(JSON.stringify({ code: 'CB_VA01', errors: { 'properties[options].maxLength': { messages: ['private'] } } }), { status: 400 });
    }
    return f.platform.fetch(url, options);
  } } });
  const blueprint = JSON.parse(readFileSync(join(f.workspace, f.sources.blueprint)));
  blueprint.apps.products.fields.product_code.code = 'options'; f.write('blueprint', blueprint);
  const hash = createHash('sha256').update(readFileSync(join(f.workspace, f.sources.blueprint))).digest('hex');
  const operations = JSON.parse(readFileSync(join(f.workspace, f.sources.operations)));
  operations.blueprint.sha256 = hash; f.write('operations', operations);
  f.plan.blueprint.sha256 = hash; f.write('plan', f.plan);
  const result = await run(f);
  assert.equal(result.kind, 'stopped');
  assert.deepEqual(result.httpError.field_paths, ['/properties/options/maxLength']);
});
