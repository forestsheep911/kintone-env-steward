import test from 'node:test';
import assert from 'node:assert/strict';
import * as domain from '../tools/source-business/domains/nonstandard-rfq.mjs';
import { validateInput } from '../tools/source-business/model.mjs';
import { decisionFor } from '../tools/source-business/transaction.mjs';
import { Simulation, preparation, rfqPayload, rfqScenario, sharedBoundaryChecks } from './fixtures/source-domains-a.mjs';

test('RFQ closed input, catalog, unique keys, append protection and role ownership', () => { sharedBoundaryChecks('nonstandard_rfq'); });
test('RFQ native round trips prove dispatch, isolated feedback, zero price, completion, repeat, conflict and stale association', () => {
  const sim = rfqScenario(); assert.equal(sim.state.roles.quote.length, 4); assert.equal(sim.row('rfq', 'SYNTHETIC-R1').state, 'complete'); assert.equal(sim.row('rfq', 'SYNTHETIC-R2').completed_count, '1');
});
test('RFQ semantic schema rejects forged feedback and excessive lines before construction', () => {
  const payload = rfqPayload(); payload.rfqs[0].items[0].purchase_price = '12.30'; assert.throws(() => validateInput(preparation(domain, payload), domain.definition), { code: 'invalid-domain-payload' });
  delete payload.rfqs[0].items[0].purchase_price; payload.rfqs[0].items = Array.from({ length: 11 }, (_, i) => ({ ...payload.rfqs[0].items[0], line_key: `L${i}` })); assert.throws(() => validateInput(preparation(domain, payload), domain.definition), { code: 'invalid-domain-payload' });
});
test('RFQ bound feedback refuses excessive lead days, missing supplier and prior feedback date without effects', () => {
  const sim = rfqScenario(), original = sim.steps.find((s) => s.label === 'stale-first-line-preview').input;
  for (const [field, value, reason] of [['lead_days', '3651', 'quote-lead-days-range'], ['moq', '-1.000', 'quote-positive-moq-required'], ['feedback_date', '2026-11-14', 'quote-date-order']]) { const input = structuredClone(original); input.occurrence_key = `SYNTHETIC-bad-${field}`; input.payload[field] = value; sim.run(field, input, 'refused', reason); }
  const empty = structuredClone(original); empty.payload.supplier_name = ''; assert.throws(() => validateInput(empty, domain.definition), { code: 'invalid-domain-payload' });
});
test('RFQ planner rejects independent fact drift and never mutates supplied observations', () => {
  const sim = new Simulation(domain); sim.run('drafts', preparation(domain, rfqPayload())); const input = rfqScenario().steps.find((s) => s.label === 'dispatch-two-unique-quotes').input;
  const before = structuredClone(sim.state); sim.state.roles.rfq[0].record.items[0].product_model = 'Changed'; assert.equal(decisionFor(domain, input, sim.state).code, 'rfq-input-drift'); assert.equal(before.roles.rfq[0].record.items[0].product_model, 'Synthetic-model');
});
