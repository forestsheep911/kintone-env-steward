import assert from 'node:assert/strict';
import * as rfq from '../../tools/source-business/domains/nonstandard-rfq.mjs';
import * as cheque from '../../tools/source-business/domains/payable-cheque.mjs';
import * as po from '../../tools/source-business/domains/po-commission-release.mjs';
import * as loan from '../../tools/source-business/domains/serialized-demo-loan.mjs';
import { validateDefinition, validateInput, catalogFor, auditApp } from '../../tools/source-business/model.mjs';
import { decisionFor, semanticIdentity, expectedReceipt, commitRequest, guardRecord, verifyEffects } from '../../tools/source-business/transaction.mjs';
import { normalizeRecord, encodeRecord, decodeRecord } from '../../tools/source-business/native.mjs';
import { digest } from '../../tools/source-business/pure.mjs';

export const domains = { nonstandard_rfq: rfq, payable_cheque: cheque, po_commission_release: po, serialized_demo_loan: loan };
const clone = (v) => structuredClone(v);
const key = (suffix) => `SYNTHETIC-${suffix}`;
const date = '2026-11-15';
const common = (domain) => ({ schema_version: '0.1', system_id: domain.definition.id, contract_version: '0.1', business_date: date });
export const preparation = (domain, payload, fixture_id = 'SYNTHETIC-initial') => ({ ...common(domain), kind: 'source-business-preparation', fixture_id, payload: clone(payload) });
export const command = (domain, action_id, source_key, payload, occurrence_key) => ({ ...common(domain), kind: 'source-business-command', action_id, source_key, occurrence_key, payload: clone(payload) });

