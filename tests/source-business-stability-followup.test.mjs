import test from 'node:test';
import assert from 'node:assert/strict';
import * as domain from '../tools/source-business/domains/stability-followup.mjs';
import { validateInput } from '../tools/source-business/model.mjs';
import { decisionFor } from '../tools/source-business/transaction.mjs';
import { command, harness, preparation, stabilityBatch, metricReadings } from './fixtures/source-domains-b.mjs';

const initialize = (batch) => command(domain, 'schedule.initialize', batch.record_key, { batch_record_key: batch.record_key, plan_version: batch.plan_version, final_base_date: batch.final_base_date, pilot_base_date: batch.pilot_base_date }, `initialize-${batch.record_key}`);
const record = (batch, month = 1, ph = '0.000') => command(domain, 'observation.record', domain.observationKey(batch.record_key, 'final', month), { observation_key: domain.observationKey(batch.record_key, 'final', month), batch_record_key: batch.record_key, plan_version: batch.plan_version, track: 'final', period_months: month, measured_date: '2026-11-15', readings: metricReadings(ph) }, `record-${batch.record_key}-${month}`);
function revise(h, batch, revision, ph) { const input = record(batch, 1, ph), current = h.record('observation', input.source_key); input.action_id = 'observation.revise'; input.occurrence_key = `revise-${revision}`; input.payload = { ...input.payload, expected_reading_revision: revision, expected_current_digest: current.current_digest, reason: 'SYNTHETIC remeasurement' }; return input; }

test('stability enforces absolute numeric bounds for records, corrections and retained history', () => {
  for (const boundary of ['999999999.000', '-999999999.000']) {
    const h = harness(domain), batch = stabilityBatch(); h.prepare({ batches: [batch] }); h.apply(initialize(batch));
    assert.equal(h.apply(record(batch, 1, boundary)).kind, 'planned');
    assert.equal(h.apply(revise(h, batch, 1, boundary === '999999999.000' ? '-999999999.000' : '999999999.000')).kind, 'planned');
  }
  for (const overflow of ['999999999.001', '-999999999.001', '999999999999.999']) {
    const h = harness(domain), batch = stabilityBatch(); h.prepare({ batches: [batch] }); h.apply(initialize(batch));
    h.assertRefused(record(batch, 1, overflow), 'metric-reading-out-of-range');
    h.apply(record(batch)); h.assertRefused(revise(h, batch, 1, overflow), 'metric-reading-out-of-range');
    h.apply(revise(h, batch, 1, '1.000'));
    for (const revision of ['1', '2']) {
      const context = structuredClone(h.before);
      const observation = context.roles.observation.find((entry) => entry.record.record_key === domain.observationKey(batch.record_key, 'final', 1));
      observation.record.readings.find((row) => row.row_revision === revision && row.metric === 'ph').numeric_value = overflow;
      const before = structuredClone(context), result = decisionFor(domain, record(batch, 3), context);
      assert.equal(result.kind, 'refused'); assert.equal(result.code, 'metric-reading-out-of-range'); assert.deepEqual(result.changes, []); assert.deepEqual(context, before);
    }
  }
});

