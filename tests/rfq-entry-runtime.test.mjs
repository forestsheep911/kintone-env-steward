import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, realpathSync, rmSync, existsSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as rfq from '../tools/source-business/domains/nonstandard-rfq.mjs';
import { auditApp } from '../tools/source-business/model.mjs';
import { digest } from '../tools/source-business/pure.mjs';
import { createRfqEntryRunner } from '../tools/rfq-entry/runtime.mjs';
import { requestFields, resultFields, lineFields } from '../tools/rfq-entry/contract.mjs';
import { createSourceBusinessRunner } from '../tools/source-business/runtime.mjs';

const response = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const dates = new Set(['requested_date', 'dispatch_date', 'feedback_date']);
const inboxFields = [...requestFields, ...resultFields].map((code) => ({ code, type: code === 'lines' ? 'SUBTABLE' : code === 'action' ? 'DROP_DOWN' : dates.has(code) ? 'DATE' : 'SINGLE_LINE_TEXT', ...(code === 'lines' ? { fields: lineFields.map((f) => ({ code: f, type: 'SINGLE_LINE_TEXT' })) } : {}) }));
function fake(clock) {
  const apps = new Map([['61', rfq.definition.apps[0]], ['62', rfq.definition.apps[1]], ['63', auditApp()], ['64', { fields: inboxFields }]]);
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
    const values = Object.fromEntries(inboxFields.map((f) => [f.code, { value: f.code === 'lines' ? (payload.lines ?? []).map((line) => ({ value: Object.fromEntries(lineFields.map((key) => [key, { value: line[key] ?? '' }])) })) : payload[f.code] ?? results[f.code] ?? '' }]));
    const id = String(nextId++), record = { ...fields(inboxFields, values), Created_by: { type: 'CREATOR', value: { code: creator, name: creator } }, $id: { type: '__ID__', value: id }, $revision: { type: '__REVISION__', value: '1' } }; db.get('64').push(record); return id;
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
          if (!prior || prior.$revision.value !== record.revision || fault === 'reject-inbox' && app === '64') return response({ code: 'REVISION', message: 'atomic rejection' }, 409);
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
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'rfq-entry-'))); t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const base = join(workspace, 'outputs', 'kintone-env-steward'); mkdirSync(base, { recursive: true });
  const files = Object.fromEntries(['blueprint', 'configuration_run', 'entry_binding', 'policy'].map((key) => [key, join(base, `${key}.json`)]));
  const policy = { schema_version: '0.2', kind: 'rfq-entry-policy', executor_code: 'administrator', requester_codes: ['requester'], operator_code: 'operator', policy_version: 'pilot1' };
  for (const [key, path] of Object.entries(files)) writeFileSync(path, JSON.stringify(key === 'policy' ? policy : {}));
  let epoch = Date.parse('2026-11-15T00:00:00Z'), n = 0;
  const clock = { now: () => epoch, sleep: async (ms) => { epoch += ms; } }, target = { workspace, environmentId: 'development', expectedOrigin: 'https://synthetic.cybozu.com' }, server = fake(clock);
  const h = { workspace, base, files, clock, target, server, stateRoot: join(workspace, 'state'), fingerprint: '2'.repeat(64), implementation: '3'.repeat(64), advance: (ms) => { epoch += ms; }, output: () => join(base, `run${++n}`) };
  h.scope = { origin: target.expectedOrigin, environment_id: 'development', system_id: 'nonstandard_rfq', space_id: '17', thread_id: '17', apps: [{ id: 'rfq', app_id: '61' }, { id: 'quote', app_id: '62' }, { id: 'operation_audit', app_id: '63' }] };
  h.bindingLoader = async () => ({ workspace, domain: rfq, model: rfq.definition, scope: structuredClone(h.scope), sourcePaths: { blueprint: files.blueprint, configuration_run: files.configuration_run }, sourceHashes: Object.fromEntries(['blueprint', 'configuration_run'].map((key) => [files[key], digest(readFileSync(files[key]))])), authentication: { username: 'administrator', password: 'test-secret' } });
  const entryLoader = async () => ({ binding: { inbox_app_id: '64', creator_field: 'Created_by' }, policy: JSON.parse(readFileSync(files.policy)), sourcePaths: { entry_binding: files.entry_binding, policy: files.policy }, sourceHashes: Object.fromEntries(['entry_binding', 'policy'].map((key) => [files[key], digest(readFileSync(files[key]))])) });
  h.dependencies = { stateRoot: h.stateRoot, now: clock.now, clock, fetch: server.fetch, loadBinding: h.bindingLoader, loadEntryBinding: entryLoader, verifyEntryBinding: async () => ({ fingerprint: h.fingerprint }), implementationDigest: () => h.implementation };
  h.runner = createRfqEntryRunner(h.dependencies);
  h.preview = (id) => h.runner.preview(target, { ...files, commandRecordId: id }, h.output());
  h.execute = (p) => h.runner.execute(target, p.run, p.previewSha256);
  h.apply = async (id) => { const p = await h.preview(id); assert.equal(p.kind, 'previewed', JSON.stringify(p)); const result = await h.execute(p); assert.equal(result.kind, 'business-action-verified', JSON.stringify(result)); return p; };
  return h;
}
const creation = () => ({ action: 'rfq.create', title: 'Native requester RFQ', requested_date: '2026-11-15', lines: [1, 2].map((n) => ({ product_name: `Part ${n}`, product_model: `Model ${n}`, product_line: 'Hardware', requested_brand: 'Brand', unit: 'pcs', quantity: '2' })) });
const dispatch = (record) => ({ action: 'rfq.dispatch', rfq_key: record.record_key.value, input_version: record.input_version.value, input_digest: record.input_digest.value, dispatch_date: '2026-11-15' });
const feedback = (quote) => ({ action: 'quote.feedback', rfq_key: quote.rfq_key.value, quote_key: quote.record_key.value, input_version: quote.source_input_version.value, input_digest: quote.source_input_digest.value, quote_version: quote.quote_version.value, feedback_date: '2026-11-15', material_code: 'M1', supplier_name: 'Supplier', contact_name: 'Contact', contact_phone: '555', manufacturer_model: 'Model', confirmed_brand: 'Brand', procurement_note: 'Available', moq: '1', lead_days: '2', purchase_price: '0', sales_price: '1.50' });