export class Simulation {
  constructor(domain) {
    this.domain = domain; validateDefinition(domain.definition); assert.equal(catalogFor(domain.definition).systems[0].apps.length, 3);
    this.scope = { origin: 'https://synthetic.invalid', system_id: domain.definition.id, space_id: '1', thread_id: '1', apps: [...domain.definition.apps, auditApp()].map((app, index) => ({ id: app.id, app_id: String(101 + index) })) };
    this.state = { guard: null, roles: Object.fromEntries(domain.definition.apps.map((app) => [app.id, []])), manifests: [] }; this.serial = 1; this.line = 10001; this.receipts = new Map(); this.steps = [];
  }
  row(role, recordKey) { const value = this.state.roles[role].find((r) => r.record.record_key === recordKey); assert.ok(value, `${role}/${recordKey} exists`); return clone(value.record); }
  native(app, record, prior = null) {
    const normalized = normalizeRecord(app, record), encoded = encodeRecord(app, normalized, prior);
    const decorate = (fields, values) => Object.fromEntries(fields.map((field) => {
      const value = values[field.code].value;
      return [field.code, { type: field.type, value: field.type === 'SUBTABLE' ? value.map((row) => ({ id: row.id ?? String(this.line++), value: decorate(field.fields, row.value) })) : value }];
    }));
    const id = prior?.id ?? String(this.serial++), revision = prior ? String(BigInt(prior.revision) + 1n) : '1';
    const native = { ...decorate(app.fields, encoded), $id: { type: '__ID__', value: id }, $revision: { type: '__REVISION__', value: revision } };
    const entity = decodeRecord(app, native); assert.deepEqual(entity.record, normalized); return entity;
  }
  preview(input) { validateInput(input, this.domain.definition); const decision = decisionFor(this.domain, input, this.state); assert.equal(decision.kind, 'planned', 'saved preview must be executable before intervention'); return { input: clone(input), after_order: this.steps.length, prestate_sha: digest(this.state), decision }; }
  run(label, input, expected = 'planned', code = null, assertions = [], preview = null) {
    const before = clone(this.state); let result;
    try {
      validateInput(input, this.domain.definition);
      const identity = semanticIdentity(this.scope, input), historical = this.receipts.get(identity.operation_key);
      if (historical) result = historical.semantic_sha === identity.semantic_sha ? { kind: 'already-applied', code: null } : { kind: 'refused', code: 'operation-intent-conflict' };
      else if (preview && preview.prestate_sha !== digest(this.state)) result = { kind: 'refused', code: 'observed-preconditions-changed' };
      else {
        const plan = decisionFor(this.domain, input, this.state); result = plan;
        if (plan.kind === 'planned') {
          const loaded = { scope: this.scope, sourcePaths: { blueprint: 'synthetic-blueprint' }, sourceHashes: { 'synthetic-blueprint': digest(this.domain.definition) } };
          const receipt = expectedReceipt(loaded, identity, before, plan, '2026-11-15T00:00:00Z', 'SYNTHETIC-operator', 'a'.repeat(64)), request = commitRequest(this.scope, this.domain.definition, before, plan, receipt), returned = {};
          assert.ok(request.requests.length <= 20);
          for (const change of plan.changes) {
            const app = this.domain.definition.apps.find((app) => app.id === change.role), entities = this.state.roles[change.role], prior = entities.find((r) => r.record.record_key === change.key);
            const record = change.kind === 'create' ? change.record : { ...prior.record, ...change.record }, next = this.native(app, record, prior ?? null);
            if (prior) entities[entities.indexOf(prior)] = next; else entities.push(next);
            returned[change.role] ??= {}; returned[change.role][change.key] = { id: next.id, revision: next.revision };
          }
          this.state.guard = this.native(auditApp(), guardRecord(this.scope, before), before.guard); const receiptEntity = this.native(auditApp(), receipt);
          returned.operation_audit = { guard: { id: this.state.guard.id, revision: this.state.guard.revision }, [identity.operation_key]: { id: receiptEntity.id, revision: receiptEntity.revision } };
          assert.equal(verifyEffects(this.scope, this.domain.definition, before, this.state, plan, receipt, receiptEntity, returned), true);
          this.receipts.set(identity.operation_key, { semantic_sha: identity.semantic_sha, after: digest(this.state) });
        }
      }
    } catch (error) { if (!error.code || error.name === 'AssertionError') throw error; result = { kind: 'refused', code: error.code }; }
    assert.equal(result.kind, expected, `${label} kind (${result.code ?? ''})`); if (code) assert.equal(result.code, code, label);
    if (result.kind !== 'planned') assert.deepEqual(this.state, before, `${label} does not change any facts or guard`);
    for (const item of assertions) { const actual = item.path.split('.').reduce((value, part) => value[part], this.row(item.role, item.key)); assert.deepEqual(actual, item.value, `${label} ${item.role}/${item.key}/${item.path}`); }
    const step = { order: this.steps.length + 1, label, input: clone(input), expected: { kind: expected, reason: code }, assertions: clone(assertions), before_sha: digest(before), after_sha: digest(this.state), ...(preview ? { preview_after_order: preview.after_order, preview_prestate_sha: preview.prestate_sha } : {}) };
    this.steps.push(step); return result;
  }
}
const check = (role, recordKey, path, value) => ({ role, key: recordKey, path, value });
const inputLine = (line_key, product_name = 'Synthetic pump') => ({ line_key, product_name, product_model: 'Synthetic-model', product_line: 'Synthetic-line', requested_brand: 'Synthetic-brand', unit: 'pcs', quantity: '2.000', buyer_label: 'Synthetic buyer' });
export function rfqPayload() {
  const rfqs = [{ record_key: key('R1'), title: 'Synthetic RFQ', requested_date: date, items: [inputLine('a'), inputLine('b', 'Synthetic valve')] }, { record_key: key('R2'), title: 'Synthetic stale RFQ', requested_date: date, items: [inputLine('a'), inputLine('b')] }];
  for (const field of ['product_name', 'product_model', 'product_line', 'requested_brand', 'unit', 'buyer_label', 'quantity', 'negative_quantity']) {
    const row = inputLine('a'); row[field === 'negative_quantity' ? 'quantity' : field] = field === 'quantity' ? '0.000' : field === 'negative_quantity' ? '-1.000' : '';
    rfqs.push({ record_key: key(`R-${field}`), title: `Synthetic missing ${field}`, requested_date: date, items: [row] });
  }
  return { rfqs };
}
export function rfqScenario() {
  const sim = new Simulation(rfq); sim.run('prepare-only-drafts', preparation(rfq, rfqPayload()));
  const dispatch = (recordKey, occurrence) => { const row = sim.row('rfq', recordKey); return command(rfq, 'rfq.dispatch', recordKey, { input_version: row.input_version, input_digest: row.input_digest, dispatch_date: date }, occurrence); };
  const feedback = (recordKey, line, occurrence, zero = false) => { const source = sim.row('rfq', recordKey), row = source.items.find((r) => r.line_key === line), quote = sim.row('quote', row.quote_key); return command(rfq, 'quote.feedback', quote.record_key, { rfq_key: recordKey, line_key: line, source_input_version: source.input_version, source_input_digest: source.input_digest, quote_version: quote.quote_version, feedback_date: date, material_code: 'SYNTHETIC-M', supplier_name: 'Synthetic supplier', contact_name: 'Synthetic contact', contact_phone: 'SYNTHETIC-DEMO', manufacturer_model: 'Synthetic manufacturer', confirmed_brand: 'Synthetic brand', moq: '1.000', lead_days: '7', purchase_price: zero ? '0.00' : '12.30', sales_price: '15.00', procurement_note: 'Synthetic quotation' }, occurrence); };
  const d = dispatch(key('R1'), 'SYNTHETIC-dispatch'); sim.run('dispatch-two-unique-quotes', d, 'planned', null, [check('rfq', key('R1'), 'state', 'inquiring'), check('rfq', key('R1'), 'completed_count', '0')]); assert.equal(sim.state.roles.quote.length, 2);
  const a = feedback(key('R1'), 'a', 'SYNTHETIC-feedback-a'); sim.run('feedback-exact-first-line', a, 'planned', null, [check('rfq', key('R1'), 'completed_count', '1'), check('rfq', key('R1'), 'items.0.purchase_price', '12.30'), check('rfq', key('R1'), 'items.1.purchase_price', ''), check('quote', a.source_key, 'quote_version', '2')]);
  sim.run('repeat-dispatch', d, 'already-applied'); sim.run('repeat-feedback', a, 'already-applied'); const conflict = clone(a); conflict.payload.sales_price = '16.00'; sim.run('changed-feedback-intent-conflict', conflict, 'refused', 'operation-intent-conflict');
  const b = feedback(key('R1'), 'b', 'SYNTHETIC-feedback-b', true); sim.run('zero-price-and-complete', b, 'planned', null, [check('rfq', key('R1'), 'state', 'complete'), check('rfq', key('R1'), 'completed_count', '2'), check('rfq', key('R1'), 'items.1.purchase_price', '0.00')]);
  for (const field of ['product_name', 'product_model', 'product_line', 'requested_brand', 'unit', 'buyer_label', 'quantity', 'negative_quantity']) sim.run(`boundary-${field}`, dispatch(key(`R-${field}`), `SYNTHETIC-${field}`), 'refused', ['quantity', 'negative_quantity'].includes(field) ? 'rfq-positive-quantity-required' : `rfq-required-${field}`);
  sim.run('dispatch-second-source', dispatch(key('R2'), 'SYNTHETIC-dispatch-2')); const a2 = feedback(key('R2'), 'a', 'SYNTHETIC-feedback-2a'), wrong = clone(a2); wrong.occurrence_key = 'SYNTHETIC-wrong-line'; wrong.payload.line_key = 'missing'; sim.run('wrong-source-line', wrong, 'refused', 'quote-feedback-association-mismatch');
  const badMoq = clone(a2); badMoq.occurrence_key = 'SYNTHETIC-zero-moq'; badMoq.payload.moq = '0.000'; sim.run('zero-moq', badMoq, 'refused', 'quote-positive-moq-required');
  const preview = sim.preview(a2); sim.run('intervening-other-line-feedback', feedback(key('R2'), 'b', 'SYNTHETIC-feedback-2b')); sim.run('stale-first-line-preview', a2, 'refused', 'observed-preconditions-changed', [check('quote', a2.source_key, 'state', 'pending')], preview);
  return sim;
}
export function chequePayload() {
  return { contracts: [{ record_key: key('C1'), title: 'Synthetic payable', limit_amount: '1000.00' }, { record_key: key('C2'), title: 'Synthetic competition', limit_amount: '1000.00' }], cheques: [['D1', 'C1', '300.00'], ['D2', 'C1', '200.00'], ['D3', 'C1', '700.00'], ['D4', 'C1', '700.01'], ['D0', 'C1', '0.00'], ['E1', 'C2', '600.00'], ['E2', 'C2', '600.00']].map(([id, contract, amount]) => ({ record_key: key(id), contract_key: key(contract), amount })) };
}
export function chequeScenario() {
  const sim = new Simulation(cheque); sim.run('prepare-zero-balances-and-draft-cheques', preparation(cheque, chequePayload()));
  const action = (suffix, name, occurrence) => { const row = sim.row('cheque', key(suffix)), contract = sim.row('contract', row.contract_key); let payload = { contract_key: row.contract_key, cheque_input_version: row.input_version, cheque_input_digest: row.input_digest, amount: row.amount, issued_date: name === 'issue' ? date : row.issued_date };
    if (name === 'issue') payload = { ...payload, contract_input_version: contract.input_version, contract_input_digest: contract.input_digest }; if (name === 'cash') payload.cashed_date = date; if (name === 'void') Object.assign(payload, { void_date: date, void_reason: 'Synthetic cancellation' }); return command(cheque, `cheque.${name}`, row.record_key, payload, occurrence); };
  const balances = (paid, reserved, available) => [check('contract', key('C1'), 'paid_amount', paid), check('contract', key('C1'), 'reserved_amount', reserved), check('contract', key('C1'), 'available_amount', available)];
  const issue = action('D1', 'issue', 'SYNTHETIC-issue-D1'); sim.run('issue-reserves-300', issue, 'planned', null, balances('0.00', '300.00', '700.00'));
  const cash = action('D1', 'cash', 'SYNTHETIC-cash-D1'); sim.run('cash-transfers-to-paid', cash, 'planned', null, balances('300.00', '0.00', '700.00'));
  sim.run('issue-second-cheque', action('D2', 'issue', 'SYNTHETIC-issue-D2'), 'planned', null, balances('300.00', '200.00', '500.00')); const voidInput = action('D2', 'void', 'SYNTHETIC-void-D2'); sim.run('void-releases-only-reservation', voidInput, 'planned', null, balances('300.00', '0.00', '700.00'));
  for (const [label, input] of [['issue', issue], ['cash', cash], ['void', voidInput]]) sim.run(`repeat-${label}`, input, 'already-applied'); const changed = clone(issue); changed.payload.amount = '301.00'; sim.run('changed-issue-intent-conflict', changed, 'refused', 'operation-intent-conflict');
  sim.run('one-cent-over-limit', action('D4', 'issue', 'SYNTHETIC-over'), 'refused', 'cheque-insufficient-available'); sim.run('zero-cheque', action('D0', 'issue', 'SYNTHETIC-zero'), 'refused', 'cheque-positive-amount-required'); sim.run('exact-limit-cheque', action('D3', 'issue', 'SYNTHETIC-exact'), 'planned', null, balances('300.00', '700.00', '0.00'));
  const e1 = action('E1', 'issue', 'SYNTHETIC-issue-E1'), e2 = action('E2', 'issue', 'SYNTHETIC-issue-E2'), preview = sim.preview(e2), wrong = clone(e1); wrong.payload.contract_key = key('missing'); wrong.occurrence_key = 'SYNTHETIC-wrong-contract'; sim.run('wrong-contract-association', wrong, 'refused', 'cheque-association-or-input-mismatch');
  sim.run('competition-first-issue', e1); sim.run('competition-stale-second-preview', e2, 'refused', 'observed-preconditions-changed', [check('cheque', key('E2'), 'state', 'draft')], preview); sim.run('competition-cash', action('E1', 'cash', 'SYNTHETIC-cash-E1')); sim.run('cashed-cannot-void', action('E1', 'void', 'SYNTHETIC-void-E1'), 'refused', 'cheque-not-issued'); return sim;
}
export function poPayload() {
  return { groups: [{ record_key: key('P1'), title: 'Synthetic matched PO' }, { record_key: key('P2'), title: 'Synthetic missing booking' }, { record_key: key('P3'), title: 'Synthetic stale preview' }], facts: [['O1', 'P1', 'order', '100.00', 'not_applicable'], ['B1', 'P1', 'booking', '100.00', 'not_applicable'], ['A1', 'P1', 'receivable', '60.00', 'settled'], ['A2', 'P1', 'receivable', '40.00', 'settled'], ['O2', 'P2', 'order', '100.00', 'not_applicable'], ['A3', 'P2', 'receivable', '100.00', 'settled'], ['O3', 'P3', 'order', '100.00', 'not_applicable'], ['B3', 'P3', 'booking', '100.00', 'not_applicable'], ['A4', 'P3', 'receivable', '60.00', 'settled'], ['A5', 'P3', 'receivable', '40.00', 'settled']].map(([id, group, kind, amount, settlement]) => ({ record_key: key(id), po_key: key(group), kind, amount, settlement })) };
}
export function poScenario() {
  const sim = new Simulation(po); sim.run('prepare-input-facts-without-release-results', preparation(po, poPayload()));
  const reconcile = (id, occurrence) => { const group = sim.row('po_group', key(id)); return command(po, 'po.reconcile', group.record_key, { facts_version: group.facts_version, facts_digest: group.facts_digest, decision_date: date }, occurrence); };
  const amend = (amount, settlement, occurrence, suffix = 'A2') => { const row = sim.row('amount_fact', key(suffix)), group = sim.row('po_group', row.po_key); return command(po, 'fact.amend', row.record_key, { po_key: row.po_key, expected_facts_version: group.facts_version, expected_facts_digest: group.facts_digest, fact_input_version: row.input_version, amount, settlement, decision_date: date }, occurrence); };
  const results = (state, release, total, version) => [check('po_group', key('P1'), 'state', state), check('po_group', key('P1'), 'receivable_total', total), check('po_group', key('P1'), 'facts_version', version), check('amount_fact', key('A1'), 'release_state', release), check('amount_fact', key('A2'), 'release_state', release)];
  const first = reconcile('P1', 'SYNTHETIC-reconcile'); sim.run('three-way-100-equal-and-settled', first, 'planned', null, results('eligible', 'yes', '100.00', '1')); sim.run('repeat-first-reconciliation', first, 'already-applied'); sim.run('new-identity-same-assessment', reconcile('P1', 'SYNTHETIC-new-reconcile'), 'refused', 'po-already-assessed');
  const changed = amend('39.99', 'settled', 'SYNTHETIC-one-cent'); sim.run('one-cent-lower-replaces-old-fact', changed, 'planned', null, results('ineligible', 'no', '99.99', '2'));
  sim.run('repeat-amendment', changed, 'already-applied'); const conflict = clone(changed); conflict.payload.amount = '40.01'; sim.run('changed-amendment-intent-conflict', conflict, 'refused', 'operation-intent-conflict');
  sim.run('equal-but-one-unsettled', amend('40.00', 'unsettled', 'SYNTHETIC-unsettled'), 'planned', null, [...results('unsettled', 'no', '100.00', '3'), check('po_group', key('P1'), 'unsettled_count', '1')]); sim.run('settled-restores-eligibility', amend('40.00', 'settled', 'SYNTHETIC-settled'), 'planned', null, results('eligible', 'yes', '100.00', '4'));
  sim.run('missing-booking-refuses-assessment', reconcile('P2', 'SYNTHETIC-missing-booking'), 'refused', 'po-missing-booking', [check('po_group', key('P2'), 'order_total', ''), check('amount_fact', key('A3'), 'release_state', 'unassessed')]);
  const wrong = amend('39.00', 'settled', 'SYNTHETIC-wrong-po'); wrong.payload.po_key = key('P2'); sim.run('wrong-po-association', wrong, 'refused', 'po-fact-association-mismatch'); sim.run('unchanged-fact', amend('40.00', 'settled', 'SYNTHETIC-no-change'), 'refused', 'po-no-change');
  const preview = sim.preview(reconcile('P3', 'SYNTHETIC-stale-reconcile')); sim.run('intervening-third-po-amendment', amend('39.99', 'settled', 'SYNTHETIC-third-po-amend', 'A5'), 'planned', null, [check('po_group', key('P3'), 'state', 'ineligible')]); sim.run('stale-eligible-preview', preview.input, 'refused', 'observed-preconditions-changed', [check('po_group', key('P3'), 'state', 'ineligible')], preview); return sim;
}
export function loanPayload() {
  return { equipment: ['A', 'B'].map((id) => ({ record_key: key(`E-${id}`), serial_number: key(`SN-${id}`), model_name: 'Synthetic model', home_location: 'Synthetic home' })), loans: [['L1', 'external', 'A'], ['L2', 'deployment', 'A'], ['L3', 'external', 'B'], ['L4', 'external', 'B'], ['unknown', 'external', 'Z'], ['dup', 'external', 'A'], ['empty', 'external', 'A']].map(([id, lending_type, sn]) => ({ record_key: key(id), borrower_label: 'Synthetic borrower', purpose: 'Synthetic demonstration', lending_type, issue_location: id === 'empty' ? '' : 'Synthetic warehouse', items: id === 'dup' ? [{ line_key: 'a', serial_number: key('SN-A') }, { line_key: 'b', serial_number: key('SN-A') }] : [{ line_key: 'a', serial_number: key(`SN-${sn}`) }] })) };
}
export function loanScenario() {
  const sim = new Simulation(loan); sim.run('prepare-available-equipment-and-draft-loans', preparation(loan, loanPayload()));
  const issue = (suffix, occurrence) => { const row = sim.row('loan', key(suffix)); return command(loan, 'loan.issue', row.record_key, { loan_input_version: row.input_version, loan_input_digest: row.input_digest, lending_type: row.lending_type, issue_location: row.issue_location, issued_date: date, devices: row.items.map(({ line_key, serial_number }) => ({ line_key, serial_number })) }, occurrence); };
  const returned = (suffix, occurrence) => { const row = sim.row('loan', key(suffix)); return command(loan, 'loan.return', row.record_key, { loan_input_version: row.input_version, loan_input_digest: row.input_digest, issued_date: row.issued_date, returned_date: date, devices: row.items }, occurrence); };
  for (const [suffix, reason] of [['unknown', 'unknown-equipment-serial'], ['dup', 'duplicate-loan-serial'], ['empty', 'loan-issue-location-required']]) sim.run(`boundary-${suffix}`, issue(suffix, `SYNTHETIC-${suffix}`), 'refused', reason);
  const first = issue('L1', 'SYNTHETIC-issue-L1'); sim.run('external-loan-binds-exact-equipment', first, 'planned', null, [check('equipment', key('E-A'), 'state', 'external'), check('equipment', key('E-A'), 'available_quantity', '0'), check('equipment', key('E-A'), 'active_loan_key', key('L1')), check('loan', key('L1'), 'items.0.equipment_key', key('E-A'))]);
  sim.run('same-equipment-second-loan-refused', issue('L2', 'SYNTHETIC-busy'), 'refused', 'equipment-unavailable'); const ret = returned('L1', 'SYNTHETIC-return-L1'), wrong = clone(ret); wrong.occurrence_key = 'SYNTHETIC-wrong-binding'; wrong.payload.devices[0].equipment_key = key('E-B'); sim.run('wrong-return-binding', wrong, 'refused', 'loan-device-input-mismatch');
  sim.run('return-restores-exactly-one', ret, 'planned', null, [check('equipment', key('E-A'), 'state', 'available'), check('equipment', key('E-A'), 'available_quantity', '1'), check('equipment', key('E-A'), 'active_loan_key', ''), check('loan', key('L1'), 'returned_date', date)]);
  sim.run('repeat-return', ret, 'already-applied'); sim.run('deployment-can-reborrow-returned-equipment', issue('L2', 'SYNTHETIC-issue-L2'), 'planned', null, [check('equipment', key('E-A'), 'state', 'deployed'), check('equipment', key('E-A'), 'active_loan_key', key('L2')), check('loan', key('L1'), 'items.0.equipment_key', key('E-A'))]);
  sim.run('old-issue-replay-preserves-new-custody', first, 'already-applied', null, [check('equipment', key('E-A'), 'active_loan_key', key('L2'))]); const conflict = clone(ret); conflict.payload.returned_date = '2026-11-16'; sim.run('changed-return-intent-conflict', conflict, 'refused', 'operation-intent-conflict');
  const other = issue('L4', 'SYNTHETIC-issue-L4'), preview = sim.preview(other); sim.run('competing-first-loan', issue('L3', 'SYNTHETIC-issue-L3')); sim.run('competing-stale-second-preview', other, 'refused', 'observed-preconditions-changed', [check('loan', key('L4'), 'state', 'draft')], preview); return sim;
}
export const scenarios = { nonstandard_rfq: rfqScenario, payable_cheque: chequeScenario, po_commission_release: poScenario, serialized_demo_loan: loanScenario };
export const payloads = { nonstandard_rfq: rfqPayload, payable_cheque: chequePayload, po_commission_release: poPayload, serialized_demo_loan: loanPayload };

