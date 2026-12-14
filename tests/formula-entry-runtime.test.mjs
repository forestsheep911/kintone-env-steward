import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, realpathSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as formula from '../tools/source-business/domains/formula-balance.mjs';
import { auditApp } from '../tools/source-business/model.mjs';
import { digest } from '../tools/source-business/pure.mjs';
import { createFormulaEntryRunner } from '../tools/formula-entry/runtime.mjs';
import { requestFields, resultFields, lineFields } from '../tools/formula-entry/contract.mjs';

const response = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const dates = new Set(['business_date']);
const inboxFields = [...requestFields, ...resultFields].map((code) => ({ code, type: code === 'composition' ? 'SUBTABLE' : code === 'action' ? 'DROP_DOWN' : dates.has(code) ? 'DATE' : 'SINGLE_LINE_TEXT', ...(code === 'composition' ? { fields: lineFields.map((f) => ({ code: f, type: 'SINGLE_LINE_TEXT' })) } : {}) }));
function fake(clock) {
  const apps = new Map([['59', formula.definition.apps[0]], ['60', auditApp()], ['101', { fields: inboxFields }]]);
  let db = new Map([...apps.keys()].map((key) => [key, []])), nextId = 100, nextRow = 200;
  const server = { bulkCount: 0, calls: [], fault: null, beforeBulk: null, beforeFetch: null, inactive: new Set() };
  function fields(spec, source, prior = {}) {
    assert.ok(Object.keys(source).every((f) => spec.some((s) => s.code === f)), 'unknown field');
    return Object.fromEntries(spec.map((f) => {
      if (!Object.hasOwn(source, f.code)) { assert.ok(Object.hasOwn(prior, f.code), `missing ${f.code}`); return [f.code, structuredClone(prior[f.code])]; }
      const value = source[f.code].value;
      return [f.code, { type: f.type, value: f.type === 'SUBTABLE' ? value.map((row) => {
        const old = prior[f.code]?.value.find((r) => r.id === row.id); assert.ok(!row.id || old);
        return { id: row.id ?? String(nextRow++), value: fields(f.fields, row.value, old?.value) };
      }) : structuredClone(value) }];
    }));
  }
  server.submit = (payload, creator = 'requester', results = {}) => {
    const values = Object.fromEntries(inboxFields.map((f) => [f.code, { value: f.code === 'composition' ? (payload.composition ?? []).map((line) => ({ value: Object.fromEntries(lineFields.map((key) => [key, { value: line[key] ?? '' }])) })) : payload[f.code] ?? results[f.code] ?? '' }]));
    const id = String(nextId++), record = { ...fields(inboxFields, values), Created_by: { type: 'CREATOR', value: { code: creator, name: creator } }, $id: { type: '__ID__', value: id }, $revision: { type: '__REVISION__', value: '1' } }; db.get('101').push(record); return id;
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
function harness(t) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'formula-entry-'))); t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const base = join(workspace, 'outputs', 'kintone-env-steward'); mkdirSync(base, { recursive: true });
  const files = Object.fromEntries(['blueprint', 'configuration_run', 'entry_binding'].map((key) => [key, join(base, `${key}.json`)]));
  const policy = { executor_code: 'administrator', requester_codes: ['requester', 'colleague'] };
  for (const [key, path] of Object.entries(files)) writeFileSync(path, JSON.stringify({}));
  let epoch = Date.parse('2026-11-15T00:00:00Z'), n = 0;
  const clock = { now: () => epoch, sleep: async (ms) => { epoch += ms; } }, target = { workspace, environmentId: 'development', expectedOrigin: 'https://synthetic.cybozu.com' }, server = fake(clock);
  const h = { workspace, base, files, clock, target, server, stateRoot: join(workspace, 'state'), fingerprint: '2'.repeat(64), implementation: '3'.repeat(64), advance: (ms) => { epoch += ms; }, output: () => join(base, `run${++n}`) };
  h.scope = { origin: target.expectedOrigin, environment_id: 'development', system_id: 'formula_balance', space_id: '16', thread_id: '16', apps: [{ id: 'formulas', app_id: '59' }, { id: 'operation_audit', app_id: '60' }] };
  h.bindingLoader = async () => ({ workspace, domain: formula, model: formula.definition, scope: structuredClone(h.scope), sourcePaths: { blueprint: files.blueprint, configuration_run: files.configuration_run }, sourceHashes: Object.fromEntries(['blueprint', 'configuration_run'].map((key) => [files[key], digest(readFileSync(files[key]))])), authentication: { username: 'administrator', password: 'test-secret' } });
  const entryLoader = async () => ({ binding: { inbox_app_id: '101', creator_field: 'Created_by' }, policy, sourcePaths: { entry_binding: files.entry_binding }, sourceHashes: { [files.entry_binding]: digest(readFileSync(files.entry_binding)) } });
  h.dependencies = { stateRoot: h.stateRoot, now: clock.now, clock, fetch: server.fetch, loadBinding: h.bindingLoader, loadEntryBinding: entryLoader, verifyEntryBinding: async () => ({ fingerprint: h.fingerprint }), implementationDigest: () => h.implementation };
  h.runner = createFormulaEntryRunner(h.dependencies);
  h.preview = (id) => h.runner.preview(target, { ...files, commandRecordId: id }, h.output());
  h.execute = (p) => h.runner.execute(target, p.run, p.previewSha256);
  h.apply = async (id) => { const p = await h.preview(id); assert.equal(p.kind, 'previewed', JSON.stringify(p)); const result = await h.execute(p); assert.equal(result.kind, 'business-action-verified', JSON.stringify(result)); return p; };
  return h;
}

