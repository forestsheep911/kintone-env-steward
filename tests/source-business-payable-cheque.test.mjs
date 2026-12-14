import test from 'node:test';
import assert from 'node:assert/strict';
import * as domain from '../tools/source-business/domains/payable-cheque.mjs';
import { validateInput } from '../tools/source-business/model.mjs';
import { decisionFor } from '../tools/source-business/transaction.mjs';
import { Simulation, preparation, chequePayload, chequeScenario, sharedBoundaryChecks } from './fixtures/source-domains-a.mjs';

test('cheque closed input, native catalog, duplicate keys, append protection and ownership', () => { sharedBoundaryChecks('payable_cheque'); });
test('cheque actual plans prove issue, cash, void, exact cents, repeats, conflict, associations and stale competition', () => {
  const sim = chequeScenario(); assert.equal(sim.row('cheque', 'SYNTHETIC-D1').state, 'cashed'); assert.equal(sim.row('cheque', 'SYNTHETIC-D2').state, 'void'); assert.equal(sim.row('contract', 'SYNTHETIC-C1').available_amount, '0.00'); assert.equal(sim.row('contract', 'SYNTHETIC-C2').paid_amount, '600.00');
});
test('cheque constructor rejects non-batch references and closed schema excludes negative or terminal inputs', () => {
  const payload = chequePayload(); payload.cheques[0].contract_key = 'SYNTHETIC-missing'; const input = preparation(domain, payload); validateInput(input, domain.definition); assert.throws(() => decisionFor(domain, input, new Simulation(domain).state), { code: 'cheque-contract-missing' });
  payload.cheques[0].amount = '-1.00'; assert.throws(() => validateInput(preparation(domain, payload), domain.definition), { code: 'invalid-domain-payload' });
});
test('cheque refuses stale semantic operands and date reversal before changing money', () => {
  const history = chequeScenario(); const sim = new Simulation(domain); sim.run('drafts', preparation(domain, chequePayload())); const issue = history.steps.find((s) => s.label === 'issue-reserves-300').input; sim.run('issue', issue);
  const cash = structuredClone(history.steps.find((s) => s.label === 'cash-transfers-to-paid').input); cash.payload.cashed_date = '2026-11-14'; sim.run('reverse date', cash, 'refused', 'cheque-date-order'); cash.payload.cashed_date = '2026-11-15'; cash.payload.cheque_input_digest = 'f'.repeat(64); sim.run('wrong digest', cash, 'refused', 'cheque-association-or-input-mismatch');
});
test('cheque complete-set audit catches balance drift and ambiguity including unrelated contracts', () => {
  const sim = new Simulation(domain); sim.run('drafts', preparation(domain, chequePayload())); const input = chequeScenario().steps.find((s) => s.label === 'issue-reserves-300').input;
  sim.state.roles.contract[1].record.reserved_amount = '0.01'; assert.equal(decisionFor(domain, input, sim.state).code, 'contract-balance-inconsistent'); sim.state.roles.contract[1].record.reserved_amount = '0.00'; sim.state.roles.contract.push(structuredClone(sim.state.roles.contract[0])); assert.equal(decisionFor(domain, input, sim.state).code, 'duplicate-business-identity');
});
