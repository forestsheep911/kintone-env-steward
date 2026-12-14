import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as cheque from '../tools/source-business/domains/payable-cheque.mjs';
import { guardRecord } from '../tools/source-business/transaction.mjs';
import { auditApp } from '../tools/source-business/model.mjs';
import { canonical, digest } from '../tools/source-business/pure.mjs';
import { createChequeEntryRunner } from '../tools/cheque-entry/runtime.mjs';
import { createNativeRequestRunner } from '../tools/native-request/runner.mjs';
import * as chequeContract from '../tools/cheque-entry/contract.mjs';
import { requestFields, resultFields, refusalMessages } from '../tools/cheque-entry/contract.mjs';

const response = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const dates = new Set(['business_date']);
const inboxFields = [...requestFields, ...resultFields].map((code) => ({
  code, type: code === 'action' ? 'DROP_DOWN' : dates.has(code) ? 'DATE' : 'SINGLE_LINE_TEXT',
}));
function fake(clock, limit) {
  const apps = new Map([['64', cheque.definition.apps[0]], ['65', cheque.definition.apps[1]], ['66', auditApp()], ['101', { fields: inboxFields }]]);
  let db = new Map([...apps.keys()].map((key) => [key, []])), nextId = 100;
  const server = { bulkCount: 0, calls: [], fault: null, beforeBulk: null, beforeFetch: null, inactive: new Set() };
  function fields(spec, source, prior = {}) {
    assert.ok(Object.keys(source).every((f) => spec.some((s) => s.code === f)), 'unknown field');
    return Object.fromEntries(spec.map((f) => {
      if (!Object.hasOwn(source, f.code)) { assert.ok(Object.hasOwn(prior, f.code), `missing ${f.code}`); return [f.code, structuredClone(prior[f.code])]; }
      const value = source[f.code].value;
      return [f.code, { type: f.type, value: structuredClone(value) }];
    }));
  }
  server.submit = (payload, creator = 'requester', results = {}) => {
    const values = Object.fromEntries(inboxFields.map((f) => [f.code, { value: payload[f.code] ?? results[f.code] ?? '' }]));
    const id = String(nextId++), record = { ...fields(inboxFields, values), Created_by: { type: 'CREATOR', value: { code: creator, name: creator } }, $id: { type: '__ID__', value: id }, $revision: { type: '__REVISION__', value: '1' } }; db.get('101').push(record); return id;
  };
  for (const { role, record } of cheque.prepare({
    contracts: [{ record_key: 'SYN-NATIVE-CHQ', title: '合成合同', limit_amount: limit }],
    cheques: ['300.00', '200.00'].map((amount, i) => ({record_key: `SYN-NATIVE-CHQ-${i + 1}`, contract_key: 'SYN-NATIVE-CHQ', amount})),
  })) {
    const app = role === 'contract' ? '64' : '65';
    const encoded = fields(apps.get(app).fields, Object.fromEntries(Object.entries(record).map(([key, value]) => [key, {value}])));
    db.get(app).push({...encoded, $id:{type:'__ID__',value:String(nextId++)}, $revision:{type:'__REVISION__',value:'1'}});
  }
  server.installGuard = (scope) => {
    const guard = guardRecord(scope, {guard:null});
    const encoded = fields(auditApp().fields,Object.fromEntries(Object.entries(guard).map(([key,value])=>[key,{value}])));
    db.get('66').push({...encoded, $id:{type:'__ID__',value:String(nextId++)}, $revision:{type:'__REVISION__',value:'1'}});
    assert.equal(encoded.scope_json.value, canonical(scope));
  };
  server.records = (app) => structuredClone(db.get(app));
  server.mutate = (app, id, fn) => { const row = db.get(app).find((r) => r.$id.value === id); assert.ok(row); fn(row); };
  server.snapshot = () => structuredClone([...db]);
  server.fetch = async (raw, options) => {
    const url = new URL(raw), body = options.body ? JSON.parse(options.body) : null;
    server.calls.push({ path: url.pathname, body, started: clock.now() }); await server.beforeFetch?.({ url, body });
    if (url.pathname === '/v1/users.json') return response({ users: [...url.searchParams].filter(([k]) => k.startsWith('codes[')).map(([, code]) => ({ code, valid: !server.inactive.has(code) })) });
    if (url.pathname === '/k/v1/records.json') {
      let rows = db.get(url.searchParams.get('app')); assert.ok(rows);
      const query = url.searchParams.get('query'); let offset = 0, limit = 100;
      const key = /^record_key = "([A-Za-z0-9_.:#-]+)" limit 2$/.exec(query), recordId = /^\$id = "([0-9]+)" limit 2$/.exec(query);
      if (key) { rows = rows.filter((r) => r.record_key.value === key[1]); limit = 2; }
      else if (recordId) { rows = rows.filter((r) => r.$id.value === recordId[1]); limit = 2; }
      else { assert.match(query, /^order by \$id asc limit 100 offset [0-9]+$/); offset = Number(query.match(/offset (\d+)/)[1]); }
      const names = [...url.searchParams].filter(([k]) => k.startsWith('fields[')).map(([, v]) => v);
      return response({ records: rows.slice(offset, offset + limit).map((r) => Object.fromEntries(names.map((k) => [k, r[k]]))), totalCount: String(rows.length) });
    }
    assert.equal(url.pathname, '/k/v1/bulkRequest.json'); server.bulkCount++;
    await server.beforeBulk?.(); const fault = server.fault; server.fault = null;
    if (fault === 'precommit-loss') throw new Error('lost before commit');
    const proposed = structuredClone(db), results = [];
    for (const request of body.requests) {
      const app = request.payload.app, spec = apps.get(app), rows = proposed.get(app); assert.ok(spec);
      const ids = [], revisions = [], updated = [];
      for (const record of request.payload.records) {
        if (request.method === 'POST') {
          const encoded = fields(spec.fields, record), id = String(nextId++);
          if (rows.some((r) => r.record_key.value === encoded.record_key.value)) return response({ code: 'DUPLICATE', message: 'duplicate key' }, 400);
          rows.push({ ...encoded, $id: { type: '__ID__', value: id }, $revision: { type: '__REVISION__', value: '1' } }); ids.push(id); revisions.push('1');
        } else {
          const pos = rows.findIndex((r) => r.$id.value === record.id), prior = rows[pos];
          if (!prior || prior.$revision.value !== record.revision || fault === 'reject-inbox' && app === '101') return response({ code: 'REVISION', message: 'atomic rejection' }, 409);
          const revision = String(Number(prior.$revision.value) + 1);
          rows[pos] = { ...prior, ...fields(spec.fields, record.record, prior), $revision: { type: '__REVISION__', value: revision } }; updated.push({ id: record.id, revision });
        }
      }
      results.push(request.method === 'POST' ? { ids, revisions } : { records: updated });
    }
    db = proposed;
    if (fault === 'postcommit-loss') throw new Error('lost after commit');
    return response(fault === 'malformed-ack' ? { results: [] } : { results });
  };
  return server;
}
function harness(t, limit = '1000.00', createRunner = createChequeEntryRunner) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'cheque-entry-'))); t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const base = join(workspace, 'outputs', 'kintone-env-steward'); mkdirSync(base, { recursive: true });
  const files = Object.fromEntries(['blueprint', 'configuration_run', 'entry_binding'].map((key) => [key, join(base, `${key}.json`)]));
  const policy = { executor_code: 'administrator', issuer_code: 'requester', settler_code: 'colleague', pilot_contract_key: 'SYN-NATIVE-CHQ', pilot_cheque_keys: ['SYN-NATIVE-CHQ-1','SYN-NATIVE-CHQ-2'] };
  for (const [key, path] of Object.entries(files)) writeFileSync(path, JSON.stringify({}));
  let epoch = Date.parse('2026-11-15T00:00:00Z'), n = 0;
  const clock = { now: () => epoch, sleep: async (ms) => { epoch += ms; } }, target = { workspace, environmentId: 'development', expectedOrigin: 'https://synthetic.cybozu.com' }, server = fake(clock, limit);
  const h = { workspace, base, files, clock, target, server, stateRoot: join(workspace, 'state'), fingerprint: '2'.repeat(64), implementation: '3'.repeat(64), advance: (ms) => { epoch += ms; }, output: () => join(base, `run${++n}`) };
  h.scope = { origin: target.expectedOrigin, environment_id: 'development', system_id: 'payable_cheque', space_id: '18', thread_id: '18', apps: [{ id: 'contract', app_id: '64' }, { id: 'cheque', app_id: '65' }, { id: 'operation_audit', app_id: '66' }] };
  h.server.installGuard(h.scope);
  h.bindingLoader = async () => ({ workspace, domain: cheque, model: cheque.definition, scope: structuredClone(h.scope), sourcePaths: { blueprint: files.blueprint, configuration_run: files.configuration_run }, sourceHashes: Object.fromEntries(['blueprint', 'configuration_run'].map((key) => [files[key], digest(readFileSync(files[key]))])), authentication: { username: 'administrator', password: 'test-secret' } });
  const entryLoader = async () => ({ binding: { inbox_app_id: '101', creator_field: 'Created_by' }, policy, sourcePaths: { entry_binding: files.entry_binding }, sourceHashes: { [files.entry_binding]: digest(readFileSync(files.entry_binding)) } });
  h.dependencies = { stateRoot: h.stateRoot, now: clock.now, clock, fetch: server.fetch, loadBinding: h.bindingLoader, loadEntryBinding: entryLoader, verifyEntryBinding: async () => ({ fingerprint: h.fingerprint }), implementationDigest: () => h.implementation };
  h.runner = createRunner(h.dependencies);
  h.preview = (id) => h.runner.preview(target, { ...files, commandRecordId: id }, h.output());
  h.execute = (p) => h.runner.execute(target, p.run, p.previewSha256);
  h.apply = async (id) => { const p = await h.preview(id); assert.equal(p.kind, 'previewed', JSON.stringify(p)); const result = await h.execute(p); assert.equal(result.kind, 'business-action-verified', JSON.stringify(result)); return p; };
  return h;
}


