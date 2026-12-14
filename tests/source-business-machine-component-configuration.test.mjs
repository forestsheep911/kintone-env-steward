import test from 'node:test';
import assert from 'node:assert/strict';
import * as domain from '../tools/source-business/domains/machine-component-configuration.mjs';
import { validateInput } from '../tools/source-business/model.mjs';
import { command, harness, preparation, machineInitial, machineOperands, configuration } from './fixtures/source-domains-b.mjs';

const check = (h, key = 'SYNTHETIC-CONFIG1') => command(domain, 'configuration.check', key, machineOperands(domain, h, key), `check-${key}`);
function freeze(h, key = 'SYNTHETIC-CONFIG1') { return command(domain, 'configuration.freeze', key, { ...machineOperands(domain, h, key), expected_check_digest: h.record('configuration', key).check_digest }, `freeze-${key}`); }

test('actual configuration check calculates exact quantity, freezes and evolves to a clean draft', () => {
  const h = harness(domain); h.prepare(machineInitial()); const input = check(h), identity = h.semantic(input), masters = structuredClone(h.before.roles.component), nativeIds = structuredClone(h.before.roles.configuration[0].table_ids.selections); h.apply(input); assert.deepEqual(h.before.roles.configuration[0].table_ids.selections, nativeIds); let c = h.record('configuration', input.source_key);
  assert.equal(c.state, 'checked_pass'); assert.equal(c.selections[0].calculated_quantity, '6.000'); assert.equal(c.issue_count, '0'); const frozenInput = freeze(h); h.apply(frozenInput); c = h.record('configuration', input.source_key); assert.equal(c.state, 'frozen');
  const old = structuredClone(c), next = configuration('SYNTHETIC-CONFIG2', c.configuration_key, 2, c.record_key); next.machine_count = '4'; h.prepare({ models: [], components: [], prohibitions: [], configurations: [next] }, 'SYNTHETIC-version2');
  const draft = h.record('configuration', next.record_key); assert.equal(draft.state, 'draft'); assert.equal(draft.check_digest, ''); assert.equal(draft.selections[0].calculated_quantity, ''); assert.deepEqual(h.record('configuration', c.record_key), old); assert.deepEqual(h.before.roles.component, masters);
  assert.deepEqual(h.semantic(input), identity); h.assertRefused(input, 'configuration-frozen'); const changed = structuredClone(input); changed.payload.machine_count = '9'; assert.equal(h.semantic(changed).operation_key, identity.operation_key); assert.notEqual(h.semantic(changed).semantic_sha, identity.semantic_sha);
});
test('configuration records incompatibility, directed standard prohibition and tax missing; freeze refuses', () => {
  const h = harness(domain), initial = machineInitial(); initial.configurations[0].model_key = 'SYNTHETIC-M2'; initial.configurations[0].tax_mode = 'included'; initial.configurations[0].selections.push({ line_key: 'SELECT-B', component_key: 'SYNTHETIC-B', selection_kind: 'option' }); h.prepare(initial); h.apply(check(h));
  const c = h.record('configuration', 'SYNTHETIC-CONFIG1'); assert.equal(c.state, 'checked_fail'); assert.deepEqual(c.selections.filter((row) => row.row_kind === 'issue').map((row) => row.error_code).sort(), ['incompatible_model', 'prohibited_combination', 'tax_rate_missing']); h.assertRefused(freeze(h), 'configuration-not-passed');
  const unrestricted = configuration('SYNTHETIC-OPEN', 'SYNTHETIC-OPEN'); unrestricted.model_key = 'SYNTHETIC-M2'; unrestricted.tax_mode = 'included'; unrestricted.tax_rate = '0.000'; unrestricted.selections = [{ line_key: 'B', component_key: 'SYNTHETIC-B', selection_kind: 'standard' }]; h.prepare({ models: [], components: [], prohibitions: [], configurations: [unrestricted] }, 'SYNTHETIC-unrestricted'); h.apply(check(h, unrestricted.record_key)); assert.equal(h.record('configuration', unrestricted.record_key).state, 'checked_pass');
  const option = configuration('SYNTHETIC-OPTION', 'SYNTHETIC-OPTION'); option.selections[0].selection_kind = 'option'; option.selections.push({ line_key: 'B', component_key: 'SYNTHETIC-B', selection_kind: 'standard' }); h.prepare({ models: [], components: [], prohibitions: [], configurations: [option] }, 'SYNTHETIC-option'); h.apply(check(h, option.record_key)); assert.equal(h.record('configuration', option.record_key).state, 'checked_pass');
});
test('zero quantity, stale masters, unknown components, overflow and closed schemas have concrete boundaries', () => {
  const h = harness(domain), initial = machineInitial(); initial.configurations[0].selections[0].component_key = 'SYNTHETIC-Z'; h.prepare(initial); h.apply(check(h)); assert.equal(h.record('configuration', 'SYNTHETIC-CONFIG1').selections.at(-1).error_code, 'zero_quantity'); h.assertRefused(freeze(h), 'configuration-not-passed');
  const h2 = harness(domain); h2.prepare(machineInitial()); h2.apply(check(h2)); const freezeInput = freeze(h2), identity = h2.semantic(freezeInput); h2.before.roles.component[0].record.minimum_quantity = '3.000'; h2.assertRefused(freezeInput, 'stale-rules-digest'); assert.deepEqual(h2.semantic(freezeInput), identity);
  const h3 = harness(domain); h3.prepare(machineInitial()); const input = check(h3); h3.before.roles.component = h3.before.roles.component.filter((row) => row.record.record_key !== 'SYNTHETIC-A'); h3.assertRefused(input, 'missing-business-key');
  const h4 = harness(domain), huge = machineInitial(); huge.components[0].minimum_quantity = '999999999.000'; h4.prepare(huge); h4.assertRefused(check(h4), 'quantity-overflow');
  const invalid = machineInitial(); invalid.configurations[0].state = 'checked_pass'; assert.throws(() => validateInput(preparation(domain, invalid), domain.definition), { code: 'invalid-domain-payload' });
  const badTax = machineInitial(); badTax.configurations[0].tax_rate = '100.001'; assert.throws(() => h4.apply(preparation(domain, badTax, 'SYNTHETIC-bad-rate')), { code: 'invalid-tax-rate' });
});
