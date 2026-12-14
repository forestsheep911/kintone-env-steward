import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as domain from '../tools/source-business/domains/stability-followup.mjs';
import { canonical, digest } from '../tools/source-business/pure.mjs';
import { expectedReceipt, guardRecord } from '../tools/source-business/transaction.mjs';
import { encodeRecord } from '../tools/source-business/native.mjs';
import { auditApp } from '../tools/source-business/model.mjs';
import { command, harness, metricReadings } from './fixtures/source-domains-b.mjs';
import { fakeKintone } from './fixtures/source-business-runtime-fake.mjs';
import { configuration, pilotPolicy, target } from '../tools/stability-entry/configuration.mjs';
import { authorizeCommand, commandResult, nativeCommitRequest, resultFields, validateReceipt, verifyCommandResult } from '../tools/stability-entry/contract.mjs';
import { parseObservationInput } from '../tools/stability-entry/readings.mjs';
import { createStabilityEntryRunner } from '../tools/stability-entry/runtime.mjs';

const pilot = pilotPolicy.batch_record_key;
const date = '2026-11-19';
const key = domain.observationKey(pilot, 'final', 1);
const loaded = { scope: target, domain, model: domain.definition,
  authentication: { username: pilotPolicy.executor_code },
  sourcePaths: { blueprint: 'blueprint' }, sourceHashes: { blueprint: '1'.repeat(64) } };
const entry = { binding: { inbox_app_id: '103', creator_field: 'Created_by' }, policy: pilotPolicy };
const client = async (endpoint, { codes }) => {
  assert.equal(endpoint, 'users');
  return { users: codes.map(code => ({ code, valid: true })) };
};
const derive = (record, before) => authorizeCommand(client, loaded, entry, record, before, { allowRefusal: true });

function fixture() {
  const h = harness(domain);
  const batch = { record_key: pilot, batch_key: pilot, plan_version: 1, product_name: '合成批次',
    final_base_date: '2026-08-31', pilot_base_date: '2026-10-31' };
  h.prepare({ batches: [batch] });
  h.apply(command(domain, 'schedule.initialize', pilot, {
    batch_record_key: pilot, plan_version: 1, final_base_date: batch.final_base_date, pilot_base_date: batch.pilot_base_date,
  }));
  h.before.guard = { id: '19', revision: '3', record: guardRecord(target, { guard: null }), table_ids: {} };
  h.before.captured_at = date + 'T00:00:00Z';
  h.before.manifests = [];
  function request(revise = false, values = {}) {
    const [batch] = h.before.roles.batch;
    const row = h.before.roles.observation.find(({ record }) => record.record_key === key);
    return {
      app_id: '103', record_id: revise ? '91' : '90', revision: '1',
      creator_code: revise ? pilotPolicy.reviser_code : pilotPolicy.recorder_code,
      payload: {
        action: revise ? 'observation.revise' : 'observation.record', batch_id: batch.id, batch_revision: batch.revision,
        observation_id: row.id, observation_revision: row.revision, measured_date: date,
        readings_json: JSON.stringify(metricReadings(revise ? '0.123' : '0.000')),
        reason: revise ? '复测补正' : '', ...values,
      },
      result: Object.fromEntries(resultFields.map(field => [field, ''])),
    };
  }
  return { ...h, request };
}

test('reading contract rejects duplicate JSON keys, hidden values on missing metrics, and invalid numbers', () => {
  const { request } = fixture();
  const { payload } = request();
  const { readings } = parseObservationInput(payload);
  assert.equal(readings.find(row => row.metric === 'ph').numeric_value, '0.000');
  assert.deepEqual(readings.find(row => row.metric === 'hardness'), { metric: 'hardness', presence: 'missing' });
  assert.throws(() => parseObservationInput({ ...payload, readings_json: payload.readings_json.replace('"metric":"viscosity"', '"metric":"viscosity","metric":"viscosity"') }), { code: 'stability-readings-format' });
  assert.throws(() => parseObservationInput({ ...payload, readings_json: payload.readings_json.replace('"presence":"missing"', '"presence":"missing","numeric_value":"0.000"') }), { code: 'stability-missing-value' });
  assert.throws(() => parseObservationInput({ ...payload, readings_json: payload.readings_json.replace('0.000', '999999999.001') }), { code: 'stability-reading-value' });
  assert.throws(() => parseObservationInput({ ...payload, readings_json: payload.readings_json.replace('0.000', '-0.000') }), { code: 'stability-reading-value' });
  assert.throws(() => parseObservationInput({ ...payload, readings_json: JSON.stringify(readings.map(({ metric }) => ({ metric, presence: 'missing' }))) }), { code: 'stability-all-readings-missing' });
  assert.throws(() => parseObservationInput({ ...payload, action: 'observation.revise' }), { code: 'stability-revision-reason' });
});