const submit = (h, action, row, { date = '2026-11-19', reason = '', actor = action === 'cheque.issue' ? 'requester' : 'colleague' } = {}) => {
  const cheque = h.server.records('65')[row], contract = h.server.records('64')[0];
  return h.server.submit({
    action, cheque_id:cheque.$id.value,cheque_revision:cheque.$revision.value,contract_revision:contract.$revision.value,
    business_date:date,void_reason:reason,
  }, actor);
};
test('simulated native handoff issues two cheques then cashes one and voids the other', async (t) => {
  const h = harness(t);
  const old = submit(h,'cheque.issue',1);
  const original = await h.apply(submit(h,'cheque.issue',0));
  assert.equal((await h.preview(old)).refusal, 'cheque-stale-target-revision');
  await h.apply(submit(h,'cheque.issue',1));
  assert.equal(h.server.records('64')[0].reserved_amount.value,'500.00');
  const wrongRole = await h.preview(submit(h,'cheque.cash',0,{actor:'requester'}));
  assert.equal(wrongRole.kind,'refused');
  await h.apply(submit(h,'cheque.cash',0));
  const end = await h.apply(submit(h,'cheque.void',1,{reason:'合成验收作废'}));
  const balance = h.server.records('64')[0];
  assert.deepEqual([balance.paid_amount.value,balance.reserved_amount.value,balance.available_amount.value],['300.00','0.00','700.00']);
  assert.ok(h.server.records('65').every(({state})=> ['cashed','void'].includes(state.value)));
  assert.equal((await h.execute(end)).kind, 'already-applied');
  assert.equal((await h.execute(original)).currentStateStatus, 'changed');
  assert.equal(h.server.bulkCount,4);
});
test('cheque native reconciliation of a missing response sends no replacement transaction', async (t)=>{
  const h=harness(t), draft=await h.preview(submit(h,'cheque.issue',0));
  assert.equal(draft.kind,'previewed',JSON.stringify(draft));
  h.server.fault='postcommit-loss';
  assert.equal((await h.execute(draft)).kind,'outcome-unknown');
  const result=await h.runner.reconcile(h.target,draft.run,h.output());
  assert.equal(result.kind,'reconciled-committed',JSON.stringify(result));
  assert.equal(h.server.bulkCount,1);
});


