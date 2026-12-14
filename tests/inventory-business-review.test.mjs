import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { planInventoryAction } from '../tools/inventory-business.mjs';

const id = (value) => `10000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const stamp = '2026-11-15T03:00:00Z';
const principal = { code: 'reviewer', roles: ['purchase_confirmer', 'warehouse_confirmer', 'inventory_supervisor'] };
const record = (native, fields, revision = '1') => ({ id: native, revision, fields });
const lotKey = createHash('sha256').update(JSON.stringify(['main', id(1), 'BATCH'])).digest('hex');
const snapshot = { product_id: id(1), product_code_snap: 'SKU', product_name_snap: 'Name', unit_snap: 'EA' };
function fixture(type = 'receipt', state = 'pending') {
  const po = record('po', { po_id: id(2), po_no: 'PO', maker: 'maker', po_state: 'open', order_date: '2026-11-15', supplier_label: 'Supplier', po_lines: [{ id: 'po-row', value: { line_id: id(3), ...snapshot, ordered_qty: '10', net_received_qty: '0', remaining_qty: '10', expected_date: null } }] });
  const source = record('source', { document_id: id(4), document_no: 'DOC', maker: 'maker', business_state: state, business_date: '2026-11-15', note: null, ...(type === 'receipt' ? { po_id: id(2), po_no_snap: 'PO' } : { recipient: 'Team', purpose: 'Use' }), lines: [{ id: 'native-line', value: { line_id: id(5), ...snapshot, lot_code: 'BATCH', lot_key: lotKey, qty: '1', ...(type === 'receipt' ? { po_line_id: id(3), supplier_lot_label: null } : {}) } }] });
  const lot = record('lot', { lot_key: lotKey, warehouse_id: 'main', product_id: id(1), lot_code: 'BATCH', product_code_snap: 'SKU', unit_snap: 'EA', received_total: '5', issued_total: '0', receipt_reversed_total: '0', issue_reversed_total: '0', on_hand_qty: '5' });
  return { source, products: [record('product', { product_id: id(1), product_code: 'SKU', product_name: 'Name', base_unit: 'EA', product_state: 'active', note: null })], po, lots: [lot], existingPosting: null, originalPost: null, originalPayload: null, unresolvedAttempt: false };
}
function run(action, context, extra = {}, who = principal) {
  return planInventoryAction({ action, sourceRevision: context.source.revision, confirmedAt: stamp, ...extra }, who, context);
}
function posted(type = 'receipt') {
  const context = fixture(type);
  const result = run(`${type}.post`, context);
  assert.equal(result.status, 'planned');
  const posting = result.writes.find((write) => write.role === 'inventory_postings');
  context.existingPosting = record('posting', { ...posting.fields, movements: posting.fields.movements.map((row, index) => ({ id: `movement-${index}`, value: row.value })) });
  for (const write of result.writes.filter((write) => write.kind === 'update')) {
    const target = write.role === 'receipts' || write.role === 'issues' ? context.source : write.role === 'purchase_orders' ? context.po : context.lots[0];
    Object.assign(target.fields, structuredClone(write.fields));
    target.revision = String(BigInt(target.revision) + 1n);
  }
  return { context, payload: result.payload };
}

test('review refuses exact revision drift after return and resubmit', () => {
  const context = fixture();
  context.source.revision = '4';
  assert.deepEqual(run('receipt.post', context, { sourceRevision: '1' }).errors, ['SOURCE_REVISION']);
});

test('review receipt PO tuple cannot bind the right line UUID under a foreign PO', () => {
  const context = fixture();
  context.po.fields.po_id = id(99);
  assert.deepEqual(run('receipt.post', context).errors, ['PO_REFERENCE']);
});

test('review every nonposting state action is blocked by an unknown attempt', () => {
  const configurations = [['po.submit', 'draft'], ['po.return', 'pending'], ['po.publish', 'pending'], ['po.cancel', 'draft'], ['po.close', 'open'], ['receipt.submit', 'draft'], ['receipt.return', 'pending'], ['receipt.cancel', 'pending'], ['issue.submit', 'draft'], ['issue.return', 'pending'], ['issue.cancel', 'pending']];
  for (const [action, state] of configurations) {
    const context = fixture(action.startsWith('issue') ? 'issue' : 'receipt', state);
    if (action.startsWith('po')) { context.source = context.po; context.source.fields.po_state = state; }
    context.unresolvedAttempt = true;
    const who = action.endsWith('submit') || action === 'po.cancel' ? { code: 'maker', roles: ['purchase_maker', 'warehouse_maker'] } : principal;
    assert.deepEqual(run(action, context, { reason: 'Reason' }, who).errors, ['UNRESOLVED_ATTEMPT'], action);
  }
});

test('review historical retry checks movement cardinality and all immutable columns', () => {
  for (const field of ['source_line_id', 'product_id', 'lot_key', 'product_code_snap', 'product_name_snap', 'unit_snap', 'stock_delta', 'po_id', 'po_line_id', 'po_received_delta']) {
    const { context } = posted();
    const row = context.existingPosting.fields.movements[0].value;
    row[field] = field.endsWith('_id') ? id(99) : field === 'lot_key' ? 'f'.repeat(64) : field.endsWith('delta') ? '0' : 'tampered';
    assert.equal(run('receipt.post', context).status, 'refused', field);
  }
});

test('review known posting evidence prevents return to editable draft', () => {
  for (const type of ['receipt', 'issue']) {
    const { context } = posted(type);
    context.source.fields.business_state = 'pending';
    assert.equal(run(`${type}.return`, context).status, 'refused', type);
  }
});

test('review modified ledger revision cannot be accepted as immutable original evidence', () => {
  const { context, payload } = posted();
  context.originalPost = context.existingPosting;
  context.originalPost.revision = '2';
  context.originalPayload = payload;
  context.existingPosting = null;
  assert.equal(run('receipt.reverse', context, { reason: 'Correction', businessDate: '2026-11-15' }).status, 'refused');
});

test('review malformed record shapes fail with fixed errors and zero writes', () => {
  const changes = [
    (context) => { context.source.fields.lines[0].id = undefined; },
    (context) => { context.source.fields.lines[0].value = null; },
    (context) => { context.source.fields.lines[0].value.qty = 'Infinity'; },
    (context) => { context.source.fields.lines[0].value.qty = '1e-3'; },
    (context) => { context.source.fields.lines[0].value.qty = '-0'; },
    (context) => { context.source.fields.lines[0].value.qty = '0.010'; },
    (context) => { context.source.fields.lines[0].value.qty = '\uD800'; },
    (context) => { context.source.fields.secret = 'MUST_NOT_ESCAPE'; },
    (context) => { context.source.revision = '9007199254740992'; },
    (context) => { context.po.fields.po_lines[0].value.remaining_qty = '9.9999'; },
    (context) => { context.lots[0].fields.issue_reversed_total = '1'; },
  ];
  for (const change of changes) {
    const context = fixture();
    change(context);
    const result = run('receipt.post', context);
    assert.equal(result.status, 'refused');
    assert.deepEqual(result.writes, []);
    assert.match(result.errors[0], /^[A-Z_]+$/);
    assert.equal(JSON.stringify(result).includes('MUST_NOT_ESCAPE'), false);
  }
});

test('review rejects an issue ledger carrying PO facts on retry and reversal', () => {
  for (const reverse of [false, true]) {
    const { context, payload } = posted('issue');
    context.existingPosting.fields.movements[0].value.po_id = id(2);
    if (reverse) {
      context.originalPost = context.existingPosting;
      context.originalPayload = payload;
      context.existingPosting = null;
    }
    assert.deepEqual(run(reverse ? 'issue.reverse' : 'issue.post', context, reverse ? { reason: 'Correction', businessDate: '2026-11-15' } : {}).errors, ['POSTING_EVIDENCE']);
  }
});