test('native requester creates and dispatches, assigned operator returns both quotes atomically', async (t) => {
  const h = harness(t), id = h.server.submit(creation()); const p = await h.apply(id);
  assert.equal(h.server.records('61').length, 1); assert.equal(h.server.records('64')[0].$revision.value, '2');
  const receipt = h.server.records('63').find((r) => r.record_key.value === p.operationKey), semantic = JSON.parse(receipt.semantic_json.value);
  assert.equal(semantic.authority.initiator_code, 'requester'); assert.equal(receipt.actor_code.value, 'administrator'); assert.equal(semantic.authority.command.submitted_revision, '1');
  await h.apply(h.server.submit(dispatch(h.server.records('61')[0])));
  for (const quote of h.server.records('62')) await h.apply(h.server.submit(feedback(quote), 'operator'));
  assert.equal(h.server.records('61')[0].state.value, 'complete'); assert.equal(h.server.records('61')[0].completed_count.value, '2');
  assert.equal(h.server.bulkCount, 4); assert.ok(h.server.records('64').every((r) => r.result_status.value === '已完成' && r.$revision.value === '2'));
  const calls = h.server.calls; assert.ok(calls.slice(1).every((c, i) => c.started - calls[i].started >= 1000));
});
test('completed revision two replays without another bulk and refuses missing local history', async (t) => {
  const h = harness(t), id = h.server.submit(creation()), p = await h.apply(id);
  assert.equal((await h.preview(id)).kind, 'already-applied'); assert.equal((await h.execute(p)).kind, 'already-applied'); assert.equal(h.server.bulkCount, 1);
  unlinkSync(join(h.stateRoot, 'native-history', `${p.operationKey}.json`));
  assert.equal((await h.preview(id)).reason, 'native-history-missing-reconcile-required'); assert.equal(h.server.bulkCount, 1);
});
test('wrong role, forged result and invalid create refuse without writes', async (t) => {
  const h = harness(t);
  assert.equal((await h.preview(h.server.submit(creation(), 'operator'))).reason, 'requester-role-required');
  assert.equal((await h.preview(h.server.submit(creation(), 'requester', { result_status: '已完成' }))).reason, 'command-not-pristine');
  const bad = creation(); bad.lines[0].quantity = '0'; assert.equal((await h.preview(h.server.submit(bad))).reason, 'rfq-positive-quantity-required');
  assert.equal(h.server.bulkCount, 0);
});
test('requester cannot return feedback, operator cannot dispatch', async (t) => {
  const h = harness(t); await h.apply(h.server.submit(creation()));
  assert.equal((await h.preview(h.server.submit(dispatch(h.server.records('61')[0]), 'operator'))).reason, 'rfq-owner-required');
  await h.apply(h.server.submit(dispatch(h.server.records('61')[0])));
  assert.equal((await h.preview(h.server.submit(feedback(h.server.records('62')[0]), 'requester'))).reason, 'assigned-operator-required'); assert.equal(h.server.bulkCount, 2);
});
test('stale preview and changed command or policy stop before a write', async (t) => {
  const h = harness(t), id = h.server.submit(creation()), p = await h.preview(id); assert.equal(p.kind, 'previewed');
  h.advance(900001); assert.equal((await h.execute(p)).reason, 'preview-expired-or-future');
  const p2 = await h.preview(id); h.server.mutate('64', id, (r) => { r.title.value = 'Changed'; }); assert.equal((await h.execute(p2)).reason, 'command-drift');
  const p3 = await h.preview(id); writeFileSync(h.files.policy, JSON.stringify({ ...JSON.parse(readFileSync(h.files.policy)), policy_version: 'changed' })); assert.equal((await h.execute(p3)).reason, 'preview-source-drift'); assert.equal(h.server.bulkCount, 0);
});
test('inbox conditional revision failure rolls back every base change', async (t) => {
  const h = harness(t), id = h.server.submit(creation()), p = await h.preview(id), before = h.server.snapshot();
  h.server.fault = 'reject-inbox'; const result = await h.execute(p); assert.equal(result.kind, 'refused-no-write', JSON.stringify(result)); assert.deepEqual(h.server.snapshot(), before);
  assert.ok(!existsSync(join(h.stateRoot, 'claims', `${digest(h.scope)}.json`)));
});
test('lost response retains shared claim, reconcile proves atomic inbox and business outcome without resend', async (t) => {
  const h = harness(t), id = h.server.submit(creation()), p = await h.preview(id); h.server.fault = 'postcommit-loss';
  assert.equal((await h.execute(p)).kind, 'outcome-unknown'); assert.equal(h.server.bulkCount, 1);
  assert.equal((await h.execute(p)).reason, 'native-history-missing-reconcile-required');
  const result = await h.runner.reconcile(h.target, p.run, h.output()); assert.equal(result.kind, 'reconciled-committed', JSON.stringify(result)); assert.equal(h.server.bulkCount, 1); assert.equal((await h.preview(id)).kind, 'already-applied');
});
test('unknown before commit is not resent and blocks original runtime aggregate', async (t) => {
  const h = harness(t), id = h.server.submit(creation()), p = await h.preview(id); h.server.fault = 'precommit-loss'; assert.equal((await h.execute(p)).kind, 'outcome-unknown');
  assert.equal((await h.runner.reconcile(h.target, p.run, h.output())).reason, 'outcome-still-unresolved'); assert.equal((await h.execute(p)).reason, 'scope-already-claimed');
  const input = join(h.base, 'old-input.json'); writeFileSync(input, JSON.stringify({ schema_version: '0.1', kind: 'source-business-preparation', system_id: 'nonstandard_rfq', contract_version: '0.1', fixture_id: 'old-fixture', business_date: '2026-11-15', payload: { rfqs: [{ record_key: 'old', title: 'Old', requested_date: '2026-11-15', items: [{ line_key: 'L1', product_name: 'Part', product_model: 'M', product_line: 'Line', requested_brand: 'Brand', unit: 'pc', buyer_label: 'buyer', quantity: '1.000' }] }] } }));
  const old = createSourceBusinessRunner({ ...h.dependencies, verifyBinding: async () => ({ fingerprint: h.fingerprint }) });
  const result = await old.preview(h.target, { blueprint: h.files.blueprint, configuration_run: h.files.configuration_run, input }, h.output()); assert.equal(result.reason, 'aggregate-outcome-unresolved', JSON.stringify(result)); assert.equal(h.server.bulkCount, 1);
});
test('reconcile does not release claim when inbox success was altered', async (t) => {
  const h = harness(t), id = h.server.submit(creation()), p = await h.preview(id); h.server.fault = 'postcommit-loss'; await h.execute(p);
  h.server.mutate('64', id, (r) => { r.result_rfq_key.value = 'wrong'; });
  const result = await h.runner.reconcile(h.target, p.run, h.output()); assert.equal(result.kind, 'outcome-unknown'); assert.equal(result.reason, 'command-result-readback-mismatch'); assert.ok(existsSync(join(h.stateRoot, 'claims', `${digest(h.scope)}.json`))); assert.equal(h.server.bulkCount, 1);
});
test('coordinated source edits cannot replace immutable creation ownership', async (t) => {
  const h = harness(t); await h.apply(h.server.submit(creation())); const record = h.server.records('61')[0];
  h.server.mutate('61', record.$id.value, (r) => { r.items.value.reverse(); });
  const result = await h.preview(h.server.submit(dispatch(record))); assert.equal(result.reason, 'rfq-owned-input-drift'); assert.equal(h.server.bulkCount, 1);
});