const draft = () => ({
  action: 'formula.prepare', business_date: '2026-11-19', family: 'SYNTEST', version: '1', product: '合成配方',
  composition: [{material:'A1',phase:'A',role:'平衡'}, {material:'B1',phase:'B',role:'普通',dosage:'33.333'}, {material:'C1',phase:'Pre-mix',role:'普通',dosage:'33.333'}],
});
const freeze = (draftId, record) => ({
  action: 'formula.freeze', business_date: '2026-11-19',
  draft_request_id: draftId, formula_id: record.$id.value, formula_revision: record.$revision.value,
});

test('native draft and freeze commit the exact formula and replay without writes', async (t) => {
  const h = harness(t), id = h.server.submit(draft());
  const original = await h.apply(id), before = h.server.records('59')[0];
  assert.equal(before.state.value, '草稿');
  const wrong = await h.preview(h.server.submit(freeze(id, before), 'colleague'));
  assert.equal(wrong.reason, 'formula-draft-owner-required');
  const finish = await h.apply(h.server.submit(freeze(id, before)));
  const after = h.server.records('59')[0];
  assert.equal(after.state.value, '已冻结');
  assert.equal(after.composition.value[0].value.dosage.value, '33.334');
  assert.deepEqual(after.composition.value.map(({ id }) => id), before.composition.value.map(({ id }) => id));
  assert.equal((await h.execute(finish)).kind, 'already-applied');
  const historical = await h.execute(original);
  assert.equal(historical.kind, 'already-applied');
  assert.equal(historical.currentStateStatus, 'changed');
  assert.equal(h.server.bulkCount, 2);
});

test('withheld success response leaves claim and reconciles without another write', async (t) => {
  const h = harness(t), id = h.server.submit(draft()), p = await h.preview(id);
  assert.equal(p.kind, 'previewed');
  h.server.fault = 'postcommit-loss';
  assert.equal((await h.execute(p)).kind, 'outcome-unknown');
  const reviewed = await h.runner.reconcile(h.target, p.run, h.output());
  assert.equal(reviewed.kind, 'reconciled-committed', JSON.stringify(reviewed));
  assert.equal(h.server.bulkCount, 1);
});

test('validated duplicate family publishes a result-only refusal and replays without bulk', async (t) => {
  const h = harness(t);
  await h.apply(h.server.submit(draft()));
  const invalid = draft();
  invalid.composition[1].dosage = '200.000';
  const invalidPreview = await h.preview(h.server.submit(invalid));
  assert.equal(invalidPreview.reason, 'formula-total-exceeded');

  const id = h.server.submit(draft());
  const original = [h.server.records('59'), h.server.records('60')];
  const p = await h.preview(id);
  assert.equal(p.refusal, 'formula-family-already-exists');
  assert.equal(p.requests, 1);
  assert.equal(p.changes, 0);
  const completed = await h.execute(p);
  assert.equal(completed.kind, 'business-refusal-verified', JSON.stringify(completed));
  assert.deepEqual([h.server.records('59'), h.server.records('60')], original);
  const row = h.server.records('101').find((r) => r.$id.value === id);
  assert.match(row.result_status.value, /配方族已存在/);
  assert.equal(row.$revision.value, '2');
  assert.equal(row.result_formula_key.value, '');
  assert.equal(row.result_link.value, '');
  assert.equal((await h.preview(id)).operationStatus, 'refusal-published');
  assert.equal((await h.execute(p)).kind, 'already-applied');
  assert.equal(h.server.bulkCount, 2);
  unlinkSync(join(h.stateRoot, 'formula-native-history', `${p.operationKey}.json`));
  assert.equal((await h.execute(p)).reason, 'native-history-missing-reconcile-required');
  assert.equal(h.server.bulkCount, 2);
});

test('stale freeze publishes only after original own freeze proof and reconciles a lost response', async (t) => {
  const h = harness(t), draftId = h.server.submit(draft());
  await h.apply(draftId);
  const candidate = freeze(draftId, h.server.records('59')[0]);
  await h.apply(h.server.submit(candidate));

  const wrongOwner = await h.preview(h.server.submit(candidate, 'colleague'));
  assert.equal(wrongOwner.reason, 'formula-draft-owner-required');
  const wrongId = await h.preview(h.server.submit({ ...candidate, formula_id: '9999' }));
  assert.equal(wrongId.reason, 'formula-stale-or-changed-draft');

  const id = h.server.submit(candidate);
  const p = await h.preview(id);
  assert.equal(p.refusal, 'formula-draft-already-frozen', JSON.stringify(p));
  assert.equal(p.requests, 1);
  const original = [h.server.records('59'), h.server.records('60')];
  h.server.fault = 'postcommit-loss';
  assert.equal((await h.execute(p)).kind, 'outcome-unknown');
  assert.equal((await h.execute(p)).kind, 'refused');
  const recovered = await h.runner.reconcile(h.target, p.run, h.output());
  assert.equal(recovered.kind, 'reconciled-refusal', JSON.stringify(recovered));
  assert.equal((await h.execute(p)).operationStatus, 'refusal-published');
  assert.deepEqual([h.server.records('59'), h.server.records('60')], original);
  assert.equal(h.server.bulkCount, 3);
});

test('a frozen-looking record without original freeze proof receives no business refusal', async (t) => {
  const h = harness(t), draftId = h.server.submit(draft());
  await h.apply(draftId);
  const record = h.server.records('59')[0];
  const candidate = freeze(draftId, record);
  h.server.mutate('59', record.$id.value, (row) => {
    row.state.value = '已冻结';
    row.$revision.value = '2';
  });
  const p = await h.preview(h.server.submit(candidate));
  assert.equal(p.reason, 'formula-frozen-transaction-proof-required', JSON.stringify(p));
  assert.equal(h.server.bulkCount, 1);
});
