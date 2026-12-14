import test from 'node:test';
import assert from 'node:assert/strict';
import * as domain from '../tools/source-business/domains/po-commission-release.mjs';
import { validateInput } from '../tools/source-business/model.mjs';
import { decisionFor } from '../tools/source-business/transaction.mjs';
import { Simulation, preparation, poPayload, poScenario, sharedBoundaryChecks } from './fixtures/source-domains-a.mjs';

test('PO closed input, catalog, unique keys, append protection and ownership', () => { sharedBoundaryChecks('po_commission_release'); });
test('PO plans compute release and actual correction evolves 100 to 99.99 to unsettled to eligible', () => {
  const sim = poScenario(); assert.equal(sim.row('po_group', 'SYNTHETIC-P1').facts_version, '4'); assert.equal(sim.row('po_group', 'SYNTHETIC-P1').receivable_total, '100.00'); assert.equal(sim.row('amount_fact', 'SYNTHETIC-A2').input_version, '4'); assert.equal(sim.row('po_group', 'SYNTHETIC-P2').state, 'unassessed');
});
test('PO closed input rejects release results, empty settlement, missing relations and overlarge groups', () => {
  const payload = poPayload(); payload.facts[0].release_state = 'yes'; assert.throws(() => validateInput(preparation(domain, payload), domain.definition), { code: 'invalid-domain-payload' }); delete payload.facts[0].release_state;
  payload.facts[2].settlement = ''; assert.throws(() => validateInput(preparation(domain, payload), domain.definition), { code: 'invalid-domain-payload' }); payload.facts[2].settlement = 'settled'; payload.facts[0].po_key = 'SYNTHETIC-missing'; assert.throws(() => decisionFor(domain, preparation(domain, payload), new Simulation(domain).state), { code: 'po-missing-group' });
  payload.facts = Array.from({ length: 31 }, (_, i) => ({ record_key: `SYNTHETIC-f${i}`, po_key: 'SYNTHETIC-P1', kind: 'receivable', amount: '0.00', settlement: 'settled' })); validateInput(preparation(domain, payload), domain.definition); assert.throws(() => decisionFor(domain, preparation(domain, payload), new Simulation(domain).state), { code: 'po-group-fact-limit' });
});
test('PO stale business digest, invalid fact kind settlement and date reversal refuse without mutation', () => {
  const sim = poScenario(), template = sim.steps.find((s) => s.label === 'wrong-po-association').input; const invalid = structuredClone(template); invalid.payload.po_key = 'SYNTHETIC-P1'; invalid.payload.expected_facts_digest = 'f'.repeat(64); sim.run('stale digest', invalid, 'refused', 'po-stale-facts');
  const date = structuredClone(template); date.payload.po_key = 'SYNTHETIC-P1'; date.payload.decision_date = '2026-11-14'; sim.run('date reversal', date, 'refused', 'po-date-order');
  const settlement = structuredClone(template); settlement.payload.po_key = 'SYNTHETIC-P1'; settlement.payload.settlement = 'not_applicable'; sim.run('invalid receivable settlement', settlement, 'refused', 'po-invalid-fact');
});
test('PO complete fact and result basis audits catch independent drift', () => {
  const sim = poScenario(), input = sim.steps.find((s) => s.label === 'new-identity-same-assessment').input; sim.state.roles.amount_fact.find((r) => r.record.record_key === 'SYNTHETIC-A1').record.release_state = 'no'; assert.equal(decisionFor(domain, input, sim.state).code, 'po-receivable-basis-drift');
});
test('PO total preparation budget refuses 81 valid shaped rows without splitting a write', () => {
  const groups = Array.from({ length: 3 }, (_, i) => ({ record_key: `SYNTHETIC-P${i}`, title: 'Synthetic bounded group' })), facts = Array.from({ length: 78 }, (_, i) => ({ record_key: `SYNTHETIC-F${i}`, po_key: `SYNTHETIC-P${i % 3}`, kind: 'receivable', amount: '0.00', settlement: 'settled' }));
  const input = preparation(domain, { groups, facts }); validateInput(input, domain.definition); assert.throws(() => decisionFor(domain, input, new Simulation(domain).state), { code: 'po-preparation-limit' });
});
