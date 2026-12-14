import test from 'node:test';
import assert from 'node:assert/strict';
import * as domain from '../tools/source-business/domains/contract-installment-billing.mjs';
import { decisionFor } from '../tools/source-business/transaction.mjs';
import { billingCases, compactBillingCases, harness } from './fixtures/source-domains-c.mjs';

test('billing refuses an orphan superseded plan before acting on an unrelated valid contract', () => {
  const { steps } = compactBillingCases(), state = harness(domain);
  for (const index of [0, 1, 8, 9]) assert.equal(state.run(steps[index].input).kind, 'planned');
  const input = steps[2].input; assert.equal(decisionFor(domain, input, { roles: state.roles }).kind, 'planned');
  const roles = structuredClone(state.roles);
  roles.plan = roles.plan.filter((entity) => entity.record.record_key !== 'SYNTHETIC-E2');
  roles.contract.find((entity) => entity.record.record_key === 'SYNTHETIC-CE').record.current_plan_key = '';
  const before = structuredClone(roles), result = decisionFor(domain, input, { roles });
  assert.equal(result.kind, 'refused'); assert.equal(result.code, 'billing-superseded-integrity'); assert.deepEqual(result.changes, []); assert.deepEqual(roles, before);
});

test('billing compact intended remote program independently executes all twelve ordered steps', () => {
  const { steps, state } = compactBillingCases(); assert.equal(steps.length, 12);
  assert.equal(state.lookup('contract', 'SYNTHETIC-C1').registered_amount, '33.33'); assert.equal(state.lookup('plan', 'SYNTHETIC-E2').state, 'requested');
  assert.deepEqual(new Set(steps.map((step) => step.category)), new Set(['normal', 'repeat', 'conflict', 'boundary', 'association-failure', 'evolution']));
});

test('billing produces exact thirds, all four amount groups, dates, requests and cumulative registrations', () => {
  const { steps, state } = billingCases(); assert.equal(steps.length, 25);
  const plan = state.lookup('plan', 'SYNTHETIC-V1');
  assert.deepEqual(plan.installments.map((row) => row.item_sales_gross), ['33.33', '33.33', '33.34']);
  assert.deepEqual(plan.installments.map((row) => row.item_cost_gross), ['20.00', '20.00', '20.00']);
  assert.deepEqual(plan.installments.map((row) => row.item_cost_net), ['18.00', '18.00', '18.00']);
  assert.equal(state.lookup('contract', 'SYNTHETIC-C1').registered_amount, '100.00'); assert.equal(state.lookup('contract', 'SYNTHETIC-C1').billing_state, 'complete');
});

test('billing old plans and post-request drafts cannot change existing accepted results', () => {
  const { steps } = billingCases(), state = harness(domain);
  for (const step of steps.slice(0, 14)) state.run(step.input);
  const before = structuredClone(state.roles.contract), oldRequests = structuredClone(state.roles.billing_request);
  assert.equal(state.run(steps[14].input).kind, 'planned'); assert.deepEqual(state.roles.contract, before); assert.deepEqual(state.roles.billing_request, oldRequests);
  assert.equal(state.run(steps[15].input).reason, 'billing-requests-block-version'); assert.deepEqual(state.roles.contract, before); assert.deepEqual(state.roles.billing_request, oldRequests);
});

test('billing rejects input, schedule, request and cumulative corruption before any business effect', () => {
  const { steps } = billingCases(), state = harness(domain);
  state.run(steps[0].input); state.run(steps[1].input); state.run(steps[2].input);
  const cumulative = structuredClone(state.roles); cumulative.contract[0].record.registered_amount = '0.01';
  assert.equal(decisionFor(domain, steps[3].input, { roles: cumulative }).code, 'billing-cumulative-integrity');
  const schedule = structuredClone(state.roles); schedule.plan[0].record.installments[2].item_sales_gross = '33.33';
  assert.equal(decisionFor(domain, steps[3].input, { roles: schedule }).code, 'billing-schedule-integrity');
  const missing = structuredClone(state.roles); missing.billing_request.pop();
  assert.equal(decisionFor(domain, steps[3].input, { roles: missing }).code, 'billing-request-membership');
  const amount = structuredClone(state.roles); amount.billing_request[0].record.sales_gross = '99.00';
  assert.equal(decisionFor(domain, steps[3].input, { roles: amount }).code, 'billing-request-amount-integrity');
  const future = structuredClone(steps[3].input); future.payload.registered_date = '2026-11-16'; assert.equal(state.run(future).reason, 'billing-registration-date-or-reference');
});

test('billing validates positive integer periods, strict dates and fixed CNY cents at preparation boundary', () => {
  const { steps } = billingCases();
  for (const [field, value, expected] of [['installment_count', '0', 'billing-period-range'], ['period_months', '-1', 'invalid-domain-payload'], ['sales_gross', '100.0000', 'invalid-domain-payload'], ['start_date', '2026-02-30', 'invalid-business-date'], ['installment_count', '0.5', 'invalid-domain-payload']]) {
    const state = harness(domain), input = structuredClone(steps[0].input); input.payload.plans[0][field] = value;
    assert.equal(state.run(input).reason, expected); assert.equal(state.roles.contract.length, 0);
  }
});

test('billing cent-floor policy keeps a one-cent contract in final installment and table identity stays stable', () => {
  const { steps } = billingCases(), state = harness(domain), prep = structuredClone(steps[0].input);
  prep.payload.contracts = prep.payload.contracts.slice(0, 1); prep.payload.contracts[0].contract_amount = '0.01';
  prep.payload.plans = prep.payload.plans.slice(0, 1); prep.payload.plans[0].sales_gross = '0.01';
  assert.equal(state.run(prep).kind, 'planned');
  const gen = structuredClone(steps[1].input), record = state.lookup('plan', 'SYNTHETIC-V1'); gen.payload.sales_gross = record.sales_gross; gen.payload.inputs_digest = record.inputs_digest;
  assert.equal(state.run(gen).kind, 'planned'); assert.deepEqual(state.lookup('plan', 'SYNTHETIC-V1').installments.map((item) => item.item_sales_gross), ['0.00', '0.00', '0.01']);
  const ids = structuredClone(state.roles.plan[0].table_ids), req = structuredClone(steps[2].input), generated = state.lookup('plan', 'SYNTHETIC-V1'); req.payload.inputs_digest = generated.inputs_digest; req.payload.schedule_digest = generated.schedule_digest;
  assert.equal(state.run(req).kind, 'planned'); assert.deepEqual(state.roles.plan[0].table_ids, ids);
});
