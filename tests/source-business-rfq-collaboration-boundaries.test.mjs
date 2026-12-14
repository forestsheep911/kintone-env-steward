import test from 'node:test';
import assert from 'node:assert/strict';
import * as domain from '../tools/source-business/domains/nonstandard-rfq.mjs';
import { decisionFor } from '../tools/source-business/transaction.mjs';
import { rfqScenario } from './fixtures/source-domains-a.mjs';

const simulation = rfqScenario();
const command = simulation.steps.find((step) => step.label === 'stale-first-line-preview').input;
const baseline = simulation.state;
const source = (state) => state.roles.rfq.find((entity) => entity.record.record_key === 'SYNTHETIC-R2').record;
const pending = (state) => state.roles.quote.find((entity) => entity.record.record_key === command.source_key).record;

test('RFQ fresh feedback remains executable after another line was received', () => {
  const before = structuredClone(baseline);
  const result = decisionFor(domain, command, before);
  assert.equal(result.kind, 'planned');
  assert.equal(result.changes.length, 2);
  assert.deepEqual(before, baseline);
});

const cases = [
  ['changed source title', (state) => { source(state).title = 'Changed outside the business action'; }, 'rfq-input-drift'],
  ['deleted linked quotation', (state) => { state.roles.quote = state.roles.quote.filter((entity) => entity.record.record_key !== command.source_key); }, 'rfq-task-membership-mismatch'],
  ['changed copied product model', (state) => { pending(state).product_model = 'Different model'; }, 'rfq-quote-association-mismatch'],
  ['changed quotation source line', (state) => { pending(state).line_key = 'missing'; }, 'rfq-quote-association-mismatch'],
  ['changed copied source digest', (state) => { pending(state).source_input_digest = '0'.repeat(64); }, 'rfq-quote-association-mismatch'],
  ['feedback entered while quotation is pending', (state) => { pending(state).supplier_name = 'Premature supplier'; }, 'rfq-pending-inconsistent'],
  ['advanced pending quotation version', (state) => { pending(state).quote_version = '2'; }, 'rfq-pending-inconsistent'],
  ['changed received price on only the source side', (state) => { source(state).items.find((item) => item.line_key === 'b').sales_price = '16.00'; }, 'rfq-feedback-inconsistent'],
  ['reset received feedback version', (state) => { source(state).items.find((item) => item.line_key === 'b').feedback_version = '0'; }, 'rfq-feedback-inconsistent'],
  ['inflated completion count', (state) => { source(state).completed_count = '2'; }, 'rfq-completion-inconsistent'],
  ['completed source with one quotation pending', (state) => { source(state).state = 'complete'; }, 'rfq-completion-inconsistent'],
];

for (const [label, edit, reason] of cases) {
  test(`RFQ refuses ${label} before another feedback action`, () => {
    const observed = structuredClone(baseline);
    edit(observed);
    const before = structuredClone(observed);
    const result = decisionFor(domain, command, observed);
    assert.equal(result.kind, 'refused');
    assert.equal(result.code, reason);
    assert.deepEqual(result.changes, []);
    assert.deepEqual(observed, before);
  });
}
