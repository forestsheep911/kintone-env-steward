import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as formula from '../../tools/source-business/domains/formula-balance.mjs';
import { auditApp } from '../../tools/source-business/model.mjs';
import { digest } from '../../tools/source-business/pure.mjs';
import { createSourceBusinessRunner } from '../../tools/source-business/runtime.mjs';

export const payload = (family = 'SYNTHETIC', amounts = ['20.000', '30.000', '10.000']) => ({ family, version: 1, product: 'Synthetic product', components: [
  { line_key: 'balance', material: 'Water', phase: 'A', role: '平衡' },
  ...amounts.map((dosage, index) => ({ line_key: `component-${index}`, material: `Material-${index}`, phase: ['B', 'Pre-mix', 'Kneader'][index % 3], role: '普通', dosage })),
] });
export const command = (value = payload(), occurrence = 'balance-once') => ({ schema_version: '0.1', kind: 'source-business-command', system_id: 'formula_balance', contract_version: '0.1', action_id: 'formula.balance', source_key: `${value.family}#${value.version}`, occurrence_key: occurrence, business_date: '2026-11-15', payload: value });
export const preparation = (formulas = [payload()], fixture = 'synthetic-inputs') => ({ schema_version: '0.1', kind: 'source-business-preparation', system_id: 'formula_balance', contract_version: '0.1', fixture_id: fixture, business_date: '2026-11-15', payload: { formulas } });
const response = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

export function fakeKintone(clock, {
  apps = new Map([['101', formula.definition.apps[0]], ['102', auditApp()]]),
  origin = 'https://synthetic.cybozu.com',
  listRequestedUsers = false,
} = {}) {
  let database = new Map([...apps.keys()].map((id) => [id, []]));
  let nextRecord = 1, nextRow = 1001;
  const server = { calls: [], bulkCount: 0, fault: null, actor: 'synthetic-operator', beforeFetch: null };
  const rows = (id) => database.get(String(id));
  server.records = (id = '101') => structuredClone(rows(id));
  server.record = (key, id = '101') => structuredClone(rows(id).find((row) => row.record_key.value === key));
  server.snapshot = () => structuredClone([...database]);
  server.mutate = (key, mutate, id = '101') => { const row = rows(id).find((item) => item.record_key.value === key); assert.ok(row, `missing synthetic record ${key}`); mutate(row); };
  server.delete = (key, id = '102') => database.set(id, rows(id).filter((row) => row.record_key.value !== key));
  function nativeFields(spec, source, prior = {}) {
    assert.ok(Object.keys(source).every((key) => spec.some((field) => field.code === key)), 'fake refuses unknown native fields');
    return Object.fromEntries(spec.map((field) => {
      if (!Object.hasOwn(source, field.code)) { assert.ok(Object.hasOwn(prior, field.code), `missing ${field.code}`); return [field.code, structuredClone(prior[field.code])]; }
      const entry = source[field.code]; assert.deepEqual(Object.keys(entry), ['value']);
      const value = field.type === 'SUBTABLE' ? entry.value.map((row) => {
        assert.ok(Object.keys(row).every((key) => ['id', 'value'].includes(key)));
        const old = prior[field.code]?.value.find((item) => item.id === row.id);
        assert.ok(!row.id || old, 'updated subtable IDs must exist');
        return { id: row.id ?? String(nextRow++), value: nativeFields(field.fields, row.value, old?.value) };
      }) : structuredClone(entry.value);
      return [field.code, { type: field.type, value }];
    }));
  }
  server.seed = (app, fields, creator) => {
    const id = String(nextRecord++), revision = '1';
    const record = { ...nativeFields(apps.get(app).fields, fields), $id: { type: '__ID__', value: id },
      $revision: { type: '__REVISION__', value: revision } };
    if (creator) record.Created_by = { type: 'CREATOR', value: { code: creator } };
    rows(app).push(record);
    return id;
  };
  function apply(requests, fault) {
    const proposed = structuredClone(database), results = [];
    for (let index = 0; index < requests.length; index++) {
      const request = requests[index];
      assert.equal(request.api, '/k/v1/records.json');
      const app = String(request.payload.app), spec = apps.get(app); assert.ok(spec, 'fake refuses unbound apps');
      const records = proposed.get(app), ids = [], revisions = [], updated = [];
      for (const change of request.payload.records) {
        if (request.method === 'POST') {
          const fields = nativeFields(spec.fields, change);
          assert.ok(!records.some((row) => row.record_key.value === fields.record_key.value), 'record_key must be unique');
          const id = String(nextRecord++);
          records.push({ ...fields, $id: { type: '__ID__', value: id }, $revision: { type: '__REVISION__', value: '1' } }); ids.push(id); revisions.push('1');
        } else {
          assert.equal(request.method, 'PUT');
          const position = records.findIndex((row) => row.$id.value === change.id); assert.ok(position >= 0, 'update ID must exist');
          const prior = records[position]; assert.equal(change.revision, prior.$revision.value, 'revision precondition');
          const revision = String(Number(prior.$revision.value) + 1), patch = structuredClone(change.record);
          if (fault === 'ignore-state' && app === '101') delete patch.state;
          records[position] = { ...prior, ...nativeFields(spec.fields, patch, prior), $revision: { type: '__REVISION__', value: revision } };
          updated.push({ id: change.id, revision });
        }
      }
      results.push(request.method === 'POST' ? { ids, revisions } : { records: updated });
      if (fault === 'reject-mid-bulk' && index === 1) return response({ code: 'SYNTHETIC_REJECTION', message: 'atomic rollback' }, 400);
    }
    database = proposed;
    if (fault === 'postcommit-loss') throw new Error('synthetic response loss after atomic commit');
    return response(fault === 'malformed-ack' ? { results: [] } : { results });
  }
  server.fetch = async (raw, options) => {
    const url = new URL(raw); assert.equal(url.origin, origin);
    const body = options.body === undefined ? null : JSON.parse(options.body);
    server.calls.push({ method: options.method, path: url.pathname, search: url.search, body, started: clock.now() });
    await server.beforeFetch?.({ url, options, body });
    if (url.pathname === '/v1/users.json') {
      const codes = [...url.searchParams].filter(([key]) => /^codes\[\d+\]$/.test(key)).map(([, code]) => code);
      return response({ users: (listRequestedUsers ? codes : [server.actor]).map(code => ({ code, valid: true })) });
    }
    if (url.pathname === '/k/v1/records.json') {
      assert.equal(options.method, 'GET');
      let values = rows(url.searchParams.get('app')); assert.ok(values);
      const query = url.searchParams.get('query'), key = /^record_key = "([A-Za-z0-9_.:#-]+)" limit 2$/.exec(query);
      const id = /^\$id = "(\d+)" limit 2$/.exec(query);
      if (key) values = values.filter((row) => row.record_key.value === key[1]);
      else if (id) values = values.filter((row) => row.$id.value === id[1]);
      else assert.match(query, /^order by \$id asc limit 100 offset [0-9]+$/);
      const totalCount = String(values.length), offset = key || id ? 0 : Number(query.match(/offset ([0-9]+)$/)[1]);
      const fields = [...url.searchParams].filter(([name]) => /^fields\[\d+\]$/.test(name)).map(([, value]) => value);
      values = [...values].sort((a, b) => Number(a.$id.value) - Number(b.$id.value)).slice(offset, offset + (key || id ? 2 : 100));
      return response({ records: values.map((row) => Object.fromEntries(fields.map((field) => [field, row[field]]))), totalCount });
    }
    assert.equal(url.pathname, '/k/v1/bulkRequest.json'); assert.equal(options.method, 'POST'); server.bulkCount++;
    const fault = server.fault; server.fault = null;
    if (fault === 'precommit-loss') throw new Error('synthetic no-response before atomic commit');
    if (fault === 'reject400') return response({ code: 'SYNTHETIC_REJECTION', message: 'atomic rollback' }, 400);
    if (fault === 'bulk-reject') return response({ results: body.requests.map((_, index) => index === 1 ? { code: 'SYNTHETIC_REJECTION', message: 'atomic rollback' } : {}) });
    return apply(body.requests, fault);
  };
  return server;
}

