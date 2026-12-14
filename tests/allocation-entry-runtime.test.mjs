import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as domain from '../tools/source-business/domains/project-month-allocation.mjs';
import { fakeKintone } from './fixtures/source-business-runtime-fake.mjs';
import { digest } from '../tools/source-business/pure.mjs';
import { guardRecord } from '../tools/source-business/transaction.mjs';
import { auditApp } from '../tools/source-business/model.mjs';
import { encodeRecord } from '../tools/source-business/native.mjs';
import { createAllocationEntryRunner } from '../tools/allocation-entry/runtime.mjs';
import { configuration, employees, month, pilotPolicy, projects, resultFields, target } from '../tools/allocation-entry/configuration.mjs';
import { parseRows } from '../tools/allocation-entry/inputs.mjs';

const [alpha, beta] = Object.keys(projects), [alice, bob] = Object.keys(employees);
const date = '2026-11-19';
const fields = entries => Object.fromEntries(Object.entries(entries).map(([code, value]) => [code, { value }]));
const rows = (rate, employee = alice) => [{ line_key: 'L1', employee_key: employee, allocation_rate: rate }];

function fixture(t) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'allocation-native-')));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const output = join(workspace, 'outputs', 'kintone-env-steward');
  mkdirSync(output, { recursive: true });
  const files = Object.fromEntries(['blueprint', 'configuration_run', 'entry_binding'].map(name => [name, join(output, name + '.json')]));
  for (const path of Object.values(files)) writeFileSync(path, '{}');
  const hashes = Object.fromEntries(Object.values(files).map(path => [path, digest(Buffer.from('{}'))]));
  let epoch = Date.parse(date + 'T03:00:00Z');
  const clock = { now: () => epoch, sleep: async ms => { epoch += ms; } };
  const apps = new Map(target.apps.map(({ id, app_id }) => [app_id, id === 'operation_audit'
    ? auditApp() : domain.definition.apps.find(app => app.id === id)]));
  apps.set('105', { fields: Object.values(configuration.properties) });
  const server = fakeKintone(clock, { apps, origin: target.origin, listRequestedUsers: true });
  server.seed('79', encodeRecord(auditApp(), guardRecord(target, { guard: null })));
  const runner = createAllocationEntryRunner({
    stateRoot: join(workspace, 'state'), now: clock.now, clock, fetch: server.fetch, implementationDigest: () => '9'.repeat(64),
    loadBinding: async () => ({ workspace, scope: target, domain, model: domain.definition,
      sourcePaths: { blueprint: files.blueprint, configuration_run: files.configuration_run },
      sourceHashes: { [files.blueprint]: hashes[files.blueprint], [files.configuration_run]: hashes[files.configuration_run] },
      authentication: { username: pilotPolicy.executor_code, password: 'mock' } }),
    loadEntryBinding: async () => ({ binding: { inbox_app_id: '105', creator_field: 'Created_by' }, policy: pilotPolicy,
      sourcePaths: { entry_binding: files.entry_binding }, sourceHashes: { [files.entry_binding]: hashes[files.entry_binding] } }),
    verifyEntryBinding: async () => ({ fingerprint: 'f'.repeat(64) }),
  });
  const executionTarget = { workspace, environmentId: target.environment_id, expectedOrigin: target.origin };
  const declaration = project => server.record(projects[project].declaration, '76');
  const summary = employee => server.records('78').find(row => row.employee_key.value === employee && row.month.value === month);
  const basis = () => JSON.stringify(Object.keys(employees).map(employee => {
    const row = summary(employee);
    return row ? row.$id.value + ':' + row.$revision.value : '';
  }));
  function submit(project_key, action, items, overrides = {}, creator) {
    const source = action === 'allocation.submit' ? null : declaration(project_key);
    const request = {
      action, project_key, declaration_id: source?.$id.value || '', declaration_revision: source?.$revision.value || '',
      effective_date: date, rows_json: items === undefined ? '' : JSON.stringify(items),
      summary_basis: source ? basis() : '', ...overrides,
      ...Object.fromEntries(resultFields.map(key => [key, ''])),
    };
    return server.seed('105', fields(request), creator ??
      (action === 'allocation.submit' ? pilotPolicy.submitter_code : pilotPolicy.coordinator_code));
  }
  const preview = (id, label) => runner.preview(executionTarget, { ...files, commandRecordId: id }, join(output, label));
  const execute = planned => runner.execute(executionTarget, planned.run, planned.previewSha256);
  const prepare = async (id, label) => {
    const planned = await preview(id, label);
    assert.equal(planned.kind, 'previewed', JSON.stringify(planned));
    return planned;
  };
  const apply = async (id, label) => {
    const planned = await prepare(id, label);
    const result = await execute(planned);
    assert.equal(result.kind, 'business-action-verified', JSON.stringify(result));
    return planned;
  };
  return { server, declaration, summary, submit, preview, execute, prepare, apply,
    reconcile: planned => runner.reconcile(executionTarget, planned.run, join(output, 'reconciliation')) };
}