export function compactScenario(id) {
  const full = scenarios[id](), sim = new Simulation(domains[id]);
  const sequences = {
    nonstandard_rfq: ['prepare-only-drafts', 'dispatch-two-unique-quotes', 'feedback-exact-first-line', 'zero-price-and-complete', 'repeat-dispatch', 'repeat-feedback', 'changed-feedback-intent-conflict', 'boundary-quantity'],
    payable_cheque: ['prepare-zero-balances-and-draft-cheques', 'issue-reserves-300', 'cash-transfers-to-paid', 'issue-second-cheque', 'void-releases-only-reservation', 'repeat-cash', 'changed-issue-intent-conflict', 'one-cent-over-limit', 'wrong-contract-association'],
    po_commission_release: ['prepare-input-facts-without-release-results', 'three-way-100-equal-and-settled', 'repeat-first-reconciliation', 'one-cent-lower-replaces-old-fact', 'repeat-amendment', 'changed-amendment-intent-conflict', 'equal-but-one-unsettled', 'settled-restores-eligibility', 'missing-booking-refuses-assessment', 'wrong-po-association'],
    serialized_demo_loan: ['prepare-available-equipment-and-draft-loans', 'boundary-unknown', 'external-loan-binds-exact-equipment', 'wrong-return-binding', 'return-restores-exactly-one', 'repeat-return', 'deployment-can-reborrow-returned-equipment', 'old-issue-replay-preserves-new-custody', 'changed-return-intent-conflict'],
  };
  for (const label of sequences[id]) {
    const step = full.steps.find((s) => s.label === label); assert.ok(step);
    if (id === 'nonstandard_rfq' && label === 'feedback-exact-first-line') { const wrong = clone(step.input); wrong.occurrence_key = 'SYNTHETIC-compact-wrong-line'; wrong.payload.line_key = 'missing'; sim.run('wrong-source-line-before-feedback', wrong, 'refused', 'quote-feedback-association-mismatch'); }
    sim.run(label, step.input, step.expected.kind, step.expected.reason, step.assertions);
  }
  assert.ok(sim.steps.length <= 12); return sim;
}

