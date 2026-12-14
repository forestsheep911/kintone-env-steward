import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as po from '../tools/source-business/domains/po-commission-release.mjs';
import { guardRecord } from '../tools/source-business/transaction.mjs';
import { auditApp } from '../tools/source-business/model.mjs';
import { canonical, digest } from '../tools/source-business/pure.mjs';
import { createPoEntryRunner } from '../tools/po-entry/runtime.mjs';
import { requestFields, resultFields, refusalMessages } from '../tools/po-entry/contract.mjs';

const response = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const dates = new Set(['business_date']);
const inboxFields = [...requestFields, ...resultFields].map((code) => ({
  code, type: code === 'action' ? 'DROP_DOWN' : dates.has(code) ? 'DATE' : 'SINGLE_LINE_TEXT',
}));
function fake(clock) {
  const apps = new Map([['67', po.definition.apps[0]], ['68', po.definition.apps[1]], ['69', auditApp()], ['102', { fields: inboxFields }]]);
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
    const id = String(nextId++), record = { ...fields(inboxFields, values), Created_by: { type: 'CREATOR', value: { code: creator, name: creator } }, $id: { type: '__ID__', value: id }, $revision: { type: '__REVISION__', value: '1' } }; db.get('102').push(record); return id;
  };
  const k = 'SYN-NATIVE-PO';
  for (const {role,record} of po.prepare({
    groups: [{record_key:k,title:'合成 PO'}],
    facts: ['order','booking','receivable'].map(kind=>({record_key:`${k}-${kind.toUpperCase()}`,po_key:k,kind,amount:'100.00',settlement:kind==='receivable'?'unsettled':'not_applicable'})),
  })) {
    const app = role === 'po_group' ? '67' : '68';
    const encoded = fields(apps.get(app).fields, Object.fromEntries(Object.entries(record).map(([key, value]) => [key, {value}])));
    db.get(app).push({...encoded, $id:{type:'__ID__',value:String(nextId++)}, $revision:{type:'__REVISION__',value:'1'}});
  }
  server.installGuard = (scope) => {
    const guard = guardRecord(scope, {guard:null});
    const encoded = fields(auditApp().fields,Object.fromEntries(Object.entries(guard).map(([key,value])=>[key,{value}])));
    db.get('69').push({...encoded, $id:{type:'__ID__',value:String(nextId++)}, $revision:{type:'__REVISION__',value:'1'}});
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
          if (!prior || prior.$revision.value !== record.revision || fault === 'reject-inbox' && app === '102') return response({ code: 'REVISION', message: 'atomic rejection' }, 409);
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
function harness(t) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'po-entry-'))); t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const base = join(workspace, 'outputs', 'kintone-env-steward'); mkdirSync(base, { recursive: true });
  const files = Object.fromEntries(['blueprint', 'configuration_run', 'entry_binding'].map((key) => [key, join(base, `${key}.json`)]));
  const policy = { executor_code: 'administrator', reconciler_code: 'requester', amender_code: 'colleague', pilot_group_key: 'SYN-NATIVE-PO', pilot_fact_keys: ['SYN-NATIVE-PO-ORDER','SYN-NATIVE-PO-BOOKING','SYN-NATIVE-PO-RECEIVABLE'] };
  for (const [key, path] of Object.entries(files)) writeFileSync(path, JSON.stringify({}));
  let epoch = Date.parse('2026-11-15T00:00:00Z'), n = 0;
  const clock = { now: () => epoch, sleep: async (ms) => { epoch += ms; } }, target = { workspace, environmentId: 'development', expectedOrigin: 'https://synthetic.cybozu.com' }, server = fake(clock);
  const h = { workspace, base, files, clock, target, server, stateRoot: join(workspace, 'state'), fingerprint: '2'.repeat(64), implementation: '3'.repeat(64), advance: (ms) => { epoch += ms; }, output: () => join(base, `run${++n}`) };
  h.scope = { origin: target.expectedOrigin, environment_id: 'development', system_id: 'po_commission_release', space_id: '19', thread_id: '19', apps: [{ id: 'po_group', app_id: '67' }, { id: 'amount_fact', app_id: '68' }, { id: 'operation_audit', app_id: '69' }] };
  h.server.installGuard(h.scope);
  h.bindingLoader = async () => ({ workspace, domain: po, model: po.definition, scope: structuredClone(h.scope), sourcePaths: { blueprint: files.blueprint, configuration_run: files.configuration_run }, sourceHashes: Object.fromEntries(['blueprint', 'configuration_run'].map((key) => [files[key], digest(readFileSync(files[key]))])), authentication: { username: 'administrator', password: 'test-secret' } });
  const entryLoader = async () => ({ binding: { inbox_app_id: '102', creator_field: 'Created_by' }, policy, sourcePaths: { entry_binding: files.entry_binding }, sourceHashes: { [files.entry_binding]: digest(readFileSync(files.entry_binding)) } });
  h.dependencies = { stateRoot: h.stateRoot, now: clock.now, clock, fetch: server.fetch, loadBinding: h.bindingLoader, loadEntryBinding: entryLoader, verifyEntryBinding: async () => ({ fingerprint: h.fingerprint }), implementationDigest: () => h.implementation };
  h.runner = createPoEntryRunner(h.dependencies);
  h.preview = (id) => h.runner.preview(target, { ...files, commandRecordId: id }, h.output());
  h.execute = (p) => h.runner.execute(target, p.run, p.previewSha256);
  h.apply = async (id) => { const p = await h.preview(id); assert.equal(p.kind, 'previewed', JSON.stringify(p)); const result = await h.execute(p); assert.equal(result.kind, 'business-action-verified', JSON.stringify(result)); return p; };
  return h;
}



