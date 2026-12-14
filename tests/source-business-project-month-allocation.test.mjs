import test from 'node:test';
import assert from 'node:assert/strict';
import * as domain from '../tools/source-business/domains/project-month-allocation.mjs';
import { decisionFor, commitRequest } from '../tools/source-business/transaction.mjs';
import { digest } from '../tools/source-business/pure.mjs';
import { allocationCases, compactAllocationCases, harness, preparation, command } from './fixtures/source-domains-c.mjs';

test('allocation compact intended remote program independently executes all twelve ordered steps', () => {
  const { steps, state } = compactAllocationCases(); assert.equal(steps.length, 12);
  assert.equal(state.lookup('employee_month', digest(['project_month_allocation.employee_month/0.1', 'SYNTHETIC-E', '2026-11'])).total_rate, '90.000');
  assert.deepEqual(new Set(steps.map((step) => step.category)), new Set(['normal', 'evolution', 'repeat', 'conflict', 'boundary', 'association-failure']));
});

test('allocation executes source-derived collection, stable replacement, reactivation and exact 90 percent result', () => {
  const { steps, state } = allocationCases();
  assert.equal(steps.length, 17); assert.equal(state.lookup('declaration', 'SYNTHETIC-DP').input_version, '2');
  assert.equal(steps.find((step) => step.id === '05-repeat-collect').expected.current_state_status, 'changed');
  assert.equal(state.lookup('employee_month', digest(['project_month_allocation.employee_month/0.1', 'SYNTHETIC-E', '2026-11'])).total_rate, '190.000');
});

test('allocation bounded maximum replaces ten old rows with ten new employees in one 41 effect plan', () => {
  const state = harness(domain), row = (prefix, index) => ({ line_key: `${prefix}-${index}`, employee_key: `SYNTHETIC-${prefix}-${index}`, employee_label: `SYNTHETIC ${prefix} ${index}`, allocation_rate: '10.000' });
  assert.equal(state.run(preparation(domain, 'SYNTHETIC-max', { declarations: [{ record_key: 'SYNTHETIC-D', project_key: 'SYNTHETIC-P', project_label: 'SYNTHETIC project', month: '2026-11', items: Array.from({ length: 10 }, (_, index) => row('old', index)) }] })).kind, 'planned');
  let record = state.lookup('declaration', 'SYNTHETIC-D');
  assert.equal(state.run(command(domain, 'allocation.collect', record.record_key, 'collect', { input_version: record.input_version, input_digest: record.input_digest, collected_date: '2026-11-15' })).kind, 'planned');
  record = state.lookup('declaration', 'SYNTHETIC-D');
  const input = command(domain, 'allocation.replace', record.record_key, 'replace', { expected_input_version: record.input_version, expected_input_digest: record.input_digest, replacement_rows: Array.from({ length: 10 }, (_, index) => row('new', index)), collected_date: '2026-11-15' });
  const plan = decisionFor(domain, input, { roles: state.roles }); assert.equal(plan.changes.length, 41);
  const scope = { apps: [...domain.definition.apps.map((app, index) => ({ id: app.id, app_id: String(index + 1) })), { id: 'operation_audit', app_id: '4' }] };
  const requests = commitRequest(scope, domain.definition, { roles: state.roles, guard: null }, plan, { record_key: 'SYNTHETIC-audit', entry_kind: 'operation', generation: '1' });
  assert.ok(requests.requests.length <= 20); assert.ok(requests.requests.every((request) => (request.payload.records?.length ?? 1) <= 100));
  assert.equal(state.run(input).kind, 'planned'); assert.equal(state.roles.contribution.length, 20); assert.equal(state.roles.employee_month.length, 20);
  assert.equal(state.roles.contribution.filter((entity) => entity.record.state === 'inactive').length, 10);
  assert.equal(state.roles.employee_month.filter((entity) => entity.record.total_rate === '0.000').length, 10);
});