const businessRows = (h) => h.server.snapshot().filter(([app]) => app !== '101');

test('stale revision writes only an immutable request outcome and reconciles a lost response', async (t) => {
  const h = harness(t);
  const old = submit(h, 'cheque.issue', 1);
  await h.apply(submit(h, 'cheque.issue', 0));
  const p = await h.preview(old), before = businessRows(h);
  assert.equal(p.refusal, 'cheque-stale-target-revision');
  assert.equal(p.requests, 1);
  h.server.fault = 'postcommit-loss';
  assert.equal((await h.execute(p)).kind, 'outcome-unknown');
  assert.equal((await h.execute(p)).kind, 'refused');
  const r = await h.runner.reconcile(h.target, p.run, h.output());
  assert.equal(r.kind, 'reconciled-refusal', JSON.stringify(r));
  const row = h.server.records('101').find((r) => r.$id.value === old);
  assert.equal(row.result_status.value, refusalMessages[p.refusal]);
  assert.equal(row.result_cheque_key.value, '');
  assert.equal(row.result_link.value, '');
  assert.equal(row.$revision.value, '2');
  assert.deepEqual(businessRows(h), before);
  assert.equal((await h.execute(p)).operationStatus, 'refusal-published');
  assert.equal(h.server.bulkCount, 2);
});