test('malformed bulk acknowledgment remains unknown until full atomic readback reconciliation', async (t) => {
  const h = harness(t), id = h.server.submit(creation()), p = await h.preview(id); h.server.fault = 'malformed-ack';
  assert.equal((await h.execute(p)).kind, 'outcome-unknown');
  assert.equal((await h.runner.reconcile(h.target, p.run, h.output())).kind, 'reconciled-committed'); assert.equal(h.server.bulkCount, 1);
});
test('final request mutation triggers conditional rollback and unresolved evidence', async (t) => {
  const h = harness(t), id = h.server.submit(creation()), p = await h.preview(id);
  h.server.beforeBulk = () => h.server.mutate('64', id, (r) => { r.title.value = 'Racing writer'; r.$revision.value = '2'; });
  const result = await h.execute(p); assert.equal(result.kind, 'outcome-unknown');
  assert.equal(h.server.records('61').length, 0); assert.equal(h.server.records('63').length, 0); assert.equal(h.server.records('64')[0].result_status.value, '');
  assert.ok(existsSync(join(h.stateRoot, 'claims', `${digest(h.scope)}.json`)));
});
test('shared unresolved original claim blocks native preview without a bulk', async (t) => {
  const h = harness(t); mkdirSync(join(h.stateRoot, 'claims'), { recursive: true });
  writeFileSync(join(h.stateRoot, 'claims', `${digest(h.scope)}.json`), JSON.stringify({ schema_version: '0.1', kind: 'source-business-claim', operation_key: 'a'.repeat(64) }));
  assert.equal((await h.preview(h.server.submit(creation()))).reason, 'aggregate-outcome-unresolved'); assert.equal(h.server.bulkCount, 0);
});
test('distinct duplicate feedback refuses after the first request and preserves complete facts', async (t) => {
  const h = harness(t); await h.apply(h.server.submit(creation())); await h.apply(h.server.submit(dispatch(h.server.records('61')[0])));
  const quote = h.server.records('62')[0], values = feedback(quote); await h.apply(h.server.submit(values, 'operator')); const before = h.server.records('61');
  const result = await h.preview(h.server.submit(values, 'operator')); assert.equal(result.reason, 'quote-not-pending'); assert.deepEqual(h.server.records('61'), before); assert.equal(h.server.bulkCount, 3);
});
test('corrupted native evidence and actor override fields cannot execute', async (t) => {
  const h = harness(t), id = h.server.submit(creation()), p = await h.preview(id), path = join(p.run, 'preview.json'), preview = JSON.parse(readFileSync(path));
  preview.data.identity.semantic.authority.actor_override = 'administrator'; writeFileSync(path, JSON.stringify(preview));
  assert.equal((await h.runner.execute(h.target, p.run, digest(preview))).reason, 'invalid-native-evidence');
  const injected = await h.runner.preview(h.target, { ...h.files, commandRecordId: id, actor: 'administrator' }, h.output()); assert.equal(injected.reason, 'native-sources-membership'); assert.equal(h.server.bulkCount, 0);
});