test('allocation fails closed for missing summaries, duplicate identities and malformed immutable inputs', () => {
  const { steps } = allocationCases(), state = harness(domain);
  for (const step of steps.slice(0, 3)) assert.equal(state.run(step.input).kind, 'planned');
  const commandInput = steps[3].input;
  const missing = structuredClone(state.roles); missing.employee_month = [];
  assert.equal(decisionFor(domain, commandInput, { roles: missing }).code, 'allocation-missing-summary');
  const duplicated = structuredClone(state.roles); duplicated.employee_month.push(structuredClone(duplicated.employee_month[0]));
  assert.equal(decisionFor(domain, commandInput, { roles: duplicated }).code, 'duplicate-business-identity');
  const duplicateRows = structuredClone(commandInput); duplicateRows.payload.replacement_rows.push(structuredClone(duplicateRows.payload.replacement_rows[0]));
  assert.equal(state.run(duplicateRows).reason, 'duplicate-line-key');
  const date = structuredClone(commandInput); date.payload.collected_date = '2026-02-30';
  assert.equal(state.run(date).reason, 'invalid-business-date');
  const exponent = structuredClone(commandInput); exponent.payload.replacement_rows[0].allocation_rate = '5e1'; assert.equal(state.run(exponent).reason, 'invalid-domain-payload');
});

test('allocation removal of all rows retains zero summaries and contribution records', () => {
  const { steps } = allocationCases(), state = harness(domain); state.run(steps[0].input); state.run(steps[1].input);
  const record = state.lookup('declaration', 'SYNTHETIC-DP'), beforeId = state.roles.contribution[0].id;
  const input = command(domain, 'allocation.replace', record.record_key, 'remove-all', { expected_input_version: record.input_version, expected_input_digest: record.input_digest, replacement_rows: [], collected_date: '2026-11-15' });
  assert.equal(state.run(input).kind, 'planned'); assert.equal(state.roles.contribution[0].id, beforeId); assert.equal(state.roles.contribution[0].record.state, 'inactive'); assert.equal(state.roles.employee_month[0].record.total_rate, '0.000');
  const bad = command(domain, 'allocation.collect', 'SYNTHETIC-DQ', 'check-after-remove', { input_version: '1', input_digest: state.lookup('declaration', 'SYNTHETIC-DQ').input_digest, collected_date: '2026-11-15' });
  assert.equal(state.run(bad).kind, 'planned');
});

test('allocation refuses reactivation when a retained inactive contribution loses its zero summary', () => {
  const { steps } = compactAllocationCases(), state = harness(domain); state.run(steps[0].input); state.run(steps[1].input);
  const original = structuredClone(state.lookup('declaration', 'SYNTHETIC-DP').items);
  const replace = (items, occurrence) => { const current = state.lookup('declaration', 'SYNTHETIC-DP'); return command(domain, 'allocation.replace', current.record_key, occurrence, { expected_input_version: current.input_version, expected_input_digest: current.input_digest, replacement_rows: items, collected_date: '2026-11-15' }); };
  assert.equal(state.run(replace([], 'remove-all')).kind, 'planned');
  const input = replace(original, 'reactivate'); assert.equal(decisionFor(domain, input, { roles: state.roles }).kind, 'planned');
  const roles = structuredClone(state.roles); roles.employee_month = [];
  const before = structuredClone(roles), result = decisionFor(domain, input, { roles });
  assert.equal(result.kind, 'refused'); assert.equal(result.code, 'allocation-missing-summary'); assert.deepEqual(result.changes, []); assert.deepEqual(roles, before);
});

test('allocation refuses independently emptied initial drafts even when their input digest matches', () => {
  const { steps } = compactAllocationCases(), state = harness(domain); state.run(steps[0].input);
  const roles = structuredClone(state.roles), record = roles.declaration[0].record;
  record.items = []; record.input_digest = digest({ record_key: record.record_key, project_key: record.project_key, project_label: record.project_label, month: record.month, items: [] });
  const input = command(domain, 'allocation.collect', record.record_key, 'empty-initial-draft', { input_version: record.input_version, input_digest: record.input_digest, collected_date: '2026-11-15' });
  const before = structuredClone(roles), result = decisionFor(domain, input, { roles });
  assert.equal(result.kind, 'refused'); assert.equal(result.code, 'allocation-draft-integrity'); assert.deepEqual(result.changes, []); assert.deepEqual(roles, before);
});