test('stability actual initialize uses independent month-end calendars and zero remains distinct from missing', () => {
  const h = harness(domain), batch = stabilityBatch(); h.prepare({ batches: [batch] }); const init = initialize(batch); assert.equal(h.apply(init).changes.length, 13);
  assert.equal(h.before.roles.observation.length, 12); assert.equal(h.record('observation', domain.observationKey(batch.record_key, 'final', 1)).due_date, '2024-02-29');
  assert.equal(h.record('observation', domain.observationKey(batch.record_key, 'pilot', 12)).due_date, '2025-02-28');
  const input = record(batch), identity = h.semantic(input); h.apply(input); const current = h.record('observation', input.source_key);
  assert.equal(current.readings.find((row) => row.metric === 'ph').numeric_value, '0.000'); assert.equal(current.readings.find((row) => row.metric === 'ph').presence, 'present'); assert.equal(current.readings.find((row) => row.metric === 'hardness').numeric_value, '');
  const priorIds = structuredClone(h.before.roles.observation.find((entry) => entry.record.record_key === input.source_key).table_ids.readings);
  const oldRows = structuredClone(current.readings), correction = revise(h, batch, 1, '0.010'); h.apply(correction); const after = h.record('observation', input.source_key);
  const afterIds = h.before.roles.observation.find((entry) => entry.record.record_key === input.source_key).table_ids.readings;
  for (const [key, id] of Object.entries(priorIds)) assert.equal(afterIds[key], id, 'prior native reading row identity remains unchanged');
  assert.equal(after.reading_revision, '2'); assert.equal(after.readings.length, 16); assert.deepEqual(after.readings.slice(0, 8), oldRows); assert.equal(after.readings.find((row) => row.row_revision === '2' && row.metric === 'ph').numeric_value, '0.010');
  assert.equal(h.before.roles.observation.filter((entity) => entity.record.state === 'empty').length, 11); assert.deepEqual(h.semantic(input), identity); h.assertRefused(input, 'observation-not-empty');
});
test('stability new plan is empty, old measurement persists, initialize and stale revisions refuse', () => {
  const h = harness(domain), batch = stabilityBatch(); h.prepare({ batches: [batch] }); const init = initialize(batch); h.apply(init); h.apply(record(batch));
  h.assertRefused(init, 'already-initialized'); const old = structuredClone(h.record('observation', domain.observationKey(batch.record_key, 'final', 1)));
  const next = stabilityBatch('SYNTHETIC-B2', 2, batch.record_key); next.final_base_date = '2026-01-31'; h.prepare({ batches: [next] }, 'SYNTHETIC-version2'); h.apply(initialize(next));
  assert.equal(h.before.roles.observation.length, 24); assert.deepEqual(h.record('observation', old.record_key), old); assert.equal(h.record('observation', domain.observationKey(next.record_key, 'final', 1)).state, 'empty');
  const stale = revise(h, batch, 1, '0.010'); const copy = structuredClone(stale); h.apply(stale); h.assertRefused(copy, 'stale-reading');
  const wrong = revise(h, batch, 2, '1.000'); wrong.payload.plan_version = 2; h.assertRefused(wrong, 'batch-version-mismatch');
});
test('stability preserves exactly ten revisions and rejects overflow, missing snapshots and unknown fields', () => {
  const h = harness(domain), batch = stabilityBatch(); h.prepare({ batches: [batch] }); h.apply(initialize(batch)); h.apply(record(batch));
  for (let revision = 1; revision <= 10; revision++) h.apply(revise(h, batch, revision, `${revision}.000`));
  assert.equal(h.record('observation', domain.observationKey(batch.record_key, 'final', 1)).readings.length, 88); h.assertRefused(revise(h, batch, 11, '11.000'), 'revision-limit-or-reason');
  const allMissing = record(batch, 3); allMissing.payload.readings = allMissing.payload.readings.map(({ metric }) => ({ metric, presence: 'missing' })); h.assertRefused(allMissing, 'all-readings-missing');
  const malformed = record(batch, 3); malformed.payload.readings[1].numeric_value = '-0.000'; assert.throws(() => validateInput(malformed, domain.definition), { code: 'invalid-domain-payload' });
  const badDate = stabilityBatch('SYNTHETIC-BAD'); badDate.final_base_date = '2026-02-30'; assert.throws(() => h.apply(preparation(domain, { batches: [badDate] }, 'SYNTHETIC-bad-date')), { code: 'invalid-business-date' });
  const forged = stabilityBatch(); forged.state = 'initialized'; assert.throws(() => validateInput(preparation(domain, { batches: [forged] }), domain.definition), { code: 'invalid-domain-payload' });
  h.before.roles.batch = []; h.assertRefused(record(batch, 3), 'missing-business-key');
});
