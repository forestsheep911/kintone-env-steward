import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { validateDefinition, validateInput, catalogFor } from '../../tools/source-business/model.mjs';
import { compileSubsystemCatalog } from '../../tools/subsystem-configuration.mjs';
import { decisionFor, semanticIdentity } from '../../tools/source-business/transaction.mjs';
import { encodeRecord, decodeRecord } from '../../tools/source-business/native.mjs';
import { digest, canonical } from '../../tools/source-business/pure.mjs';
import * as allocation from '../../tools/source-business/domains/project-month-allocation.mjs';
import * as billing from '../../tools/source-business/domains/contract-installment-billing.mjs';
import * as quantity from '../../tools/source-business/domains/licensed-quantity-decision.mjs';

export const domains = { project_month_allocation: allocation, contract_installment_billing: billing, licensed_quantity_decision: quantity };
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../outputs/kintone-env-steward/business-research/2026-11-15-source-derived-12/implementation-c');
export const command = (domain, action, source, occurrence, payload) => ({ schema_version: '0.1', kind: 'source-business-command', system_id: domain.definition.id, contract_version: '0.1', action_id: action, source_key: source, occurrence_key: occurrence, business_date: '2026-11-15', payload: structuredClone(payload) });
export const preparation = (domain, fixture, payload) => ({ schema_version: '0.1', kind: 'source-business-preparation', system_id: domain.definition.id, contract_version: '0.1', fixture_id: fixture, business_date: '2026-11-15', payload: structuredClone(payload) });
export function harness(domain) {
  validateDefinition(domain.definition); compileSubsystemCatalog(catalogFor(domain.definition));
  const roles = Object.fromEntries(domain.definition.apps.map((app) => [app.id, []])), history = new Map();
  const scope = { origin: 'https://synthetic.invalid', system_id: domain.definition.id, space_id: '1', apps: [...domain.definition.apps.map((app, index) => ({ id: app.id, app_id: String(index + 1) })), { id: 'operation_audit', app_id: '99' }] };
  let recordId = 1n, rowId = 1n, generation = 0;
  const lookup = (role, key) => roles[role].find((entity) => entity.record.record_key === key)?.record;
  function nativeEntity(app, record, prior) {
    const encoded = encodeRecord(app, record, prior ?? null), native = {};
    for (const field of app.fields) {
      const entry = encoded[field.code];
      native[field.code] = { type: field.type, value: field.type === 'SUBTABLE' ? entry.value.map((row) => ({ id: row.id ?? String(rowId++), value: Object.fromEntries(field.fields.map((child) => [child.code, { type: child.type, value: row.value[child.code].value }])) })) : entry.value };
    }
    native.$id = { type: '__ID__', value: prior?.id ?? String(recordId++) };
    native.$revision = { type: '__REVISION__', value: prior ? String(BigInt(prior.revision) + 1n) : '1' };
    return decodeRecord(app, native);
  }
  function run(input) {
    const beforeDigest = digest(roles), priorGeneration = generation;
    try {
      validateInput(input, domain.definition);
      const identity = semanticIdentity(scope, input), previous = history.get(identity.operation_key);
      if (previous) return previous.semantic_sha === identity.semantic_sha ? { kind: 'already-applied', reason: 'same-semantic-request', current_state_status: previous.state_sha === beforeDigest ? 'unchanged' : 'changed', changes: [] } : { kind: 'refused', reason: 'semantic-conflict', changes: [] };
      const decision = decisionFor(domain, input, { roles });
      if (decision.kind === 'refused') return { ...decision, reason: decision.code };
      const next = structuredClone(roles);
      for (const change of decision.changes) {
        const app = domain.definition.apps.find((value) => value.id === change.role), prior = next[change.role].find((entity) => entity.record.record_key === change.key);
        const record = change.kind === 'create' ? change.record : { ...prior.record, ...change.record };
        const entity = nativeEntity(app, record, prior);
        if (prior) next[change.role][next[change.role].findIndex((value) => value.id === prior.id)] = entity;
        else next[change.role].push(entity);
      }
      for (const role of Object.keys(roles)) roles[role] = next[role];
      generation++;
      history.set(identity.operation_key, { semantic_sha: identity.semantic_sha, state_sha: digest(roles) });
      return { ...decision, reason: 'accepted' };
    } catch (error) {
      assert.equal(digest(roles), beforeDigest); assert.equal(generation, priorGeneration);
      if (error.code) return { kind: 'refused', reason: error.code, changes: [] };
      throw error;
    }
  }
  return { domain, roles, lookup, run, get generation() { return generation; }, get receiptCount() { return history.size; } };
}
function valueAt(value, path) {
  if (!path.length) return value;
  const [head, ...tail] = path;
  return head === '*' ? value.map((item) => valueAt(item, tail)) : valueAt(value[head], tail);
}
export function assertions(state, entries) {
  for (const entry of entries) {
    if (Object.hasOwn(entry, 'count')) assert.equal(state.roles[entry.role].length, entry.count);
    else { const record = state.lookup(entry.role, entry.key); assert.ok(record, `${entry.role}/${entry.key} exists`); assert.deepEqual(valueAt(record, entry.field.split('.')), entry.equals, `${entry.role}/${entry.key}.${entry.field}`); }
  }
}
const check = (role, key, field, equals) => ({ role, key, field, equals });
const count = (role, value) => ({ role, count: value });
function sequence(domain) {
  const state = harness(domain), steps = [];
  function add(id, input, kind = 'planned', reason = 'accepted', expected = [], category = 'normal') {
    const prior = canonical(state.roles), generation = state.generation, receipts = state.receiptCount;
    const result = state.run(input); assert.equal(result.kind, kind, `${id} kind ${result.reason}`); assert.equal(result.reason, reason, `${id} reason`);
    if (kind !== 'planned') { assert.equal(canonical(state.roles), prior, `${id} no business write`); assert.equal(state.generation, generation); assert.equal(state.receiptCount, receipts); }
    assertions(state, expected);
    steps.push({ id, input: structuredClone(input), expected: { kind, reason, assertions: structuredClone(expected), no_writes: kind !== 'planned', ...(result.current_state_status ? { current_state_status: result.current_state_status } : {}) }, category });
    return structuredClone(input);
  }
  return { state, steps, add };
}
const allocationRow = (line, employee, rate) => ({ line_key: line, employee_key: employee, employee_label: `SYNTHETIC ${employee}`, allocation_rate: rate });
const declaration = (key, project, items) => ({ record_key: key, project_key: project, project_label: `SYNTHETIC ${project}`, month: '2026-11', items });
const contributionKey = (key, line) => digest(['project_month_allocation.contribution/0.1', key, line]);
const employeeMonthKey = (key) => digest(['project_month_allocation.employee_month/0.1', key, '2026-11']);
export function allocationCases() {
  const { state, steps, add } = sequence(allocation), E = 'SYNTHETIC-E', eMonth = employeeMonthKey(E);
  const collect = (key, occurrence = `collect-${key}`) => { const record = state.lookup('declaration', key); return command(allocation, 'allocation.collect', key, occurrence, { input_version: record.input_version, input_digest: record.input_digest, collected_date: '2026-11-15' }); };
  const replace = (key, items, occurrence) => { const record = state.lookup('declaration', key); return command(allocation, 'allocation.replace', key, occurrence, { expected_input_version: record.input_version, expected_input_digest: record.input_digest, replacement_rows: items, collected_date: '2026-11-15' }); };
  add('01-prepare', preparation(allocation, 'SYNTHETIC-allocation-initial', { declarations: [declaration('SYNTHETIC-DP', 'SYNTHETIC-P', [allocationRow('p1', E, '60.000')]), declaration('SYNTHETIC-DQ', 'SYNTHETIC-Q', [allocationRow('q1', E, '40.000')])] }), 'planned', 'accepted', [count('contribution', 0), count('employee_month', 0)]);
  const first = add('02-collect-p', collect('SYNTHETIC-DP'), 'planned', 'accepted', [check('employee_month', eMonth, 'total_rate', '60.000')]);
  add('03-collect-q', collect('SYNTHETIC-DQ'), 'planned', 'accepted', [check('employee_month', eMonth, 'total_rate', '100.000'), count('contribution', 2)]);
  const correction = add('04-replace-fifty', replace('SYNTHETIC-DP', [allocationRow('p1', E, '50.000')], 'replace-p-fifty'), 'planned', 'accepted', [check('employee_month', eMonth, 'total_rate', '90.000'), check('employee_month', eMonth, 'unallocated_rate', '10.000'), check('contribution', contributionKey('SYNTHETIC-DP', 'p1'), 'source_version', '2'), check('contribution', contributionKey('SYNTHETIC-DQ', 'q1'), 'allocation_rate', '40.000'), count('contribution', 2)], 'evolution');
  add('05-repeat-collect', first, 'already-applied', 'same-semantic-request', [check('employee_month', eMonth, 'total_rate', '90.000')], 'repeat');
  add('06-repeat-replace', correction, 'already-applied', 'same-semantic-request', [check('declaration', 'SYNTHETIC-DP', 'input_version', '2')], 'repeat');
  const conflict = structuredClone(correction); conflict.payload.replacement_rows[0].allocation_rate = '51.000';
  add('07-conflict', conflict, 'refused', 'semantic-conflict', [], 'conflict');
  add('08-prepare-boundaries', preparation(allocation, 'SYNTHETIC-allocation-boundaries', { declarations: [declaration('SYNTHETIC-DNEG', 'SYNTHETIC-NEG', [allocationRow('n', 'SYNTHETIC-N', '-0.001')]), declaration('SYNTHETIC-DHIGH', 'SYNTHETIC-HIGH', [allocationRow('h', 'SYNTHETIC-H', '100.001')]), declaration('SYNTHETIC-DZERO', 'SYNTHETIC-ZERO', [allocationRow('z', 'SYNTHETIC-Z', '0.000')]), declaration('SYNTHETIC-D100', 'SYNTHETIC-100', [allocationRow('b', E, '100.000')]), declaration('SYNTHETIC-STRUCT', 'SYNTHETIC-S', [allocationRow('a', 'SYNTHETIC-A', '60.000'), allocationRow('b', 'SYNTHETIC-B', '40.000')])] }));
  add('09-negative-refused', collect('SYNTHETIC-DNEG'), 'refused', 'allocation-rate-out-of-range', [check('declaration', 'SYNTHETIC-DNEG', 'state', 'draft')], 'boundary');
  add('10-high-refused', collect('SYNTHETIC-DHIGH'), 'refused', 'allocation-rate-out-of-range', [], 'boundary');
  add('11-zero-accepted', collect('SYNTHETIC-DZERO'), 'planned', 'accepted', [check('employee_month', employeeMonthKey('SYNTHETIC-Z'), 'contribution_count', '1')], 'boundary');
  add('12-hundred-accepted', collect('SYNTHETIC-D100'), 'planned', 'accepted', [check('employee_month', eMonth, 'total_rate', '190.000'), check('employee_month', eMonth, 'unallocated_rate', '-90.000')], 'boundary');
  add('13-collect-structure', collect('SYNTHETIC-STRUCT'));
  const replacement = [allocationRow('a', 'SYNTHETIC-G', '70.000'), allocationRow('c', 'SYNTHETIC-A', '50.000')];
  add('14-reassign-remove-add', replace('SYNTHETIC-STRUCT', replacement, 'structural-replace'), 'planned', 'accepted', [check('contribution', contributionKey('SYNTHETIC-STRUCT', 'a'), 'employee_key', 'SYNTHETIC-G'), check('contribution', contributionKey('SYNTHETIC-STRUCT', 'b'), 'state', 'inactive'), check('contribution', contributionKey('SYNTHETIC-STRUCT', 'b'), 'allocation_rate', '0.000'), check('employee_month', employeeMonthKey('SYNTHETIC-B'), 'total_rate', '0.000'), check('employee_month', employeeMonthKey('SYNTHETIC-A'), 'total_rate', '50.000')], 'evolution');
  add('15-reorder-no-change', replace('SYNTHETIC-STRUCT', [...replacement].reverse(), 'reorder-only'), 'refused', 'allocation-no-change', [check('declaration', 'SYNTHETIC-STRUCT', 'input_version', '2')], 'boundary');
  add('16-reactivate', replace('SYNTHETIC-STRUCT', [allocationRow('b', 'SYNTHETIC-B', '40.000')], 'reactivate-b'), 'planned', 'accepted', [check('contribution', contributionKey('SYNTHETIC-STRUCT', 'b'), 'state', 'active'), check('employee_month', employeeMonthKey('SYNTHETIC-G'), 'total_rate', '0.000')], 'evolution');
  const bad = collect('SYNTHETIC-DNEG', 'wrong-input-association'); bad.payload.input_digest = '0'.repeat(64);
  add('17-association-failure', bad, 'refused', 'allocation-input-drift', [check('declaration', 'SYNTHETIC-DNEG', 'state', 'draft')], 'association-failure');
  return { steps, state };
}
const contract = (key, confirmed = true) => ({ record_key: key, case_key: `${key}-case`, contract_title: `SYNTHETIC ${key}`, case_confirmation: confirmed ? 'confirmed' : 'unconfirmed', confirmation_evidence: 'development-fixture SYNTHETIC prerequisite, no real approval', currency: 'CNY', contract_amount: '100.00' });
const billingPlan = (key, contractKey, changes = {}) => ({ record_key: key, contract_key: contractKey, version_number: '1', service_kind: 'recurring', start_date: '2026-01-01', end_date: '2026-12-31', period_months: '12', installment_count: '3', same_month: 'yes', currency: 'CNY', sales_gross: '100.00', sales_net: '90.00', cost_gross: '60.00', cost_net: '54.00', ...changes });
export function billingCases() {
  const { state, steps, add } = sequence(billing);
  const generate = (key, occurrence = `generate-${key}`) => { const record = state.lookup('plan', key), c = state.lookup('contract', record.contract_key); return command(billing, 'billing.generate', key, occurrence, { contract_key: c.record_key, case_key: c.case_key, plan_key: key, ...Object.fromEntries(['version_number', 'previous_plan_key', 'service_kind', 'start_date', 'end_date', 'period_months', 'installment_count', 'same_month', 'currency', 'sales_gross', 'sales_net', 'cost_gross', 'cost_net', 'inputs_digest'].map((field) => [field, record[field]])) }); };
  const request = (key, occurrence = `request-${key}`) => { const record = state.lookup('plan', key), c = state.lookup('contract', record.contract_key); return command(billing, 'billing.request', key, occurrence, { contract_key: c.record_key, case_key: c.case_key, plan_key: key, version_number: record.version_number, inputs_digest: record.inputs_digest, schedule_digest: record.schedule_digest }); };
  const register = (key, occurrence = `register-${key.slice(0, 48)}`) => { const record = state.lookup('billing_request', key), plan = state.lookup('plan', record.plan_key), c = state.lookup('contract', record.contract_key); return command(billing, 'billing.register', key, occurrence, { contract_key: c.record_key, case_key: c.case_key, plan_key: plan.record_key, plan_version: plan.version_number, request_key: key, installment_line_key: record.installment_line_key, amount_digest: record.amount_digest, sales_gross: record.sales_gross, registered_date: '2026-01-01', registration_reference: `SYNTHETIC-internal-${record.installment_number}` }); };
  add('01-prepare', preparation(billing, 'SYNTHETIC-billing-initial', { contracts: [contract('SYNTHETIC-C1'), contract('SYNTHETIC-CU', false), contract('SYNTHETIC-CE')], plans: [billingPlan('SYNTHETIC-V1', 'SYNTHETIC-C1'), billingPlan('SYNTHETIC-VU', 'SYNTHETIC-CU'), billingPlan('SYNTHETIC-E1', 'SYNTHETIC-CE')] }), 'planned', 'accepted', [count('billing_request', 0)]);
  const gen = add('02-generate-thirds', generate('SYNTHETIC-V1'), 'planned', 'accepted', [check('plan', 'SYNTHETIC-V1', 'installments.*.scheduled_date', ['2026-01-01', '2026-05-01', '2026-09-01']), check('plan', 'SYNTHETIC-V1', 'installments.*.item_sales_gross', ['33.33', '33.33', '33.34']), check('plan', 'SYNTHETIC-V1', 'installments.*.item_sales_net', ['30.00', '30.00', '30.00'])]);
  const req = add('03-request', request('SYNTHETIC-V1'), 'planned', 'accepted', [count('billing_request', 3)]);
  const requestKey = state.roles.billing_request[0].record.record_key;
  const reg = add('04-register-first', register(requestKey), 'planned', 'accepted', [check('contract', 'SYNTHETIC-C1', 'registered_amount', '33.33'), check('contract', 'SYNTHETIC-C1', 'billing_state', 'partial')]);
  add('05-repeat-generation', gen, 'already-applied', 'same-semantic-request', [], 'repeat');
  add('06-repeat-request', req, 'already-applied', 'same-semantic-request', [count('billing_request', 3)], 'repeat');
  add('07-repeat-register', reg, 'already-applied', 'same-semantic-request', [check('contract', 'SYNTHETIC-C1', 'registered_amount', '33.33')], 'repeat');
  const conflict = structuredClone(reg); conflict.payload.registration_reference = 'SYNTHETIC-conflicting-reference'; add('08-conflict', conflict, 'refused', 'semantic-conflict', [], 'conflict');
  add('09-unconfirmed', generate('SYNTHETIC-VU'), 'refused', 'billing-case-unconfirmed', [check('plan', 'SYNTHETIC-VU', 'state', 'draft')], 'boundary');
  add('10-generate-evolution-v1', generate('SYNTHETIC-E1'));
  add('11-prepare-evolution-v2', preparation(billing, 'SYNTHETIC-billing-evolution', { contracts: [], plans: [billingPlan('SYNTHETIC-E2', 'SYNTHETIC-CE', { version_number: '2', previous_plan_key: 'SYNTHETIC-E1', sales_net: '99.99' })] }));
  add('12-generate-evolution-v2', generate('SYNTHETIC-E2'), 'planned', 'accepted', [check('plan', 'SYNTHETIC-E1', 'state', 'superseded'), check('contract', 'SYNTHETIC-CE', 'current_plan_key', 'SYNTHETIC-E2')], 'evolution');
  add('13-old-plan-refused', request('SYNTHETIC-E1'), 'refused', 'billing-plan-not-current', [], 'association-failure');
  add('14-request-evolved', request('SYNTHETIC-E2'), 'planned', 'accepted', [count('billing_request', 6)], 'evolution');
  add('15-prepare-post-request-draft', preparation(billing, 'SYNTHETIC-billing-post-request', { contracts: [], plans: [billingPlan('SYNTHETIC-E3', 'SYNTHETIC-CE', { version_number: '3', previous_plan_key: 'SYNTHETIC-E2' })] }));
  add('16-refuse-post-request-generation', generate('SYNTHETIC-E3'), 'refused', 'billing-requests-block-version', [check('plan', 'SYNTHETIC-E3', 'state', 'draft')], 'boundary');
  const cs = ['SYNTHETIC-CB1', 'SYNTHETIC-CB2', 'SYNTHETIC-CB3', 'SYNTHETIC-CB4', 'SYNTHETIC-CB5'];
  add('17-prepare-date-boundaries', preparation(billing, 'SYNTHETIC-billing-date-boundaries', { contracts: cs.map((key) => contract(key)), plans: [billingPlan('SYNTHETIC-B1', cs[0], { start_date: '2026-01-15' }), billingPlan('SYNTHETIC-B2', cs[1], { start_date: '2026-01-15', same_month: 'no' }), billingPlan('SYNTHETIC-B3', cs[2], { service_kind: 'one_off', end_date: '2026-01-01', same_month: 'not_applicable' }), billingPlan('SYNTHETIC-B4', cs[3], { service_kind: 'one_off', end_date: '2026-01-15', same_month: 'not_applicable' }), billingPlan('SYNTHETIC-B5', cs[4], { period_months: '10' })] }));
  for (const [index, expected] of ['2026-02-01', '2026-06-01', '2026-02-01', '2026-03-01'].entries()) add(`${18 + index}-generate-date-${index + 1}`, generate(`SYNTHETIC-B${index + 1}`), 'planned', 'accepted', [check('plan', `SYNTHETIC-B${index + 1}`, 'installments.0.scheduled_date', expected)], 'boundary');
  add('22-not-divisible', generate('SYNTHETIC-B5'), 'refused', 'billing-period-not-divisible', [check('contract', cs[4], 'current_plan_key', ''), check('plan', 'SYNTHETIC-B5', 'state', 'draft')], 'boundary');
  const mismatch = register(state.roles.billing_request[1].record.record_key, 'wrong-case'); mismatch.payload.case_key = 'SYNTHETIC-other-case';
  add('23-association-failure', mismatch, 'refused', 'billing-command-association', [check('contract', 'SYNTHETIC-C1', 'registered_amount', '33.33')], 'association-failure');
  for (const [index, entity] of state.roles.billing_request.filter((value) => value.record.contract_key === 'SYNTHETIC-C1' && value.record.state === 'pending').entries()) add(`${24 + index}-register-rest`, register(entity.record.record_key), 'planned', 'accepted', index === 1 ? [check('contract', 'SYNTHETIC-C1', 'registered_amount', '100.00'), check('contract', 'SYNTHETIC-C1', 'billing_state', 'complete')] : []);
  return { steps, state };
}
const productKey = (project, jan) => digest(['licensed_quantity_decision.product/0.1', project, jan]);
const quantityItem = (project, jan, values = ['100', '30', '50', '20']) => ({ line_key: `line-${jan}`, product_key: productKey(project, jan), jan, ...Object.fromEntries(['manufacturing_quantity', 'label_jp', 'label_cn', 'label_kr'].map((code, index) => [code, values[index]])) });
const quantityDraft = (key, project, items, changes = {}) => ({ record_key: key, project_key: project, chain_key: key, version_number: '1', items, ...changes });
export function quantityCases() {
  const { state, steps, add } = sequence(quantity), P = 'SYNTHETIC-P', A = productKey(P, '001-A');
  const action = (key, occurrence = `confirm-${key}`) => { const record = state.lookup('decision', key), previous = record.predecessor_key ? state.lookup('decision', record.predecessor_key) : null;
    return command(quantity, previous ? 'quantity.supersede' : 'quantity.confirm', key, occurrence, { project_key: record.project_key, decision_key: key, chain_key: record.chain_key, version_number: record.version_number, items_digest: record.items_digest, items: record.items, ...(previous ? { predecessor_key: previous.record_key, predecessor_items_digest: previous.items_digest } : {}) }); };
  add('01-prepare', preparation(quantity, 'SYNTHETIC-quantity-initial', { projects: [{ record_key: P, project_name: 'SYNTHETIC licensed goods', scope_note: 'No copyright approval' }], products: [{ project_key: P, jan: '001-A', product_name: 'SYNTHETIC A' }, { project_key: P, jan: '001-B', product_name: 'SYNTHETIC B' }, { project_key: P, jan: '001-C', product_name: 'SYNTHETIC C' }], decisions: [quantityDraft('SYNTHETIC-D1', P, [quantityItem(P, '001-A')]), quantityDraft('SYNTHETIC-D2', P, [quantityItem(P, '001-A', ['120', '40', '60', '20'])], { chain_key: 'SYNTHETIC-D1', version_number: '2', predecessor_key: 'SYNTHETIC-D1' }), quantityDraft('SYNTHETIC-Z', P, [quantityItem(P, '001-B', ['100', '0', '0', '0'])]), quantityDraft('SYNTHETIC-COMPETE', P, [quantityItem(P, '001-A', ['200', '1', '2', '3'])])] }), 'planned', 'accepted', [check('product', A, 'manufacturing_quantity', ''), check('decision', 'SYNTHETIC-D1', 'state', 'draft')]);
  const first = add('02-confirm-absolute', action('SYNTHETIC-D1'), 'planned', 'accepted', [check('product', A, 'manufacturing_quantity', '100'), check('product', A, 'label_jp', '30'), check('product', A, 'label_cn', '50'), check('product', A, 'label_kr', '20')]);
  add('03-repeat', first, 'already-applied', 'same-semantic-request', [], 'repeat');
  const second = add('04-supersede-absolute', action('SYNTHETIC-D2', 'supersede-d2'), 'planned', 'accepted', [check('product', A, 'manufacturing_quantity', '120'), check('product', A, 'label_jp', '40'), check('product', A, 'label_cn', '60'), check('product', A, 'label_kr', '20'), check('decision', 'SYNTHETIC-D1', 'state', 'superseded'), check('decision', 'SYNTHETIC-D1', 'items.0.manufacturing_quantity', '100'), check('decision', 'SYNTHETIC-D1', 'replaced_by_key', 'SYNTHETIC-D2')], 'evolution');
  add('05-historical-repeat-after-supersede', first, 'already-applied', 'same-semantic-request', [check('product', A, 'manufacturing_quantity', '120')], 'repeat');
  const conflict = structuredClone(second); conflict.payload.items[0].manufacturing_quantity = '130'; add('06-conflict', conflict, 'refused', 'semantic-conflict', [], 'conflict');
  add('07-zero-labels-independent', action('SYNTHETIC-Z'), 'planned', 'accepted', [check('product', productKey(P, '001-B'), 'manufacturing_quantity', '100'), check('product', productKey(P, '001-B'), 'label_jp', '0')], 'boundary');
  add('08-already-owned-product', action('SYNTHETIC-COMPETE'), 'refused', 'quantity-product-already-decided', [check('decision', 'SYNTHETIC-COMPETE', 'state', 'draft')], 'association-failure');
  add('09-prepare-set-boundary', preparation(quantity, 'SYNTHETIC-quantity-set-boundary', { projects: [], products: [], decisions: [quantityDraft('SYNTHETIC-D3', P, [quantityItem(P, '001-A'), quantityItem(P, '001-C')], { chain_key: 'SYNTHETIC-D1', version_number: '3', predecessor_key: 'SYNTHETIC-D2' }), quantityDraft('SYNTHETIC-MISSING', P, [quantityItem(P, 'MISSING-JAN')])] }));
  add('10-set-mismatch', action('SYNTHETIC-D3'), 'refused', 'quantity-chain-set-mismatch', [check('decision', 'SYNTHETIC-D2', 'state', 'confirmed'), check('product', A, 'manufacturing_quantity', '120')], 'boundary');
  add('11-missing-product', action('SYNTHETIC-MISSING'), 'refused', 'missing-business-key', [check('decision', 'SYNTHETIC-MISSING', 'state', 'draft')], 'association-failure');
  return { steps, state };
}
export const builders = { project_month_allocation: allocationCases, contract_installment_billing: billingCases, licensed_quantity_decision: quantityCases };
export function compactAllocationCases() {
  const { state, steps, add } = sequence(allocation), E = 'SYNTHETIC-E', eMonth = employeeMonthKey(E);
  const collect = (key, occurrence = `collect-${key}`) => { const record = state.lookup('declaration', key); return command(allocation, 'allocation.collect', key, occurrence, { input_version: record.input_version, input_digest: record.input_digest, collected_date: '2026-11-15' }); };
  const replace = (key, items, occurrence) => { const record = state.lookup('declaration', key); return command(allocation, 'allocation.replace', key, occurrence, { expected_input_version: record.input_version, expected_input_digest: record.input_digest, replacement_rows: items, collected_date: '2026-11-15' }); };
  add('01-prepare', preparation(allocation, 'SYNTHETIC-allocation-compact', { declarations: [declaration('SYNTHETIC-DP', 'SYNTHETIC-P', [allocationRow('p1', E, '60.000')]), declaration('SYNTHETIC-DQ', 'SYNTHETIC-Q', [allocationRow('q1', E, '40.000')]), declaration('SYNTHETIC-DNEG', 'SYNTHETIC-NEG', [allocationRow('n', 'SYNTHETIC-N', '-0.001')]), declaration('SYNTHETIC-STRUCT', 'SYNTHETIC-S', [allocationRow('a', 'SYNTHETIC-A', '60.000'), allocationRow('b', 'SYNTHETIC-B', '40.000')])] }), 'planned', 'accepted', [count('contribution', 0), count('employee_month', 0)]);
  const first = add('02-collect-p', collect('SYNTHETIC-DP'), 'planned', 'accepted', [check('employee_month', eMonth, 'total_rate', '60.000')]);
  add('03-collect-q', collect('SYNTHETIC-DQ'), 'planned', 'accepted', [check('employee_month', eMonth, 'total_rate', '100.000'), count('contribution', 2)]);
  const correction = add('04-replace-fifty', replace('SYNTHETIC-DP', [allocationRow('p1', E, '50.000')], 'replace-p-fifty'), 'planned', 'accepted', [check('employee_month', eMonth, 'total_rate', '90.000'), check('employee_month', eMonth, 'unallocated_rate', '10.000'), check('declaration', 'SYNTHETIC-DP', 'input_version', '2'), count('contribution', 2)], 'evolution');
  add('05-repeat-collect', first, 'already-applied', 'same-semantic-request', [check('employee_month', eMonth, 'total_rate', '90.000')], 'repeat');
  const conflict = structuredClone(correction); conflict.payload.replacement_rows[0].allocation_rate = '51.000'; add('06-conflict', conflict, 'refused', 'semantic-conflict', [], 'conflict');
  add('07-negative-boundary', collect('SYNTHETIC-DNEG'), 'refused', 'allocation-rate-out-of-range', [check('declaration', 'SYNTHETIC-DNEG', 'state', 'draft')], 'boundary');
  const association = collect('SYNTHETIC-DNEG', 'wrong-input-association'); association.payload.input_digest = '0'.repeat(64); add('08-association-failure', association, 'refused', 'allocation-input-drift', [check('employee_month', eMonth, 'total_rate', '90.000')], 'association-failure');
  add('09-collect-structure', collect('SYNTHETIC-STRUCT'));
  const replacement = [allocationRow('a', 'SYNTHETIC-G', '70.000'), allocationRow('c', 'SYNTHETIC-A', '50.000')];
  add('10-reassign-remove-add', replace('SYNTHETIC-STRUCT', replacement, 'structural-replace'), 'planned', 'accepted', [check('contribution', contributionKey('SYNTHETIC-STRUCT', 'a'), 'employee_key', 'SYNTHETIC-G'), check('contribution', contributionKey('SYNTHETIC-STRUCT', 'b'), 'state', 'inactive'), check('contribution', contributionKey('SYNTHETIC-STRUCT', 'b'), 'allocation_rate', '0.000'), check('employee_month', employeeMonthKey('SYNTHETIC-B'), 'total_rate', '0.000')], 'evolution');
  add('11-reorder-no-change', replace('SYNTHETIC-STRUCT', [...replacement].reverse(), 'reorder-only'), 'refused', 'allocation-no-change', [check('declaration', 'SYNTHETIC-STRUCT', 'input_version', '2')], 'boundary');
  add('12-reactivate', replace('SYNTHETIC-STRUCT', [allocationRow('b', 'SYNTHETIC-B', '40.000')], 'reactivate-b'), 'planned', 'accepted', [check('contribution', contributionKey('SYNTHETIC-STRUCT', 'b'), 'state', 'active'), check('employee_month', employeeMonthKey('SYNTHETIC-G'), 'total_rate', '0.000'), check('employee_month', eMonth, 'total_rate', '90.000')], 'evolution');
  return { steps, state };
}
export function compactBillingCases() {
  const { state, steps, add } = sequence(billing);
  const generate = (key) => { const record = state.lookup('plan', key), c = state.lookup('contract', record.contract_key); return command(billing, 'billing.generate', key, `generate-${key}`, { contract_key: c.record_key, case_key: c.case_key, plan_key: key, ...Object.fromEntries(['version_number', 'previous_plan_key', 'service_kind', 'start_date', 'end_date', 'period_months', 'installment_count', 'same_month', 'currency', 'sales_gross', 'sales_net', 'cost_gross', 'cost_net', 'inputs_digest'].map((field) => [field, record[field]])) }); };
  const request = (key) => { const record = state.lookup('plan', key), c = state.lookup('contract', record.contract_key); return command(billing, 'billing.request', key, `request-${key}`, { contract_key: c.record_key, case_key: c.case_key, plan_key: key, version_number: record.version_number, inputs_digest: record.inputs_digest, schedule_digest: record.schedule_digest }); };
  const register = (key, occurrence = `register-${key.slice(0, 48)}`) => { const record = state.lookup('billing_request', key), plan = state.lookup('plan', record.plan_key), c = state.lookup('contract', record.contract_key); return command(billing, 'billing.register', key, occurrence, { contract_key: c.record_key, case_key: c.case_key, plan_key: plan.record_key, plan_version: plan.version_number, request_key: key, installment_line_key: record.installment_line_key, amount_digest: record.amount_digest, sales_gross: record.sales_gross, registered_date: '2026-01-01', registration_reference: 'SYNTHETIC-internal-first' }); };
  add('01-prepare', preparation(billing, 'SYNTHETIC-billing-compact', { contracts: [contract('SYNTHETIC-C1'), contract('SYNTHETIC-C10'), contract('SYNTHETIC-CE')], plans: [billingPlan('SYNTHETIC-V1', 'SYNTHETIC-C1'), billingPlan('SYNTHETIC-V10', 'SYNTHETIC-C10', { period_months: '10' }), billingPlan('SYNTHETIC-E1', 'SYNTHETIC-CE'), billingPlan('SYNTHETIC-E2', 'SYNTHETIC-CE', { version_number: '2', previous_plan_key: 'SYNTHETIC-E1', sales_net: '99.99' })] }), 'planned', 'accepted', [count('billing_request', 0)]);
  add('02-generate-thirds', generate('SYNTHETIC-V1'), 'planned', 'accepted', [check('plan', 'SYNTHETIC-V1', 'installments.*.scheduled_date', ['2026-01-01', '2026-05-01', '2026-09-01']), check('plan', 'SYNTHETIC-V1', 'installments.*.item_sales_gross', ['33.33', '33.33', '33.34'])]);
  add('03-request', request('SYNTHETIC-V1'), 'planned', 'accepted', [count('billing_request', 3)]);
  const reg = add('04-register-first', register(state.roles.billing_request[0].record.record_key), 'planned', 'accepted', [check('contract', 'SYNTHETIC-C1', 'registered_amount', '33.33'), check('contract', 'SYNTHETIC-C1', 'billing_state', 'partial')]);
  add('05-repeat-register', reg, 'already-applied', 'same-semantic-request', [check('contract', 'SYNTHETIC-C1', 'registered_amount', '33.33')], 'repeat');
  const conflict = structuredClone(reg); conflict.payload.registration_reference = 'SYNTHETIC-other-reference'; add('06-conflict', conflict, 'refused', 'semantic-conflict', [], 'conflict');
  add('07-period-boundary', generate('SYNTHETIC-V10'), 'refused', 'billing-period-not-divisible', [check('plan', 'SYNTHETIC-V10', 'state', 'draft'), check('contract', 'SYNTHETIC-C10', 'current_plan_key', '')], 'boundary');
  const association = register(state.roles.billing_request[1].record.record_key, 'wrong-case'); association.payload.case_key = 'SYNTHETIC-other-case'; add('08-association-failure', association, 'refused', 'billing-command-association', [check('contract', 'SYNTHETIC-C1', 'registered_amount', '33.33')], 'association-failure');
  add('09-generate-evolution-v1', generate('SYNTHETIC-E1'));
  add('10-generate-evolution-v2', generate('SYNTHETIC-E2'), 'planned', 'accepted', [check('plan', 'SYNTHETIC-E1', 'state', 'superseded'), check('contract', 'SYNTHETIC-CE', 'current_plan_key', 'SYNTHETIC-E2')], 'evolution');
  add('11-old-plan-refused', request('SYNTHETIC-E1'), 'refused', 'billing-plan-not-current', [check('plan', 'SYNTHETIC-E1', 'state', 'superseded')], 'association-failure');
  add('12-request-evolved', request('SYNTHETIC-E2'), 'planned', 'accepted', [count('billing_request', 6), check('plan', 'SYNTHETIC-E2', 'state', 'requested'), check('contract', 'SYNTHETIC-CE', 'registered_amount', '0.00')], 'evolution');
  return { steps, state };
}
export const remoteBuilders = { project_month_allocation: compactAllocationCases, contract_installment_billing: compactBillingCases, licensed_quantity_decision: quantityCases };
export function generateArtifacts() {
  const selected = JSON.parse(readFileSync(resolve(root, '../portfolio-review/selection-proposal.json'))).selected_systems;
  const report = [];
  for (const [id, build] of Object.entries(builders)) {
    const directory = resolve(root, id), inputs = resolve(directory, 'inputs'); mkdirSync(inputs, { recursive: true });
    const { steps } = build(), model = domains[id].definition, source = selected.find((entry) => entry.id === id);
    const bindingIndexes = id === 'project_month_allocation' ? { A01: [0] } : id === 'contract_installment_billing' ? { B01: [0], B02: [2] } : { Q01: [0], Q02: [0, 1] };
    const write = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
    for (const step of steps) write(resolve(inputs, `${step.id}.json`), step.input);
    write(resolve(directory, 'rule-bindings.json'), { system_id: id, source_references: source.source_references, rule_bindings: model.rules.map((rule) => ({ rule_id: rule.id, reference_indexes: bindingIndexes[rule.id] ?? [] })), preserved_rules: model.rules.filter((rule) => rule.classification === 'source-observed').map((rule) => rule.statement), design_rules: model.rules.filter((rule) => rule.classification === 'new-design').map((rule) => rule.statement), excluded_claims: source.omitted_dependencies });
    const planFor = (program, remote) => ({ schema_version: '0.1', system_id: id, synthetic_only: true, business_date: '2026-11-15', generated_by: 'node tests/fixtures/source-domains-c.mjs', intended_remote_program: remote, scope: remote ? 'Compact independently state-valid intended live program. Start in an empty dataset. Parent uses fresh central preview and execution for every step. Do not also run the exhaustive program in the same dataset.' : 'Exhaustive offline semantics and native roundtrip program. Not live acceptance.', steps: program.map(({ input, ...step }) => ({ ...step, file: `inputs/${step.id}.json`, input_sha256: digest(Buffer.from(`${JSON.stringify(input, null, 2)}\n`)) })) });
    write(resolve(directory, 'scenario-plan.json'), planFor(steps, false));
    const remoteDirectory = resolve(directory, 'remote'), remoteInputs = resolve(remoteDirectory, 'inputs'); mkdirSync(remoteInputs, { recursive: true });
    const remote = remoteBuilders[id]().steps; for (const step of remote) write(resolve(remoteInputs, `${step.id}.json`), step.input);
    write(resolve(remoteDirectory, 'scenario-plan.json'), planFor(remote, true));
    report.push({ system_id: id, exhaustive_steps: steps.length, intended_remote_steps: remote.length, apps_including_audit: model.apps.length + 1 });
  }
  return report;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(JSON.stringify(generateArtifacts(), null, 2));