test('insufficient balance gets a result-only outcome while wrong-role and future revisions stay untouched', async (t) => {
  const h = harness(t, '299.99');
  const wrong = submit(h, 'cheque.issue', 0, { actor: 'colleague' });
  assert.equal((await h.preview(wrong)).reason, 'cheque-requester-role-required');
  const future = submit(h, 'cheque.issue', 0);
  h.server.mutate('101', future, (row) => { row.cheque_revision.value = '2'; });
  assert.equal((await h.preview(future)).kind, 'refused');
  const id = submit(h, 'cheque.issue', 0);
  const p = await h.preview(id), before = businessRows(h);
  assert.equal(p.refusal, 'cheque-insufficient-available');
  assert.equal((await h.execute(p)).kind, 'business-refusal-verified');
  for (const untouched of [wrong, future]) {
    assert.equal(h.server.records('101').find((r) => r.$id.value === untouched).$revision.value, '1');
  }
  assert.deepEqual(businessRows(h), before);
  assert.equal(h.server.bulkCount, 1);
});

test('dates on the request can be rejected but dates in a damaged ledger cannot', async (t) => {
  const h = harness(t);
  await h.apply(submit(h, 'cheque.issue', 0));
  await h.apply(submit(h, 'cheque.issue', 1));
  const wrongDate = submit(h, 'cheque.cash', 1, { date: '2026-11-18' });
  assert.equal((await h.preview(wrongDate)).refusal, 'cheque-date-order');
  await h.apply(submit(h, 'cheque.cash', 0));
  const [first] = h.server.records('65');
  h.server.mutate('65', first.$id.value, (row) => { row.cashed_date.value = '2026-11-18'; });
  const damaged = submit(h, 'cheque.cash', 1);
  const refusal = await h.preview(damaged);
  assert.equal(refusal.kind, 'refused');
  assert.equal(refusal.reason, 'cheque-date-order');
  assert.equal(h.server.records('101').find((row) => row.$id.value === damaged).$revision.value, '1');
  assert.equal(h.server.bulkCount, 3);
});

test('the shared native runner exercises the second domain without changing its production runner', async (t) => {
  const evidenceSchema = JSON.parse(readFileSync(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/cheque-entry-evidence.schema.json', import.meta.url)));
  const h = harness(t, '1000.00', (dependencies) => createNativeRequestRunner({
    namespace: 'cheque', systemId: 'payable_cheque', evidenceSchema, contract: chequeContract,
  }, dependencies));
  const stale = submit(h,'cheque.issue',1);
  const first = await h.apply(submit(h,'cheque.issue',0));
  assert.equal(h.server.records('64')[0].reserved_amount.value, '300.00');
  assert.equal((await h.execute(first)).kind,'already-applied');
  const refusal = await h.preview(stale);
  assert.equal(refusal.refusal,'cheque-stale-target-revision');
  assert.equal((await h.execute(refusal)).kind,'business-refusal-verified');
  assert.equal(h.server.bulkCount,2);
  assert.equal(h.server.records('64')[0].reserved_amount.value, '300.00');
});
