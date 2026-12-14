import test from 'node:test';
import assert from 'node:assert/strict';
import * as domain from '../tools/source-business/domains/repair-warranty-parts.mjs';
import { validateInput } from '../tools/source-business/model.mjs';
import { command, harness, preparation, repairCase, partLines } from './fixtures/source-domains-b.mjs';

const register = (repair) => command(domain, 'repair.register', repair.record_key, { case_key: repair.record_key, purchase_date: repair.purchase_date, warranty_years: repair.warranty_years, accepted_date: repair.accepted_date }, `register-${repair.record_key}`);
function parts(h, caseKey, number, action = 'parts.prepare') { const key = domain.roundKey(caseKey, number), current = h.record('parts_round', key); return command(domain, action, key, { case_key: caseKey, round_key: key, round_number: number, demand_version: 1, demand_digest: current.demand_digest, ...(action === 'parts.confirm' ? { prepared_lines: current.part_lines.map((row) => ({ line_key: row.line_key, part_code: row.prepared_part_code, part_model: row.prepared_part_model, part_name: row.prepared_part_name, quantity: row.prepared_quantity })) } : {}) }, `${action}-${number}`); }

test('warranty expiry day included and actual two-round preparation and confirmations remain independent', () => {
  const h = harness(domain), repair = repairCase(); h.prepare({ cases: [repair], rounds: [{ case_key: repair.record_key, round_number: 1, demand_lines: partLines() }] }); const registration = register(repair); const identity = h.semantic(registration); h.apply(registration);
  assert.equal(h.record('repair_case', repair.record_key).warranty_end_date, '2026-01-15'); assert.equal(h.record('repair_case', repair.record_key).warranty_result, 'in_warranty');
  const nativeIds = structuredClone(h.before.roles.parts_round[0].table_ids.part_lines);
  const prepare = parts(h, repair.record_key, 1); h.apply(prepare); assert.deepEqual(h.before.roles.parts_round[0].table_ids.part_lines, nativeIds); h.assertRefused(prepare, 'already-prepared');
  const confirmation = parts(h, repair.record_key, 1, 'parts.confirm'); confirmation.payload.prepared_lines.reverse(); confirmation.payload.prepared_lines.find((row) => row.line_key === 'L1').quantity = '1.0'; h.apply(confirmation);
  const first = structuredClone(h.record('parts_round', domain.roundKey(repair.record_key, 1)));
  h.prepare({ cases: [], rounds: [{ case_key: repair.record_key, round_number: 2, demand_lines: [{ ...partLines()[1], line_key: 'SECOND' }] }] }, 'SYNTHETIC-round2'); h.apply(parts(h, repair.record_key, 2)); h.apply(parts(h, repair.record_key, 2, 'parts.confirm'));
  assert.deepEqual(h.record('parts_round', first.record_key), first); assert.equal(first.state, 'confirmed'); assert.equal(h.record('parts_round', domain.roundKey(repair.record_key, 2)).part_lines.length, 1); assert.deepEqual(h.semantic(registration), identity); h.assertRefused(registration, 'already-registered');
});
test('warranty leap clamp and next-day exclusion use frozen intake, including zero years', () => {
  for (const repair of [repairCase('SYNTHETIC-C2', '2024-02-29', '2025-03-01'), { ...repairCase('SYNTHETIC-C0', '2025-01-15', '2025-01-15'), warranty_years: 0 }]) {
    const h = harness(domain); h.prepare({ cases: [repair], rounds: [] }); h.apply(register(repair)); const current = h.record('repair_case', repair.record_key);
    assert.equal(current.warranty_end_date, repair.warranty_years ? '2025-02-28' : '2025-01-15'); assert.equal(current.warranty_result, repair.warranty_years ? 'out_of_warranty' : 'in_warranty');
  }
});
test('parts quantity, stale version, missing case and closed initialization refuse without changes', () => {
  const h = harness(domain), repair = repairCase(); h.prepare({ cases: [repair], rounds: [{ case_key: repair.record_key, round_number: 1, demand_lines: partLines() }] }); h.apply(register(repair)); h.apply(parts(h, repair.record_key, 1));
  const wrong = parts(h, repair.record_key, 1, 'parts.confirm'); wrong.payload.prepared_lines[0].quantity = '2.000'; h.assertRefused(wrong, 'prepared-snapshot-mismatch');
  const stale = parts(h, repair.record_key, 1, 'parts.confirm'); stale.payload.demand_version = 2; assert.throws(() => validateInput(stale, domain.definition), { code: 'invalid-domain-payload' }); assert.equal(domain.plan(stale, h.before.roles).code, 'parts-association-mismatch');
  for (const q of ['0', '-1.000', 'NaN']) { const initial = { cases: [], rounds: [{ case_key: repair.record_key, round_number: 2, demand_lines: [{ ...partLines()[0], quantity: q }] }] }; assert.throws(() => h.apply(preparation(domain, initial, `bad-${q.replace(/[^A-Za-z0-9]/g, '')}`))); }
  const input = parts(h, repair.record_key, 1); h.before.roles.repair_case = []; h.assertRefused(input, 'missing-business-key');
  const forged = { ...repair, warranty_result: 'in_warranty' }; assert.throws(() => validateInput(preparation(domain, { cases: [forged], rounds: [] }), domain.definition), { code: 'invalid-domain-payload' });
});
