import assert from 'node:assert/strict';
import { validateDefinition, validateInput, catalogFor } from '../../tools/source-business/model.mjs';
import { decisionFor, semanticIdentity } from '../../tools/source-business/transaction.mjs';
import { normalizeRecord, encodeRecord, decodeRecord } from '../../tools/source-business/native.mjs';
import { compileSubsystemCatalog } from '../../tools/subsystem-configuration.mjs';
import { canonical, digest } from '../../tools/source-business/pure.mjs';

export function command(domain, action, key, payload, occurrence = action) { return { schema_version: '0.1', kind: 'source-business-command', system_id: domain.definition.id, contract_version: '0.1', action_id: action, source_key: key, occurrence_key: occurrence, business_date: '2026-11-15', payload: structuredClone(payload) }; }
export function preparation(domain, payload, fixture = 'SYNTHETIC-initial') { return { schema_version: '0.1', kind: 'source-business-preparation', system_id: domain.definition.id, contract_version: '0.1', fixture_id: fixture, business_date: '2026-11-15', payload: structuredClone(payload) }; }
export function harness(domain) {
  validateDefinition(domain.definition); const compiled = compileSubsystemCatalog(catalogFor(domain.definition)); assert.equal(compiled[0].apps.length, domain.definition.apps.length + 1);
  let next = 1, rowId = 1001;
  const before = { roles: Object.fromEntries(domain.definition.apps.map((app) => [app.id, []])) };
  const h = { before, record: (role, key) => before.roles[role].find((entry) => entry.record.record_key === key)?.record, input: (input) => decisionFor(domain, validateInput(input, domain.definition), before) };
  function native(app, logical, entity) {
    const encoded = encodeRecord(app, logical, entity);
    function fields(spec, source) { return Object.fromEntries(spec.map((field) => [field.code, { type: field.type, value: field.type === 'SUBTABLE' ? source[field.code].value.map((row) => ({ id: row.id ?? String(rowId++), value: fields(field.fields, row.value) })) : source[field.code].value }])); }
    return decodeRecord(app, { ...fields(app.fields, encoded), $id: { type: '__ID__', value: entity?.id ?? String(next++) }, $revision: { type: '__REVISION__', value: entity ? String(BigInt(entity.revision) + 1n) : '1' } });
  }
  h.apply = (input) => {
    const immutable = structuredClone(before), decision = h.input(input); assert.deepEqual(before, immutable, 'planning must not mutate observed facts');
    if (decision.kind !== 'planned') return decision;
    for (const change of decision.changes) {
      const app = domain.definition.apps.find((entry) => entry.id === change.role), role = before.roles[change.role];
      if (change.kind === 'create') role.push(native(app, change.record, null));
      else { const index = role.findIndex((entry) => entry.id === change.id), old = role[index]; assert.equal(old.revision, change.revision); const record = normalizeRecord(app, { ...old.record, ...change.record }); role[index] = native(app, record, old); }
    }
    return decision;
  };
  h.prepare = (payload, fixture) => { const input = preparation(domain, payload, fixture); assert.equal(h.apply(input).kind, 'planned'); return input; };
  h.assertRefused = (input, code) => { const initial = canonical(before); const result = h.input(input); assert.equal(result.kind, 'refused'); assert.equal(result.code, code); assert.deepEqual(result.changes, []); assert.equal(canonical(before), initial); return result; };
  h.scope = { origin: 'https://synthetic.cybozu.com', system_id: domain.definition.id, space_id: '7', apps: domain.definition.apps.map((app, index) => ({ id: app.id, app_id: String(100 + index) })) };
  h.semantic = (input) => semanticIdentity(h.scope, input);
  h.stateDigest = () => digest(before.roles);
  return h;
}
export const stabilityBatch = (key = 'SYNTHETIC-B1', version = 1, previous) => ({ record_key: key, batch_key: 'SYNTHETIC-B', plan_version: version, ...(previous ? { previous_batch_key: previous } : {}), product_name: 'SYNTHETIC stability product', final_base_date: '2024-01-31', pilot_base_date: '2024-02-29' });
export const metricReadings = (ph = '0.000') => ['viscosity', 'ph', 'hardness', 'l_value', 'turbidity', 'appearance', 'odor', 'remark'].map((metric) => metric === 'ph' ? { metric, presence: 'present', numeric_value: ph } : { metric, presence: 'missing' });
export const repairCase = (key = 'SYNTHETIC-C1', purchase = '2025-01-15', accepted = '2026-01-15') => ({ record_key: key, product_name: 'SYNTHETIC equipment', serial_number: `SN-${key}`, purchase_date: purchase, warranty_years: 1, accepted_date: accepted });
export const partLines = () => [{ line_key: 'L1', part_code: 'SYNTHETIC-P1', part_name: 'SYNTHETIC part one', quantity: '1.000' }, { line_key: 'L2', part_code: 'SYNTHETIC-P2', part_model: 'SYNTHETIC-model', part_name: 'SYNTHETIC part two', quantity: '2.000' }];
export const machineInitial = () => ({ models: [{ record_key: 'SYNTHETIC-M', model_name: 'SYNTHETIC machine', ruleset_key: 'SYNTHETIC-R1', active: 'yes' }, { record_key: 'SYNTHETIC-M2', model_name: 'SYNTHETIC machine two', ruleset_key: 'SYNTHETIC-R1', active: 'yes' }], components: [{ record_key: 'SYNTHETIC-A', component_name: 'SYNTHETIC component A', ruleset_key: 'SYNTHETIC-R1', minimum_quantity: '2.000', active: 'yes', allowed_models: [{ line_key: 'AM', model_key: 'SYNTHETIC-M' }] }, { record_key: 'SYNTHETIC-B', component_name: 'SYNTHETIC component B', ruleset_key: 'SYNTHETIC-R1', minimum_quantity: '1.000', active: 'yes', allowed_models: [] }, { record_key: 'SYNTHETIC-Z', component_name: 'SYNTHETIC zero component', ruleset_key: 'SYNTHETIC-R1', minimum_quantity: '0.000', active: 'yes', allowed_models: [] }], prohibitions: [{ ruleset_key: 'SYNTHETIC-R1', source_component_key: 'SYNTHETIC-B', prohibited_component_key: 'SYNTHETIC-A', reason: 'SYNTHETIC incompatible pair' }], configurations: [configuration()] });
export const configuration = (key = 'SYNTHETIC-CONFIG1', family = 'SYNTHETIC-CONFIG', version = 1, previous) => ({ record_key: key, configuration_key: family, version_number: version, ...(previous ? { previous_configuration_key: previous } : {}), model_key: 'SYNTHETIC-M', ruleset_key: 'SYNTHETIC-R1', machine_count: '3', tax_mode: 'excluded', selections: [{ line_key: 'SELECT-A', component_key: 'SYNTHETIC-A', selection_kind: 'standard' }] });
export function machineOperands(domain, h, key) {
  const c = h.record('configuration', key);
  return { configuration_record_key: key, configuration_key: c.configuration_key, version_number: Number(c.version_number), model_key: c.model_key, ruleset_key: c.ruleset_key, rules_digest: domain.rulesDigest(h.before.roles, c.ruleset_key), machine_count: c.machine_count, tax_mode: c.tax_mode, ...(c.tax_rate ? { tax_rate: c.tax_rate } : {}), selections: c.selections.filter((row) => row.row_kind === 'selection').map(({ line_key, component_key, selection_kind }) => ({ line_key, component_key, selection_kind })) };
}