test('register zero, revise with a reason, and retain the native rows of version one', async () => {
  const h = fixture(), first = h.request();
  const recorded = await derive(first, h.before);
  assert.deepEqual(recorded.plan.changes.map(({ role, key }) => [role, key]), [['observation', key]]);
  h.apply(recorded.identity.semantic.input);
  const row = h.before.roles.observation.find(({ record }) => record.record_key === key);
  const nativeIds = structuredClone(row.table_ids.readings);
  const firstRows = structuredClone(row.record.readings);
  assert.equal(firstRows.find(reading => reading.metric === 'ph').numeric_value, '0.000');

  const second = h.request(true), old = structuredClone(h.before);
  await assert.rejects(derive({ ...second, creator_code: pilotPolicy.recorder_code }, h.before), { code: 'stability-requester-role' });
  const { identity, plan } = await derive(second, h.before);
  const receipt = expectedReceipt(loaded, identity, old, plan, date + 'T01:02:03.000Z', pilotPolicy.executor_code, '2'.repeat(64));
  const request = nativeCommitRequest(loaded, entry, old, plan, receipt, identity, second);
  assert.deepEqual(request.requests.map(({ payload }) => payload.app), ['71', '72', '72', '103']);
  assert.equal(request.requests[0].payload.records[0].record.readings.value[1].id, nativeIds['1#ph']);
  assert.equal(request.requests[0].payload.records[0].record.readings.value[9].id, undefined);
  const completed = { ...second, revision: '2', result: commandResult(loaded, identity) };
  assert.ok(verifyCommandResult(loaded, identity, second, completed));
  assert.equal(validateReceipt(loaded, entry, { revision: '1', record: receipt }, completed, old).identity.operation_key, identity.operation_key);
  h.apply(identity.semantic.input);
  const after = h.before.roles.observation.find(({ record }) => record.record_key === key);
  assert.deepEqual(after.record.readings.slice(0, 8), firstRows);
  assert.equal(after.record.readings[9].numeric_value, '0.123');
  assert.equal(after.record.readings[9].revision_reason, '复测补正');
  assert.equal(after.table_ids.readings['1#ph'], nativeIds['1#ph']);

  const stale = await derive({ ...second, record_id: '92' }, h.before);
  assert.equal(stale.plan.code, 'stability-stale-target');
  const saved = canonical(h.before);
  const refusal = nativeCommitRequest(loaded, entry, h.before, stale.plan, null, stale.identity, { ...second, record_id: '92' });
  assert.deepEqual(refusal.requests.map(({ payload }) => payload.app), ['103']);
  assert.equal(canonical(h.before), saved);
});

test('rejects a foreign batch, impossible future native revision, and non-pristine request', async () => {
  const h = fixture();
  await assert.rejects(derive(h.request(false, { batch_id: '999' }), h.before), { code: 'stability-target-outside-pilot' });
  await assert.rejects(derive(h.request(false, { observation_revision: '99' }), h.before), { code: 'stability-stale-target' });
  await assert.rejects(derive({ ...h.request(), revision: '2' }, h.before), { code: 'stability-command-not-pristine' });
  assert.equal(typeof createStabilityEntryRunner().preview, 'function');
});

