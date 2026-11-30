import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createSubsystemDeployer } from '../tools/subsystem-deployment.mjs';
import { compileSubsystemCatalog, compareSubsystemFields } from '../tools/subsystem-configuration.mjs';
const origin = 'https://example.cybozu.com';
const catalog = { schema_version: '0.1', catalog_id: 'demo', systems: [{ id: 'sales', name: '测试销售', purpose: '演示销售过程', acceptance: ['登记客户'], apps: [{ id: 'customers', name: '客户', description: '客户资料', acceptance: ['新增客户'], fields: [{ code: 'customer_id', label: '客户编号', type: 'SINGLE_LINE_TEXT', required: true, unique: true, maxLength: 64 }, { code: 'stage', label: '状态', type: 'DROP_DOWN', options: ['草稿', '有效'] }, { code: 'amount', label: '金额', type: 'NUMBER', displayScale: 2, minValue: '0', maxValue: '999999' }] }] }] };
const systemTypes = ['RECORD_NUMBER', 'CREATOR', 'CREATED_TIME', 'MODIFIER', 'UPDATED_TIME', 'STATUS', 'STATUS_ASSIGNEE', 'CATEGORY'];
function fixture(t, opts = {}) {
  const workspace = mkdtempSync(join(tmpdir(), 'subsystem-test-')); t.after(() => rmSync(workspace, { recursive: true, force: true })); mkdirSync(join(workspace, '.kintone-env-steward'));
  writeFileSync(join(workspace, '.kintone-env-steward/environments.yaml'), `schemaVersion: "1.0"\nactiveEnvironmentId: dev\nengagement:\n  id: test\n  customerAlias: test\n  artifactRoot: outputs/test\nworkflow:\n  mode: analysis-only\n  sourceEnvironmentId: dev\n  experimentEnvironmentIds: []\n  targetEnvironmentId: null\nenvironments:\n  -\n    id: dev\n    label: Development\n    kind: customer-source\n    accessMode: ${opts.readOnly ? 'read-only' : 'read-write'}\n    baseUrl: "${origin}"\n    requiredRole: system-administrator\n    credentialRef:\n      method: password\n      usernameEnv: TEST_USERNAME\n      passwordEnv: TEST_PASSWORD\n    appScope:\n      - "*"\n`);
  let time = Date.parse('2026-11-15T00:00:00Z'), mono = 0;
  const sources = { catalog: 'catalog.json', bindings: 'bindings.json', capacityEvidence: 'capacity.json' };
  writeFileSync(join(workspace, sources.catalog), JSON.stringify(catalog));
  writeFileSync(join(workspace, sources.bindings), JSON.stringify({ schema_version: '0.1', origin, environment_id: 'dev', systems: { sales: { space_id: '3', thread_id: '3' } } }));
  writeFileSync(join(workspace, sources.capacityEvidence), JSON.stringify({ schema_version: '0.1', origin, captured_at: new Date(time).toISOString(), app_limit: 1000, app_count: 8, app_ids: ['1', '2', '3', '4', '5', '6', '7', '8'], coverage: 'complete-including-undeployed', source_url: `${origin}/k/admin/app/index` }));
  const target = { workspace, environmentId: 'dev', expectedOrigin: origin }, run = 'outputs/kintone-env-steward/run';
  const calls = [], apps = new Map();
  const fetch = async (url, request) => {
    const path = url.pathname, body = request.method === 'GET' ? Object.fromEntries(url.searchParams) : JSON.parse(request.body);
    calls.push({ path, method: request.method, time: mono, body });
    if (opts.onCall) opts.onCall({ path, request, body, workspace });
    if (request.method !== 'GET') {
      const journal = readFileSync(join(workspace, run, 'journal.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(journal.at(-1).event, 'write-intent');
    }
    if (opts.unknownCreate && path === '/k/v1/preview/app.json') throw new Error('private transport diagnostic');
    let result;
    if (path === '/k/v1/space.json') result = { id: '3', defaultThread: '3', name: '测试销售', isGuest: false, isPrivate: true, permissions: { createApp: 'ADMIN' }, attachedApps: [...apps.values()].filter((a) => a.live).map((a) => ({ appId: a.id, threadId: '3' })) };
    else if (path === '/k/v1/preview/app.json') {
      const id = '9'; const properties = Object.fromEntries(systemTypes.map((type, i) => [`sys_${i}`, { code: `sys_${i}`, type, label: type, ...(['STATUS', 'STATUS_ASSIGNEE', 'CATEGORY'].includes(type) ? { enabled: false } : {}) }])); apps.set(id, { id, name: body.name, revision: 1, properties, layout: [], live: false }); result = { app: id, revision: '1' };
    } else if (path.endsWith('/app/form/fields.json')) {
      const a = apps.get(body.app);
      if (request.method === 'POST') { assert.equal(body.revision, String(a.revision)); Object.assign(a.properties, structuredClone(body.properties)); a.revision++; result = { revision: String(a.revision) }; }
      else result = { revision: String(a.revision), properties: structuredClone(a.properties) };
    } else if (path.endsWith('/app/form/layout.json')) {
      const a = apps.get(body.app);
      if (request.method === 'PUT') { assert.equal(body.revision, String(a.revision)); a.layout = body.layout; a.revision++; result = { revision: String(a.revision) }; }
      else result = { revision: String(a.revision), layout: structuredClone(a.layout) };
    } else if (path.endsWith('/app/deploy.json')) {
      const a = apps.get(body.apps?.[0].app ?? body['apps[0]']);
      if (request.method === 'POST') { a.live = true; result = {}; }
      else result = { apps: [{ app: a.id, status: 'SUCCESS' }] };
    } else if (path === '/k/v1/app.json') { const a = apps.get(body.id); result = { appId: a.id, name: a.name, spaceId: '3', threadId: '3' }; }
    else throw new Error(`Unexpected fake path ${path}`);
    if (opts.mutateResponse) result = opts.mutateResponse(path, request.method, result) ?? result;
    return new Response(JSON.stringify(result), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const runner = createSubsystemDeployer({ now: () => time, clock: { now: () => mono, sleep: async (ms) => { mono += ms; } }, fetch, env: { TEST_USERNAME: 'test-user', TEST_PASSWORD: 'test-password', KINTONE_BASE_URL: origin } });
  return { runner, target, sources, run, calls, apps, workspace, advance: (ms) => { time += ms; } };
}
test('catalog is closed, compiles native types, rejects duplicate codes and false relations', () => {
  const compiled = compileSubsystemCatalog(catalog); assert.equal(compiled[0].apps[0].properties.amount.unique, false);
  const invalid = structuredClone(catalog); invalid.systems[0].apps[0].fields[0].endpoint = '/arbitrary'; assert.throws(() => compileSubsystemCatalog(invalid), /invalid-subsystem-catalog/);
  const duplicate = structuredClone(catalog); duplicate.systems[0].apps[0].fields.push(duplicate.systems[0].apps[0].fields[0]); assert.throws(() => compileSubsystemCatalog(duplicate), /duplicate-field-code/);
  const relations = structuredClone(catalog); relations.systems[0].relations = [{ from_app: 'customers', field: 'customer_id', to_app: 'missing', target_field: 'customer_id' }]; assert.throws(() => compileSubsystemCatalog(relations), /invalid-logical-relation/);
});
test('field comparison normalizes native numeric strings, rejects formulas and drift', () => {
  const fields = compileSubsystemCatalog(catalog)[0].apps[0].properties, actual = structuredClone(fields); actual.amount.displayScale = 2; actual.customer_id.maxLength = 64; actual.stage.options['有效'].index = 1; actual.customer_id.defaultValue = ''; compareSubsystemFields(actual, fields);
  actual.customer_id.expression = '1'; assert.throws(() => compareSubsystemFields(actual, fields), /unexpected-field-property/);
});
test('preview then native deployment verifies identity, durable intents, revisions and shared limiter', async (t) => {
  const f = fixture(t), preview = await f.runner.preview(f.target, f.sources, 'sales', f.run); assert.equal(preview.kind, 'previewed', JSON.stringify(preview)); assert.equal(f.calls.filter((c) => c.method !== 'GET').length, 0);
  const result = await f.runner.execute(f.target, f.sources, 'sales', f.run, preview.previewSha256); assert.equal(result.kind, 'configuration-verified', JSON.stringify(result)); assert.deepEqual(result.apps, [{ id: 'customers', app_id: '9' }]);
  assert.equal(f.calls.filter((c) => c.method !== 'GET').length, 4); for (let i = 1; i < f.calls.length; i++) assert.ok(f.calls[i].time - f.calls[i - 1].time >= 1000);
  const verification = await f.runner.verify(f.target, f.sources, 'sales', f.run); assert.equal(verification.kind, 'configuration-verified', JSON.stringify(verification));
  const again = await f.runner.execute(f.target, f.sources, 'sales', f.run, preview.previewSha256); assert.equal(again.kind, 'refused'); assert.equal(f.calls.filter((c) => c.method !== 'GET').length, 4);
});
test('read-only boundary refuses execution before any write', async (t) => { const f = fixture(t, { readOnly: true }), p = await f.runner.preview(f.target, f.sources, 'sales', f.run); assert.equal(p.executionReady, false); assert.equal((await f.runner.execute(f.target, f.sources, 'sales', f.run, p.previewSha256)).reason, 'read-write-required'); assert.equal(f.calls.length, 1); });
test('expired capacity stops without remote calls', async (t) => { const f = fixture(t); f.advance(900001); assert.equal((await f.runner.preview(f.target, f.sources, 'sales', f.run)).reason, 'stale-or-future-evidence'); assert.equal(f.calls.length, 0); });
test('changed source or wrong digest refuses execution', async (t) => { const f = fixture(t), p = await f.runner.preview(f.target, f.sources, 'sales', f.run); assert.equal((await f.runner.execute(f.target, f.sources, 'sales', f.run, '0'.repeat(64))).reason, 'preview-digest-mismatch'); const doc = structuredClone(catalog); doc.systems[0].apps[0].name = '变更客户'; writeFileSync(join(f.workspace, f.sources.catalog), JSON.stringify(doc)); assert.equal((await f.runner.execute(f.target, f.sources, 'sales', f.run, p.previewSha256)).reason, 'preview-drift'); });
test('unknown create preserves permanent claim and does not retry', async (t) => { const f = fixture(t, { unknownCreate: true }), p = await f.runner.preview(f.target, f.sources, 'sales', f.run); const result = await f.runner.execute(f.target, f.sources, 'sales', f.run, p.previewSha256); assert.equal(result.kind, 'stopped'); assert.equal(result.outcomeUnknown, true); assert.equal(f.calls.filter((c) => c.method !== 'GET').length, 1); const again = await f.runner.execute(f.target, f.sources, 'sales', f.run, p.previewSha256); assert.equal(again.reason, 'system-already-claimed'); });
test('malformed create response is retained as unknown and refuses dependent writes', async (t) => { const f = fixture(t, { mutateResponse: (path, method, result) => path === '/k/v1/preview/app.json' ? { app: 'wrong', revision: '1' } : result }), p = await f.runner.preview(f.target, f.sources, 'sales', f.run); const result = await f.runner.execute(f.target, f.sources, 'sales', f.run, p.previewSha256); assert.equal(result.kind, 'stopped'); assert.equal(result.outcomeUnknown, true); assert.equal(f.calls.filter((c) => c.method !== 'GET').length, 1); });
test('live field drift prevents successful verification', async (t) => { const f = fixture(t), p = await f.runner.preview(f.target, f.sources, 'sales', f.run); assert.equal((await f.runner.execute(f.target, f.sources, 'sales', f.run, p.previewSha256)).kind, 'configuration-verified'); f.apps.get('9').properties.customer_id.required = false; assert.equal((await f.runner.verify(f.target, f.sources, 'sales', f.run)).reason, 'field-value-mismatch'); });
test('CLI provides scoped usage and rejects unknown endpoint options', () => { const cli = new URL('../tools/deploy-subsystems-development.mjs', import.meta.url); const help = spawnSync(process.execPath, [cli.pathname, '--help'], { encoding: 'utf8' }); assert.equal(help.status, 0); assert.match(help.stdout, /Unknown writes stop/); const invalid = spawnSync(process.execPath, [cli.pathname, 'execute', '--endpoint', '/arbitrary'], { encoding: 'utf8' }); assert.equal(invalid.status, 2); });
test('returned pre-existing App outside target Space stops before configuration writes', async (t) => { const f = fixture(t, { mutateResponse: (path, method, result) => path === '/k/v1/preview/app.json' ? { app: '2', revision: '1' } : result }), p = await f.runner.preview(f.target, f.sources, 'sales', f.run); const result = await f.runner.execute(f.target, f.sources, 'sales', f.run, p.previewSha256); assert.equal(result.reason, 'returned-existing-app'); assert.equal(f.calls.filter((c) => c.method !== 'GET').length, 1); });
test('final pass detects drift after initial App verification', async (t) => { let liveReads = 0; const f = fixture(t, { mutateResponse: (path, method, result) => { if (path === '/k/v1/app/form/fields.json' && ++liveReads === 2) result.properties.customer_id.required = false; return result; } }), p = await f.runner.preview(f.target, f.sources, 'sales', f.run); const result = await f.runner.execute(f.target, f.sources, 'sales', f.run, p.previewSha256); assert.equal(result.reason, 'field-value-mismatch'); assert.equal(result.kind, 'stopped'); });
test('persisted permission is revalidated before each mutation', async (t) => { const f = fixture(t, { onCall: ({ path, workspace }) => { if (path === '/k/v1/preview/app.json') { const file = join(workspace, '.kintone-env-steward/environments.yaml'); writeFileSync(file, readFileSync(file, 'utf8').replace('accessMode: read-write', 'accessMode: read-only')); } } }), p = await f.runner.preview(f.target, f.sources, 'sales', f.run); const result = await f.runner.execute(f.target, f.sources, 'sales', f.run, p.previewSha256); assert.equal(result.reason, 'read-write-required'); assert.equal(f.calls.filter((c) => c.method !== 'GET').length, 1); });
test('actual CLI preview creates reviewable artifacts and read-only execute refuses', (t) => {
  const f = fixture(t, { readOnly: true }), preload = join(f.workspace, 'fake-fetch.mjs');
  writeFileSync(preload, `globalThis.fetch = async () => new Response(JSON.stringify({id:'3', defaultThread:'3', name:'测试销售', isGuest:false, isPrivate:true, permissions:{createApp:'ADMIN'}, attachedApps:[]}), {status:200});`);
  const args = ['--import', preload, new URL('../tools/deploy-subsystems-development.mjs', import.meta.url).pathname], common = ['--workspace', f.workspace, '--environment', 'dev', '--origin', origin, '--catalog', f.sources.catalog, '--bindings', f.sources.bindings, '--capacity-evidence', f.sources.capacityEvidence, '--system', 'sales'];
  const cap = JSON.parse(readFileSync(join(f.workspace, f.sources.capacityEvidence))); cap.captured_at = new Date().toISOString(); writeFileSync(join(f.workspace, f.sources.capacityEvidence), JSON.stringify(cap));
  const env = { ...process.env, TEST_USERNAME: 'test-user', TEST_PASSWORD: 'test-password', KINTONE_BASE_URL: origin };
  const preview = spawnSync(process.execPath, [...args, 'preview', ...common, '--output', f.run], { encoding: 'utf8', env }); assert.equal(preview.status, 0, preview.stdout + preview.stderr); const result = JSON.parse(preview.stdout); assert.equal(result.kind, 'previewed'); assert.equal(result.executionReady, false); assert.equal(JSON.parse(readFileSync(join(f.workspace, f.run, 'preview.json'))).writes, 4);
  const execute = spawnSync(process.execPath, [...args, 'execute', ...common, '--run', f.run, '--expected-preview-sha256', result.previewSha256], { encoding: 'utf8', env }); assert.equal(execute.status, 1); assert.equal(JSON.parse(execute.stdout).reason, 'read-write-required');
});

test('read-only reverification uses bound historical capacity without expiration', async (t) => { const f = fixture(t), p = await f.runner.preview(f.target, f.sources, 'sales', f.run); assert.equal((await f.runner.execute(f.target, f.sources, 'sales', f.run, p.previewSha256)).kind, 'configuration-verified'); f.advance(900001); assert.equal((await f.runner.verify(f.target, f.sources, 'sales', f.run)).kind, 'configuration-verified'); });
