import test from 'node:test';
import assert from 'node:assert/strict';
import * as domain from '../tools/source-business/domains/licensed-quantity-decision.mjs';
import { decisionFor } from '../tools/source-business/transaction.mjs';
import { quantityCases, harness } from './fixtures/source-domains-c.mjs';

test('quantity projects absolute values, preserves prior history and independently accepts zero labels', () => {
  const { steps, state } = quantityCases(); assert.equal(steps.length, 11);
  assert.equal(state.roles.product[0].record.manufacturing_quantity, '120'); assert.equal(state.roles.product[0].record.label_jp, '40');
  assert.equal(state.lookup('decision', 'SYNTHETIC-D1').items[0].manufacturing_quantity, '100');
  assert.equal(steps[4].expected.current_state_status, 'changed'); assert.equal(state.roles.product[1].record.manufacturing_quantity, '100');
});

test('quantity rejects mixed projections, missing associations, stale predecessor and cross-project products', () => {
  const { steps } = quantityCases(), state = harness(domain); state.run(steps[0].input); state.run(steps[1].input);
  const mixed = structuredClone(state.roles); mixed.product[0].record.manufacturing_quantity = '101';
  assert.equal(decisionFor(domain, steps[3].input, { roles: mixed }).code, 'quantity-projection-integrity');
  const missing = structuredClone(state.roles); missing.project = [];
  assert.equal(decisionFor(domain, steps[3].input, { roles: missing }).code, 'missing-business-key');
  const cross = structuredClone(state.roles); cross.product[0].record.project_key = 'SYNTHETIC-Q';
  assert.equal(decisionFor(domain, steps[3].input, { roles: cross }).code, 'quantity-product-association');
  const stale = structuredClone(steps[3].input); stale.payload.predecessor_items_digest = '0'.repeat(64);
  assert.equal(state.run(stale).reason, 'quantity-predecessor-not-current');
});

test('quantity preparation rejects zero manufacturing, negative labels, fractional quantities and repeated JAN', () => {
  const { steps } = quantityCases();
  for (const [field, value, expected] of [['manufacturing_quantity', '0', 'quantity-out-of-range'], ['label_jp', '-1', 'invalid-domain-payload'], ['manufacturing_quantity', '0.5', 'invalid-domain-payload'], ['label_cn', '1000000000', 'quantity-out-of-range']]) {
    const state = harness(domain), input = structuredClone(steps[0].input); input.payload.decisions[0].items[0][field] = value;
    assert.equal(state.run(input).reason, expected); assert.equal(state.roles.project.length, 0);
  }
  const repeated = structuredClone(steps[0].input); repeated.payload.decisions[0].items.push({ ...repeated.payload.decisions[0].items[0], line_key: 'different-line' });
  assert.equal(harness(domain).run(repeated).reason, 'quantity-duplicate-item');
  const cross = structuredClone(steps[0].input); cross.payload.decisions[0].project_key = 'SYNTHETIC-other-project';
  assert.equal(harness(domain).run(cross).reason, 'quantity-product-association');
});

test('quantity supersede preserves table row identities and does not alter unselected products', () => {
  const { steps } = quantityCases(), state = harness(domain); state.run(steps[0].input);
  const unselected = structuredClone(state.roles.product.slice(1)), oldRows = structuredClone(state.roles.decision[0].table_ids);
  state.run(steps[1].input); state.run(steps[3].input);
  assert.deepEqual(state.roles.product.slice(1), unselected); assert.deepEqual(state.roles.decision[0].table_ids, oldRows);
  assert.equal(state.roles.product[0].record.manufacturing_quantity, '120');
});