test('the native runner commits the first observation, reconciles a lost revision response and verifies an old request history', async (t) => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'stability-native-')));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const output = join(workspace, 'outputs', 'kintone-env-steward');
  mkdirSync(output, { recursive: true });
  const files = Object.fromEntries(['blueprint', 'configuration_run', 'entry_binding']
    .map(name => [name, join(output, name + '.json')]));
  for (const path of Object.values(files)) writeFileSync(path, '{}');
  const sourceHashes = Object.fromEntries(Object.values(files).map(path => [path, digest(Buffer.from('{}'))]));
  let epoch = Date.parse(date + 'T02:00:00Z');
  const clock = { now: () => epoch, sleep: async ms => { epoch += ms; } };
  const apps = new Map([['70', domain.definition.apps[0]], ['71', domain.definition.apps[1]], ['72', auditApp()],
    ['103', { fields: Object.values(configuration.properties) }]]);
  const server = fakeKintone(clock, { apps, origin: target.origin, listRequestedUsers: true });
  const prestate = fixture().before;
  for (const app of target.apps.slice(0, 2)) for (const row of prestate.roles[app.id]) {
    server.seed(app.app_id, encodeRecord(apps.get(app.app_id), row.record));
  }
  server.seed('72', encodeRecord(auditApp(), prestate.guard.record));
  const run = createStabilityEntryRunner({
    stateRoot: join(workspace, 'state'), now: clock.now, clock, fetch: server.fetch,
    implementationDigest: () => '9'.repeat(64),
    loadBinding: async () => ({ ...loaded, workspace, sourcePaths: { blueprint: files.blueprint, configuration_run: files.configuration_run },
      sourceHashes: { [files.blueprint]: sourceHashes[files.blueprint], [files.configuration_run]: sourceHashes[files.configuration_run] },
      authentication: { ...loaded.authentication, password: 'mock' } }),
    loadEntryBinding: async () => ({ ...entry, sourcePaths: { entry_binding: files.entry_binding },
      sourceHashes: { [files.entry_binding]: sourceHashes[files.entry_binding] } }),
    verifyEntryBinding: async () => ({ fingerprint: 'f'.repeat(64) }),
  });
  const executionTarget = { workspace, environmentId: target.environment_id, expectedOrigin: target.origin };
  function submit(revise = false) {
    const [batch] = server.records('70'), row = server.record(key, '71');
    const draft = fixture().request(revise);
    const values = {
      ...draft.payload, ...draft.result, batch_id: batch.$id.value, batch_revision: batch.$revision.value,
      observation_id: row.$id.value, observation_revision: row.$revision.value,
    };
    return server.seed('103', Object.fromEntries(Object.entries(values).map(([field, value]) => [field, { value }])),
      draft.creator_code);
  }
  const preview = (id, label) => run.preview(executionTarget, { ...files, commandRecordId: id }, join(output, label));
  const execute = decision => run.execute(executionTarget, decision.run, decision.previewSha256);
  const first = await preview(submit(), 'first');
  assert.equal(first.kind, 'previewed', JSON.stringify(first));
  assert.equal((await execute(first)).kind, 'business-action-verified');
  const originalRows = server.record(key, '71').readings.value;
  assert.equal(originalRows[1].value.numeric_value.value, '0.000');

  const staleRequest = submit(true), correction = await preview(submit(true), 'correction');
  assert.equal(correction.kind, 'previewed', JSON.stringify(correction));
  server.fault = 'postcommit-loss';
  assert.equal((await execute(correction)).kind, 'outcome-unknown');
  const reconciliation = await run.reconcile(executionTarget, correction.run, join(output, 'reconcile'));
  assert.equal(reconciliation.kind, 'reconciled-committed', JSON.stringify(reconciliation));
  assert.equal(server.bulkCount, 2);
  const current = server.record(key, '71');
  assert.deepEqual(current.readings.value.slice(0, 8), originalRows);
  assert.equal(current.readings.value[9].value.numeric_value.value, '0.123');
  assert.equal((await execute(first)).currentStateStatus, 'changed');

  const stale = await preview(staleRequest, 'stale');
  assert.equal(stale.refusal, 'stability-stale-target', JSON.stringify(stale));
  assert.equal(stale.requests, 1);
  assert.equal((await execute(stale)).kind, 'business-refusal-verified');
  assert.deepEqual(server.record(key, '71'), current);
  assert.equal(server.bulkCount, 3);
});