export function sharedBoundaryChecks(id) {
  const domain = domains[id], payload = payloads[id](), input = preparation(domain, payload), sim = new Simulation(domain); validateInput(input, domain.definition);
  const forbidden = clone(input); forbidden.payload.record = { state: 'complete' }; assert.throws(() => validateInput(forbidden, domain.definition), { code: 'invalid-domain-payload' });
  const missing = clone(input); delete missing.payload[Object.keys(payload)[0]][0].record_key; assert.throws(() => validateInput(missing, domain.definition), { code: 'invalid-domain-payload' });
  const duplicate = clone(input), firstRole = Object.keys(payload)[0]; duplicate.payload[firstRole].push(clone(duplicate.payload[firstRole][0])); validateInput(duplicate, domain.definition); assert.throws(() => decisionFor(domain, duplicate, sim.state), { code: 'duplicate-business-identity' });
  const over = clone(input); over.payload[firstRole] = Array.from({ length: 21 }, (_, i) => ({ ...clone(payload[firstRole][0]), record_key: key(`over-${i}`) })); assert.throws(() => validateInput(over, domain.definition), { code: 'invalid-domain-payload' });
  sim.run('first-preparation', input); const observed = clone(sim.state); assert.throws(() => decisionFor(domain, input, sim.state), { code: 'existing-or-unowned-create' }); assert.deepEqual(sim.state, observed);
  const resultInput = clone(input); resultInput.payload[firstRole][0].state = 'complete'; assert.throws(() => validateInput(resultInput, domain.definition), { code: 'invalid-domain-payload' });
  const frozen = scenarios[id](); const original = frozen.steps[1].input; assert.equal(original.business_date, date); assert.ok(frozen.steps.some((step) => step.expected.kind === 'already-applied')); assert.ok(frozen.steps.some((step) => step.expected.reason === 'operation-intent-conflict'));
  const compact = compactScenario(id); assert.ok(compact.steps.length <= 12); for (const action of domain.definition.actions) assert.ok(compact.steps.some((step) => step.expected.kind === 'planned' && step.input.action_id === action.id), `compact program exercises ${action.id}`);
  return frozen;
}
