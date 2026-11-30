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
catalog.systems[0].apps.push({ ...structuredClone(catalog.systems[0].apps[0]), id: 'audit', name: '审计' });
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
      const id = String(9 + apps.size); const properties = Object.fromEntries(systemTypes.map((type, i) => [`sys_${i}`, { code: `sys_${i}`, type, label: type, ...(['STATUS', 'STATUS_ASSIGNEE', 'CATEGORY'].includes(type) ? { enabled: false } : {}) }])); apps.set(id, { id, name: body.name, revision: 1, properties, layout: [], live: false }); result = { app: id, revision: '1' };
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

test('NUMBER permits only empty undeclared native bounds', () => {
  const expected = { amount: { type: 'NUMBER', code: 'amount', label: 'Amount' } };
  compareSubsystemFields({ amount: { ...expected.amount, minValue: '', maxValue: '' } }, expected);
  for (const value of ['0', 0, null]) {
    assert.throws(() => compareSubsystemFields({ amount: { ...expected.amount, minValue: value } }, expected));
    assert.throws(() => compareSubsystemFields({ amount: { ...expected.amount, maxValue: value } }, expected));
  }
  assert.throws(() => compareSubsystemFields({ amount: { ...expected.amount, minValue: '' } }, { amount: { ...expected.amount, minValue: '0' } }));
});
async function stopped(t) {
  let fail = true;
  const f = fixture(t, { mutateResponse: (path, method, result) => {
    if (fail && path === '/k/v1/app/form/fields.json') { result.properties.amount.unexpected = true; fail = false; }
    return result;
  } });
  const preview = await f.runner.preview(f.target, f.sources, 'sales', f.run);
  assert.equal((await f.runner.execute(f.target, f.sources, 'sales', f.run, preview.previewSha256)).reason, 'unexpected-field-property');
  const cap = JSON.parse(readFileSync(join(f.workspace, f.sources.capacityEvidence)));
  cap.app_ids.push('9'); cap.app_count++;
  writeFileSync(join(f.workspace, 'recovery-capacity.json'), JSON.stringify(cap));
  return f;
}
test('bounded recovery verifies published prefix and creates only remaining app', async (t) => {
  const f = await stopped(t), orig = readFileSync(join(f.workspace, f.run, 'preview.json')), originalManifest = readFileSync(join(f.workspace, f.run, 'manifest.json')), originalJournal = readFileSync(join(f.workspace, f.run, 'journal.jsonl'));
  const p = await f.runner.recoveryPreview(f.target, f.sources, 'sales', f.run, 'recovery-capacity.json');
  assert.equal(p.kind, 'recovery-previewed', JSON.stringify(p));
  const r = await f.runner.recoveryExecute(f.target, f.sources, 'sales', f.run, p.previewSha256, 'recovery-capacity.json');
  assert.equal(r.kind, 'configuration-verified', JSON.stringify(r));
  assert.deepEqual(r.apps, [{id:'customers',app_id:'9'},{id:'audit',app_id:'10'}]);
  assert.equal(f.calls.filter((c) => c.path === '/k/v1/preview/app.json' && c.method === 'POST').length, 2);
  assert.deepEqual(readFileSync(join(f.workspace, f.run, 'preview.json')), orig);
  assert.deepEqual(readFileSync(join(f.workspace, f.run, 'recovery-original-manifest.json')), originalManifest);
  assert.deepEqual(readFileSync(join(f.workspace, f.run, 'recovery-original-journal.jsonl')), originalJournal);
  assert.equal((await f.runner.recoveryExecute(f.target, f.sources, 'sales', f.run, p.previewSha256, 'recovery-capacity.json')).kind, 'refused');
});
test('recovery refuses tampering, drift, extra IDs, unmatched intent and stale preview', async (t) => {
  for (const variant of ['tamper', 'drift', 'extra', 'space-extra', 'intent', 'stale', 'capacity-tamper', 'readback-tamper']) {
    await t.test(variant, async (t) => {
      const f = await stopped(t);
      if (variant === 'extra') { const cap = JSON.parse(readFileSync(join(f.workspace,'recovery-capacity.json'))); cap.app_ids.push('11'); cap.app_count++; writeFileSync(join(f.workspace,'recovery-capacity.json'), JSON.stringify(cap)); }
      if (variant === 'space-extra') f.apps.set('11', { id: '11', live: true });
      if (variant === 'intent') { const path=join(f.workspace,f.run,'journal.jsonl'); writeFileSync(path,readFileSync(path,'utf8')+'{}\n'); }
      const p = await f.runner.recoveryPreview(f.target, f.sources, 'sales', f.run, 'recovery-capacity.json');
      if (['extra','space-extra','intent'].includes(variant)) { assert.equal(p.kind,'refused'); return; }
      assert.equal(p.kind,'recovery-previewed',JSON.stringify(p));
      if (variant === 'tamper') { const path=join(f.workspace,f.run,'manifest.json'); const m=JSON.parse(readFileSync(path)); m.apps[0].name='wrong'; writeFileSync(path,JSON.stringify(m)); }
      if (variant === 'drift') f.apps.get('9').properties.customer_id.required=false;
      if (variant === 'stale') f.advance(900001);
      if (variant === 'capacity-tamper') { const path=join(f.workspace,'recovery-capacity.json'); const cap=JSON.parse(readFileSync(path)); cap.app_limit++; writeFileSync(path,JSON.stringify(cap)); }
      if (variant === 'readback-tamper') { const path=join(f.workspace,f.run,'recovery-readbacks.json'); const readback=JSON.parse(readFileSync(path)); readback.status.apps[0].status='PROCESSING'; writeFileSync(path,JSON.stringify(readback)); }
      assert.equal((await f.runner.recoveryExecute(f.target,f.sources,'sales',f.run,p.previewSha256,'recovery-capacity.json')).kind,'refused');
      assert.equal(f.calls.filter((c)=>c.path==='/k/v1/preview/app.json'&&c.method==='POST').length,1);
    });
  }
});