test('actual original runner unknown outcome blocks native command on the shared aggregate', async (t) => {
  const h = harness(t), input = join(h.base, 'legacy-input.json');
  writeFileSync(input, JSON.stringify({ schema_version: '0.1', kind: 'source-business-preparation', system_id: 'nonstandard_rfq', contract_version: '0.1', fixture_id: 'old-fixture', business_date: '2026-11-15', payload: { rfqs: [{ record_key: 'old', title: 'Old', requested_date: '2026-11-15', items: [{ line_key: 'L1', product_name: 'Part', product_model: 'M', product_line: 'Line', requested_brand: 'Brand', unit: 'pc', buyer_label: 'buyer', quantity: '1.000' }] }] } }));
  const old = createSourceBusinessRunner({ ...h.dependencies, verifyBinding: async () => ({ fingerprint: h.fingerprint }) });
  const preview = await old.preview(h.target, { blueprint: h.files.blueprint, configuration_run: h.files.configuration_run, input }, h.output()); assert.equal(preview.kind, 'previewed', JSON.stringify(preview));
  h.server.fault = 'precommit-loss'; const result = await old.execute(h.target, preview.run, preview.previewSha256); assert.equal(result.kind, 'outcome-unknown', JSON.stringify(result));
  assert.equal((await h.preview(h.server.submit(creation()))).reason, 'aggregate-outcome-unresolved'); assert.equal(h.server.bulkCount, 1);
});