export function runtimeHarness(t, options = {}) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'source-business-runtime-')));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const base = join(workspace, 'outputs', 'kintone-env-steward'); mkdirSync(base, { recursive: true });
  const blueprint = join(base, 'blueprint.json'), configurationRun = join(base, 'configuration.json');
  writeFileSync(blueprint, JSON.stringify({ model: formula.definition })); writeFileSync(configurationRun, '{}\n');
  let epoch = Date.parse('2026-11-15T00:00:00Z'), sequence = 0;
  const clock = { now: () => epoch, sleep: async (ms) => { assert.ok(ms >= 0); epoch += ms; } };
  const server = options.server ?? fakeKintone(clock), target = { workspace, environmentId: 'synthetic-development', expectedOrigin: 'https://synthetic.cybozu.com' };
  const h = { workspace, base, blueprint, configurationRun, server, clock, target, implementation: '1'.repeat(64), fingerprint: '2'.repeat(64), username: 'synthetic-operator', password: 'synthetic-password',
    scope: { origin: target.expectedOrigin, environment_id: target.environmentId, system_id: 'formula_balance', space_id: '16', thread_id: '16', apps: [{ id: 'formulas', app_id: '101' }, { id: 'operation_audit', app_id: '102' }] },
    advance: (ms) => { epoch += ms; },
    output: (label) => join(base, `${++sequence}-${label}`),
    write: (name, input) => { const path = join(base, name); writeFileSync(path, `${JSON.stringify(input)}\n`); return path; },
  };
  h.stateRoot = options.stateRoot ?? join(workspace, '.kintone-env-steward', 'source-business');
  h.runner = createSourceBusinessRunner({ stateRoot: h.stateRoot, now: clock.now, clock, fetch: server.fetch, env: {}, implementationDigest: () => h.implementation,
    loadBinding: async ({ blueprintPath, configurationRun: config }) => ({ workspace, domain: formula, model: formula.definition, blueprint: JSON.parse(readFileSync(blueprintPath, 'utf8')), scope: structuredClone(h.scope), sourcePaths: { blueprint: blueprintPath, configuration_run: config }, sourceHashes: Object.fromEntries([blueprintPath, config].map((path) => [path, digest(readFileSync(path))])), authentication: { username: h.username, password: h.password } }),
    verifyBinding: async () => ({ fingerprint: h.fingerprint }),
  });
  h.preview = (input, label = 'preview') => h.runner.preview(target, { blueprint, configuration_run: configurationRun, input: h.write(`${++sequence}-input.json`, input) }, h.output(label));
  h.execute = (preview) => h.runner.execute(target, preview.run, preview.previewSha256);
  h.prepare = async (input = preparation()) => { const preview = await h.preview(input, 'prepare'); assert.equal(preview.kind, 'previewed', JSON.stringify(preview)); const result = await h.execute(preview); assert.equal(result.kind, 'business-action-verified', JSON.stringify(result)); return preview; };
  return h;
}
