import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, realpathSync, rmSync, existsSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as rfq from '../../tools/source-business/domains/nonstandard-rfq.mjs';
import { auditApp } from '../../tools/source-business/model.mjs';
import { digest } from '../../tools/source-business/pure.mjs';
import { createRfqEntryRunner } from '../../tools/rfq-entry/runtime.mjs';
import { requestFields, resultFields, lineFields } from '../../tools/rfq-collaboration-v3/contract.mjs';
import {predecessorImplementationDigest,implementationDigest} from '../../tools/rfq-collaboration-v3/source.mjs';
import {createCollaborationRunner} from '../../tools/rfq-collaboration-v3/runtime.mjs';
import * as successor from '../../tools/rfq-collaboration-v3/domain.mjs';
import {readSnapshot} from '../../tools/source-business/runtime.mjs';
import {createTransport} from '../../tools/source-business/transport.mjs';
import {collectAudit,establishCutover} from '../../tools/rfq-collaboration-v3/history.mjs';
import { createSourceBusinessRunner } from '../../tools/source-business/runtime.mjs';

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
export function harness(t) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'rfq-entry-'))); t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const base = join(workspace, 'outputs', 'kintone-env-steward'); mkdirSync(base, { recursive: true });
  const files = Object.fromEntries(['blueprint', 'configuration_run', 'entry_binding', 'policy'].map((key) => [key, join(base, `${key}.json`)]));
  const policy = { schema_version: '0.2', kind: 'rfq-entry-policy', executor_code: 'administrator', requester_codes: ['requester'], operator_code: 'operator', policy_version: 'pilot1' };
  for (const [key, path] of Object.entries(files)) writeFileSync(path, JSON.stringify(key === 'policy' ? policy : {}));
  let epoch = Date.parse('2026-11-15T00:00:00Z'), n = 0;
  const clock = { now: () => epoch, sleep: async (ms) => { epoch += ms; } }, target = { workspace, environmentId: 'development', expectedOrigin: 'https://synthetic.cybozu.com' }, server = fake(clock);
  const h = { workspace, base, files, clock, target, server, stateRoot: join(workspace, 'state'), fingerprint: '2'.repeat(64), implementation: predecessorImplementationDigest(), advance: (ms) => { epoch += ms; }, output: () => join(base, `run${++n}`) };
  h.scope = { origin: target.expectedOrigin, environment_id: 'development', system_id: 'nonstandard_rfq', space_id: '17', thread_id: '17', apps: [{ id: 'rfq', app_id: '61' }, { id: 'quote', app_id: '62' }, { id: 'operation_audit', app_id: '63' }] };
  h.bindingLoader = async () => ({ workspace, domain: rfq, model: rfq.definition, scope: structuredClone(h.scope), sourcePaths: { blueprint: files.blueprint, configuration_run: files.configuration_run }, sourceHashes: Object.fromEntries(['blueprint', 'configuration_run'].map((key) => [files[key], digest(readFileSync(files[key]))])), authentication: { username: 'administrator', password: 'test-secret' } });
  const entryLoader = async () => ({ binding: { inbox_app_id: '64', creator_field: 'Created_by' }, policy: JSON.parse(readFileSync(files.policy)), sourcePaths: { entry_binding: files.entry_binding, policy: files.policy }, sourceHashes: Object.fromEntries(['entry_binding', 'policy'].map((key) => [files[key], digest(readFileSync(files[key]))])) });
  h.entryLoader=entryLoader;
  h.dependencies = { stateRoot: h.stateRoot, now: clock.now, clock, fetch: server.fetch, loadBinding: h.bindingLoader, loadEntryBinding: entryLoader, verifyEntryBinding: async () => ({ fingerprint: h.fingerprint }), implementationDigest: () => h.implementation };
  h.runner = createRfqEntryRunner(h.dependencies);
  h.preview = (id) => h.runner.preview(target, { ...files, commandRecordId: id }, h.output());
  h.execute = (p) => h.runner.execute(target, p.run, p.previewSha256);
  h.apply = async (id) => { const p = await h.preview(id); assert.equal(p.kind, 'previewed', JSON.stringify(p)); const result = await h.execute(p); assert.equal(result.kind, 'business-action-verified', JSON.stringify(result)); return p; };
  h.oldRuns=[];
  const apply=h.apply;h.apply=async(id)=>{const p=await apply(id);h.oldRuns.push(p.run);return p;};
  h.activate=async()=>{
    const original=await h.bindingLoader(),entry=await entryLoader();
    original.sourcePaths={...original.sourcePaths,...entry.sourcePaths};original.sourceHashes={...original.sourceHashes,...entry.sourceHashes};original.originalSourceHashes=structuredClone(original.sourceHashes);
    const client=createTransport({origin:target.expectedOrigin,username:'administrator',password:'test-secret',stateRoot:h.stateRoot,clock,fetcher:server.fetch});
    const baseline=await readSnapshot(client,original,clock.now),cutover=await establishCutover(client,original,entry,h.stateRoot,{business_runs:h.oldRuns,refusal_runs:[]},baseline);
    const binding=join(base,'evolution-binding.json');writeFileSync(binding,'{}');
    h.evolution={binding:{inbox_app_id:'64'},activation:{baseline,audit:cutover.audit,legacy_proofs:cutover.proofs,legacy_refusals:[]}};
    h.newDependencies={...h.dependencies,implementationDigest,loadEvolution:async()=>{const loaded=await h.bindingLoader();loaded.domain=successor;loaded.model=successor.definition;loaded.sourcePaths={...original.sourcePaths,binding};loaded.originalSourceHashes=original.originalSourceHashes;loaded.sourceHashes={...original.sourceHashes,[binding]:digest(readFileSync(binding))};loaded.evolution=h.evolution;return {loaded,entry};},verifyEvolution:async()=>({fingerprint:h.fingerprint})};
    h.runner=createCollaborationRunner(h.newDependencies);
    h.preview=id=>h.runner.preview(target,{binding,commandRecordId:id},h.output());
    h.history=id=>h.runner.history(target,{binding,commandRecordId:id},h.output());
    h.apply=async(id)=>{const p=await h.preview(id);assert.equal(p.kind,'previewed',JSON.stringify(p));const result=await h.execute(p);assert.equal(result.kind,p.purpose==='business'?'business-action-verified':'refusal-published',JSON.stringify(result));return p;};
  };
  return h;
}

export const creation = () => ({ action: 'rfq.create', title: 'Native requester RFQ', requested_date: '2026-11-15', lines: [1, 2].map((n) => ({ product_name: `Part ${n}`, product_model: `Model ${n}`, product_line: 'Hardware', requested_brand: 'Brand', unit: 'pcs', quantity: '2' })) });
export const dispatch = (record) => ({ action: 'rfq.dispatch', rfq_key: record.record_key.value, input_version: record.input_version.value, input_digest: record.input_digest.value, dispatch_date: '2026-11-15' });
export const feedback = (quote) => ({ action: 'quote.feedback', rfq_key: quote.rfq_key.value, quote_key: quote.record_key.value, input_version: quote.source_input_version.value, input_digest: quote.source_input_digest.value, quote_version: quote.quote_version.value, feedback_date: '2026-11-15', material_code: 'M1', supplier_name: 'Supplier', contact_name: 'Contact', contact_phone: '555', manufacturer_model: 'Model', confirmed_brand: 'Brand', procurement_note: 'Available', moq: '1', lead_days: '2', purchase_price: '0', sales_price: '1.50' });