test('ordinary submissions create real drafts, with cross-project stale-basis rejection and reassignments preserving the source row', async t => {
  const f = fixture(t);
  const initial = f.submit(alpha, 'allocation.submit', rows('60.000'));
  const first = await f.apply(initial, 'submit-alpha');
  await f.apply(f.submit(beta, 'allocation.submit', rows('40.000')), 'submit-beta');
  assert.equal(f.declaration(alpha).state.value, 'draft');
  assert.equal(f.server.records('78').length, 0);
  const receipt = f.server.records('105').find(row => row.$id.value === initial);
  assert.equal(receipt.result_status.value, '草案已登记');
  assert.equal(receipt.result_declaration_key.value, projects[alpha].declaration);
  assert.equal(receipt.result_link.value, '');

  const staleCollection = f.submit(beta, 'allocation.collect');
  await f.apply(f.submit(alpha, 'allocation.collect'), 'collect-alpha');
  assert.equal(f.summary(alice).total_rate.value, '60.000');
  const stale = await f.prepare(staleCollection, 'stale-summary');
  assert.equal(stale.refusal, 'allocation-entry-stale-summary', JSON.stringify(stale));
  assert.equal(stale.requests, 1);
  assert.equal((await f.execute(stale)).kind, 'business-refusal-verified');
  assert.equal(f.declaration(beta).state.value, 'draft');
  await f.apply(f.submit(beta, 'allocation.collect'), 'collect-beta');
  assert.equal(f.summary(alice).total_rate.value, '100.000');
  const saved = f.server.records('77').find(row => row.declaration_key.value === projects[beta].declaration);
  const oldSource = f.submit(alpha, 'allocation.replace', rows('55.000'));
  await f.apply(f.submit(alpha, 'allocation.replace', rows('50.000')), 'adjust-alpha');
  assert.equal(f.summary(alice).total_rate.value, '90.000');
  const old = await f.prepare(oldSource, 'old-source');
  assert.equal(old.refusal, 'allocation-entry-stale-target');
  assert.equal((await f.execute(old)).kind, 'business-refusal-verified');

  const reassign = await f.prepare(f.submit(beta, 'allocation.replace', rows('40.000', bob)), 'reassign');
  f.server.fault = 'postcommit-loss';
  assert.equal((await f.execute(reassign)).kind, 'outcome-unknown');
  assert.equal((await f.reconcile(reassign)).kind, 'reconciled-committed');
  assert.equal(f.summary(alice).total_rate.value, '50.000');
  assert.equal(f.summary(bob).total_rate.value, '40.000');
  const reassigned = f.server.records('77').find(row => row.declaration_key.value === projects[beta].declaration);
  assert.equal(reassigned.$id.value, saved.$id.value);
  assert.equal(reassigned.line_key.value, saved.line_key.value);
  assert.equal(reassigned.employee_key.value, bob);
  assert.equal((await f.execute(first)).currentStateStatus, 'changed');
  await f.apply(f.submit(beta, 'allocation.replace', []), 'remove');
  const removed = f.server.records('77').find(row => row.declaration_key.value === projects[beta].declaration);
  assert.equal(removed.$id.value, saved.$id.value);
  assert.equal(removed.state.value, 'inactive');
  assert.equal(f.summary(bob).total_rate.value, '0.000');
});

test('role gates, 0.000, duplicate draft and invalid dates have independent outcomes', async t => {
  const f = fixture(t);
  assert.equal(parseRows(JSON.stringify(rows('0.000')), false)[0].allocation_rate, '0.000');
  assert.throws(() => parseRows(JSON.stringify(rows('100.001')), false), { code: 'allocation-entry-invalid-row' });
  const misuse = await f.preview(f.submit(alpha, 'allocation.submit', rows('0.000'), {}, pilotPolicy.coordinator_code), 'wrong-role');
  assert.equal(misuse.reason, 'allocation-entry-requester-role');
  assert.equal(f.server.bulkCount, 0);
  const future = await f.prepare(f.submit(alpha, 'allocation.submit', rows('0.000'), { effective_date: '2026-11-20' }), 'future');
  assert.equal(future.refusal, 'allocation-entry-date');
  assert.equal((await f.execute(future)).kind, 'business-refusal-verified');
  assert.equal(f.declaration(alpha), undefined);
  await f.apply(f.submit(alpha, 'allocation.submit', rows('0.000')), 'zero');
  const duplicate = await f.prepare(f.submit(alpha, 'allocation.submit', rows('20.000')), 'duplicate');
  assert.equal(duplicate.refusal, 'allocation-entry-duplicate-draft');
  assert.equal((await f.execute(duplicate)).kind, 'business-refusal-verified');
  assert.equal(f.declaration(alpha).items.value[0].value.allocation_rate.value, '0.000');
});