const command = (h, action, changes = {}) => {
  const group = h.server.records('67')[0], receivable = h.server.records('68').find(row => row.kind.value === 'receivable');
  const amend = action === 'fact.amend';
  return { action, group_id: group.$id.value, group_revision: group.$revision.value,
    business_date: '2026-11-19', fact_id: amend ? receivable.$id.value : '', fact_revision: amend ? receivable.$revision.value : '',
    amount: amend ? '100.00' : '', settlement: amend ? 'settled' : '', ...changes };
};

test('the shared native runner closes the PO role handoff and replays an older outcome', async (t) => {
  const h = harness(t);
  const stale = h.server.submit(command(h,'po.reconcile'), 'requester');
  const first = await h.apply(h.server.submit(command(h,'po.reconcile'), 'requester'));
  assert.equal(h.server.records('67')[0].state.value, 'unsettled');
  const wrong = await h.preview(h.server.submit(command(h,'fact.amend'), 'requester'));
  assert.equal(wrong.kind, 'refused');
  const correction = await h.apply(h.server.submit(command(h,'fact.amend'), 'colleague'));
  const group = h.server.records('67')[0], fact = h.server.records('68').find(row=>row.kind.value==='receivable');
  assert.equal(group.state.value, 'eligible');
  assert.equal(group.unsettled_count.value, '0');
  assert.equal(group.decision_version.value, '2');
  assert.equal(fact.settlement.value, 'settled');
  assert.equal(fact.release_state.value, 'yes');
  assert.equal((await h.execute(correction)).kind, 'already-applied');
  assert.equal((await h.execute(first)).currentStateStatus, 'changed');
  const decline = await h.preview(stale);
  assert.equal(decline.refusal, 'po-stale-target-revision', JSON.stringify(decline));
  assert.equal(decline.requests, 1);
  assert.equal((await h.execute(decline)).kind, 'business-refusal-verified');
  assert.equal(h.server.bulkCount, 3);
  assert.equal(h.server.records('67')[0].state.value, 'eligible');
});

test('a lost PO amendment response reconciles without repeating the action', async (t) => {
  const h = harness(t);
  await h.apply(h.server.submit(command(h,'po.reconcile'), 'requester'));
  const preview = await h.preview(h.server.submit(command(h,'fact.amend'), 'colleague'));
  assert.equal(preview.kind, 'previewed', JSON.stringify(preview));
  h.server.fault = 'postcommit-loss';
  assert.equal((await h.execute(preview)).kind, 'outcome-unknown');
  const checked = await h.runner.reconcile(h.target, preview.run, h.output());
  assert.equal(checked.kind, 'reconciled-committed', JSON.stringify(checked));
  assert.equal(h.server.bulkCount, 2);
});
