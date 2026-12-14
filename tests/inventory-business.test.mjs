import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { planInventoryAction } from '../tools/inventory-business.mjs';
import { inventoryOperations } from '../tools/inventory-profile.mjs';

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const key = (product, lot) => createHash('sha256').update(JSON.stringify(['main', product, lot])).digest('hex');
const time = '2026-11-14T01:02:03Z';
const actor = (code, ...roles) => ({ code, roles });
const maker = actor('maker', 'purchase_maker', 'warehouse_maker');
const confirmer = actor('confirmer', 'purchase_confirmer', 'warehouse_confirmer');
const supervisor = actor('supervisor', 'inventory_supervisor');
const record = (id, fields, revision = '1') => ({ id, revision, fields });
const product = () => record('product-1', { product_id: uuid(1), product_code: 'P1', product_name: 'Product 1', base_unit: 'piece', product_state: 'active', note: null });
const snap = { product_id: uuid(1), product_code_snap: 'P1', product_name_snap: 'Product 1', unit_snap: 'piece' };
const po = (state = 'open') => record('po-1', { po_id: uuid(2), po_no: 'PO1', order_date: '2026-11-14', supplier_label: 'Supplier', maker: 'maker', po_state: state, po_lines: [{ id: 'po-row-1', value: { line_id: uuid(3), ...snap, ordered_qty: '10', net_received_qty: '0', remaining_qty: '10', expected_date: null } }] });
const line = (n, qty, lot = 'L1') => ({ id: `row-${n}`, value: { line_id: uuid(n), ...snap, lot_code: lot, lot_key: key(uuid(1), lot), qty, po_line_id: uuid(3), supplier_lot_label: null } });
function document(type, state = 'pending', n = 4, lines = [line(5, '2')]) {
  return record(`${type}-${n}`, { document_id: uuid(n), document_no: `${type}-${n}`, business_date: '2026-11-14', business_state: state, maker: 'maker', note: null, ...(type === 'receipt' ? { po_id: uuid(2), po_no_snap: 'PO1' } : { recipient: 'Recipient', purpose: 'Use' }), lines: lines.map((row) => ({ id: row.id, value: type === 'receipt' ? row.value : Object.fromEntries(Object.entries(row.value).filter(([name]) => !['po_line_id', 'supplier_lot_label'].includes(name))) })) });
}
const context = (source, overrides = {}) => ({ source, products: [product()], po: po(), lots: [], existingPosting: null, originalPost: null, originalPayload: null, unresolvedAttempt: false, ...overrides });
const command = (action, source, extra = {}) => ({ action, sourceRevision: source.revision, confirmedAt: time, ...extra });
function run(action, ctx, principal = confirmer, extra = {}) {
  return planInventoryAction(command(action, ctx.source, extra), principal, ctx);
}
function planned(result) {
  assert.equal(result.status, 'planned', JSON.stringify(result.errors));
  assert.deepEqual(result.errors, []);
  const updates = result.writes.filter((write) => write.kind === 'update');
  assert.equal(new Set(updates.map((write) => `${write.role}/${write.id}`)).size, updates.length);
  for (const update of updates) assert.match(update.revision, /^[1-9][0-9]*$/);
  return result;
}
function apply(result, ctx) {
  planned(result);
  const next = structuredClone(ctx);
  for (const write of result.writes) {
    let target;
    if (write.role === 'lot_balances') {
      target = next.lots.find((entry) => entry.id === write.id);
      if (!target) { target = record(`lot-${next.lots.length + 1}`, {}); next.lots.push(target); }
    } else if (write.role === 'inventory_postings') {
      next.existingPosting = record(`posting-${result.operationKey}`, { ...write.fields, movements: write.fields.movements.map((row, i) => ({ id: `movement-${i}`, value: row.value })) });
      continue;
    } else target = write.role === 'purchase_orders' && next.source.fields.po_id !== undefined && next.source.fields.document_id === undefined ? next.source : write.role === 'purchase_orders' ? next.po : next.source;
    Object.assign(target.fields, structuredClone(write.fields));
    target.revision = String(Number(target.revision) + 1);
  }
  return next;
}
function posted(type = 'receipt') {
  const initial = context(document(type), { lots: type === 'issue' ? [lot('10')] : [] });
  const result = planned(run(`${type}.post`, initial));
  return { result, ctx: apply(result, initial) };
}
function lot(qty, lotCode = 'L1') {
  return record(`lot-${lotCode}`, { lot_key: key(uuid(1), lotCode), warehouse_id: 'main', product_id: uuid(1), lot_code: lotCode, product_code_snap: 'P1', unit_snap: 'piece', received_total: qty, issued_total: '0', receipt_reversed_total: '0', issue_reversed_total: '0', on_hand_qty: qty });
}
function reverseContext(type = 'receipt') {
  const { result, ctx } = posted(type);
  return { ...ctx, originalPost: ctx.existingPosting, originalPayload: result.payload, existingPosting: null };
}
const reverseExtra = { reason: 'Correction', businessDate: '2026-11-15' };

for (const action of Object.keys(inventoryOperations)) test(`plans complete ${action}`, () => {
  const [type, verb] = action.split('.');
  let ctx;
  let principal = verb === 'submit' || verb === 'cancel' ? maker : confirmer;
  let extra = {};
  if (type === 'po') {
    ctx = context(po(verb === 'submit' || verb === 'cancel' ? 'draft' : verb === 'close' ? 'open' : 'pending'));
    if (verb === 'close') extra.reason = 'Order complete';
  } else if (verb === 'reverse') { ctx = reverseContext(type); principal = supervisor; extra = reverseExtra; }
  else ctx = context(document(type, verb === 'submit' || verb === 'cancel' ? 'draft' : 'pending'), { lots: type === 'issue' ? [lot('10')] : [] });
  const before = structuredClone(ctx);
  const result = planned(run(action, ctx, principal, extra));
  assert.deepEqual(ctx, before, 'planner leaves inputs unchanged');
  assert.equal(result.audit.to, inventoryOperations[action].to);
  assert.equal(result.audit.actor, principal.code);
  assert.equal(result.audit.time, time);
  if (verb === 'post' || verb === 'reverse') {
    assert.equal(result.writes.filter((write) => write.role === 'inventory_postings').length, 1);
    assert.equal(result.payloadHash.length, 64);
    assert.ok(result.writes.find((write) => write.role === 'inventory_postings').fields.movements.every((row) => row.id === undefined));
  }
});

test('10 ordered, 6 plus 4 received, 7 issued, whole reversals preserve exact balances', () => {
  let ctx = context(document('receipt', 'pending', 10, [line(11, '2', 'L1'), line(12, '4', 'L2')]));
  const first = planned(run('receipt.post', ctx));
  ctx = apply(first, ctx);
  assert.equal(ctx.po.fields.po_state, 'open');
  assert.equal(ctx.po.fields.po_lines[0].value.net_received_qty, '6');
  assert.equal(ctx.po.fields.po_lines[0].id, 'po-row-1');
  ctx = { ...ctx, source: document('receipt', 'pending', 13, [line(14, '4', 'L1')]), existingPosting: null };
  const second = planned(run('receipt.post', ctx));
  ctx = apply(second, ctx);
  assert.equal(ctx.po.fields.po_state, 'received');
  assert.equal(ctx.po.fields.po_lines[0].value.remaining_qty, '0');
  ctx = { ...ctx, source: document('issue', 'pending', 15, [line(16, '5', 'L1'), line(17, '2', 'L2')]), existingPosting: null };
  const issue = planned(run('issue.post', ctx));
  ctx = apply(issue, ctx);
  assert.deepEqual(ctx.lots.map((entry) => entry.fields.on_hand_qty), ['1', '2']);
  ctx = { ...ctx, originalPost: ctx.existingPosting, originalPayload: issue.payload, existingPosting: null };
  const reversal = planned(run('issue.reverse', ctx, supervisor, reverseExtra));
  assert.equal(reversal.writes.some((write) => write.role === 'purchase_orders'), false);
  ctx = apply(reversal, ctx);
  assert.deepEqual(ctx.lots.map((entry) => entry.fields.on_hand_qty), ['6', '4']);
});

test('all related records and revisions share one plan', () => {
  const ctx = context(document('receipt', 'pending', 4, [line(5, '1'), line(6, '2')]));
  const result = planned(run('receipt.post', ctx));
  assert.deepEqual(result.writes.map((write) => write.role), ['lot_balances', 'purchase_orders', 'inventory_postings', 'receipts']);
  assert.equal(result.writes[0].fields.on_hand_qty, '3');
  assert.equal(result.writes[1].fields.po_lines[0].value.net_received_qty, '3');
  assert.equal(result.writes[1].fields.po_lines[0].id, 'po-row-1');
});

test('aggregated overreceipt and overissue are rejected before writes', () => {
  const receipt = context(document('receipt', 'pending', 4, [line(5, '6'), line(6, '6')]));
  const issue = context(document('issue', 'pending', 4, [line(5, '6'), line(6, '6')]), { lots: [lot('10')] });
  for (const [action, ctx, error] of [['receipt.post', receipt, 'PO_QUANTITY'], ['issue.post', issue, 'INSUFFICIENT_STOCK']]) {
    const result = run(action, ctx);
    assert.deepEqual(result.errors, [error]);
    assert.deepEqual(result.writes, []);
  }
});

test('precision stays exact and rejects noncanonical or unbounded quantities', () => {
  const ctx = context(document('receipt', 'pending', 4, [line(5, '0.001'), line(6, '0.002')]));
  assert.equal(planned(run('receipt.post', ctx)).writes[0].fields.on_hand_qty, '0.003');
  for (const invalid of ['0', '1.000', '0.0001', '1e3', '-1', '1000000000', 1, '01', '-0', 'NaN']) {
    const altered = structuredClone(ctx);
    altered.source.fields.lines[0].value.qty = invalid;
    assert.equal(run('receipt.post', altered).status, 'refused', String(invalid));
  }
  const overflow = context(document('receipt', 'pending', 4, [line(5, '999999999.999'), line(6, '0.001')]));
  assert.deepEqual(run('receipt.post', overflow).errors, ['QUANTITY_BOUND']);
});

test('bounds cover document rows and distinct lots', () => {
  for (const count of [0, 21]) {
    const ctx = context(document('receipt', 'pending', 4, Array.from({ length: count }, (_, i) => line(100 + i, '1'))));
    assert.equal(run('receipt.post', ctx).status, 'refused');
  }
  const ctx = context(document('receipt', 'pending', 4, Array.from({ length: 11 }, (_, i) => line(100 + i, '0.001', `L${i}`))));
  assert.deepEqual(run('receipt.post', ctx).errors, ['LOT_BOUND']);
});

test('roles, maker ownership and state dependent cancel are enforced', () => {
  const ctx = context(document('receipt'));
  assert.deepEqual(run('receipt.post', ctx, actor('maker', 'warehouse_confirmer')).errors, ['MAKER_SEPARATION']);
  assert.deepEqual(run('receipt.post', ctx, actor('other', 'inventory_supervisor')).errors, ['ROLE']);
  const draft = context(document('issue', 'draft'));
  assert.deepEqual(run('issue.submit', draft, actor('other', 'warehouse_maker')).errors, ['MAKER_OWNERSHIP']);
  planned(run('receipt.cancel', ctx, confirmer));
  assert.deepEqual(run('receipt.cancel', ctx, maker).errors, ['ROLE']);
  const poCtx = context(po('pending'));
  assert.deepEqual(run('po.cancel', poCtx, actor('other', 'purchase_maker')).errors, ['MAKER_OWNERSHIP']);
});

test('UUIDs, row identities, tuple membership, snapshots and component collisions fail closed', () => {
  const cases = [
    (ctx) => { ctx.source.fields.document_id = ctx.source.fields.document_id.toUpperCase().replace('4000', 'ABCD'); },
    (ctx) => { ctx.source.fields.lines.push(structuredClone(ctx.source.fields.lines[0])); },
    (ctx) => { ctx.source.fields.po_id = uuid(99); },
    (ctx) => { ctx.source.fields.lines[0].value.po_line_id = uuid(99); },
    (ctx) => { ctx.source.fields.lines[0].value.product_id = uuid(99); },
    (ctx) => { ctx.source.fields.lines[0].value.product_name_snap = 'Wrong'; },
    (ctx) => { ctx.source.fields.lines[0].value.lot_key = 'a'.repeat(64); },
    (ctx) => { ctx.lots = [lot('10')]; ctx.lots[0].fields.lot_code = 'OTHER'; },
  ];
  for (const change of cases) {
    const ctx = context(document('receipt'));
    change(ctx);
    assert.equal(run('receipt.post', ctx).status, 'refused');
  }
});

test('required submit facts and active products at publication', () => {
  for (const role of ['receipt', 'issue']) {
    const ctx = context(document(role, 'draft'));
    delete ctx.source.fields.lines[0].value.unit_snap;
    assert.deepEqual(run(`${role}.submit`, ctx, maker).errors, ['STAGE_REQUIRED']);
  }
  const ctx = context(po('pending'));
  ctx.products[0].fields.product_state = 'inactive';
  assert.deepEqual(run('po.publish', ctx).errors, ['PRODUCT_INACTIVE']);
});

test('unresolved attempts, old revisions, no repost and invalid calendars refuse changes', () => {
  const ctx = context(document('receipt'));
  assert.deepEqual(run('receipt.post', { ...ctx, unresolvedAttempt: true }).errors, ['UNRESOLVED_ATTEMPT']);
  assert.deepEqual(run('receipt.return', { ...ctx, unresolvedAttempt: true }).errors, ['UNRESOLVED_ATTEMPT']);
  assert.deepEqual(run('receipt.post', ctx, confirmer, { sourceRevision: '2' }).errors, ['SOURCE_REVISION']);
  assert.deepEqual(run('receipt.post', posted().ctx).status, 'already-applied');
  const completed = posted().ctx;
  completed.existingPosting = null;
  assert.deepEqual(run('receipt.post', completed).errors, ['SOURCE_STATE']);
  const invalid = context(document('receipt'));
  invalid.source.fields.business_date = '2026-02-30';
  assert.deepEqual(run('receipt.post', invalid).errors, ['DATE']);
});

test('matching retry uses ledger and source evidence before source revision/state gate', () => {
  const { ctx } = posted();
  const originalCommand = { action: 'receipt.post', sourceRevision: '1', confirmedAt: time };
  const result = planInventoryAction(originalCommand, confirmer, { ...ctx, unresolvedAttempt: true });
  assert.equal(result.status, 'already-applied');
  assert.deepEqual(result.writes, []);
  const changed = structuredClone(ctx);
  changed.source.fields.lines[0].value.qty = '1';
  assert.deepEqual(run('receipt.post', changed).errors, ['IDEMPOTENCY_CONFLICT']);
  const missing = structuredClone(ctx);
  delete missing.source.fields.posting_key;
  assert.deepEqual(run('receipt.post', missing).errors, ['SOURCE_EVIDENCE']);
  const corrupt = structuredClone(ctx);
  corrupt.existingPosting.fields.movements[0].value.stock_delta = '1';
  assert.deepEqual(run('receipt.post', corrupt).errors, ['POSTING_EVIDENCE']);
});

test('receipt reversal preserves closed PO and copies original immutable facts', () => {
  const ctx = reverseContext();
  ctx.po.fields.po_state = 'closed';
  ctx.products[0].fields.product_name = 'Renamed';
  ctx.source.fields.lines[0].value.product_name_snap = 'Current source changed';
  const result = planned(run('receipt.reverse', ctx, supervisor, reverseExtra));
  assert.equal(result.payload.source.lines[0].product_name_snap, 'Product 1');
  assert.equal(result.writes.find((write) => write.role === 'purchase_orders').fields.po_state, 'closed');
  assert.equal(result.writes.find((write) => write.role === 'inventory_postings').fields.movements[0].value.stock_delta, '-2');
  assert.equal(result.writes.find((write) => write.role === 'purchase_orders').fields.po_lines[0].value.remaining_qty, '10');
});

test('reversal rejects missing, partial, foreign and tampered original evidence', () => {
  const changes = [
    (ctx) => { ctx.originalPost = null; },
    (ctx) => { ctx.originalPost.fields.movements[0].value.stock_delta = '1'; },
    (ctx) => { ctx.originalPayload.source.lines[0].qty = '1'; },
    (ctx) => { ctx.originalPayload.source_id = uuid(99); },
    (ctx) => { ctx.originalPost.fields.movements.push({ id: 'extra', value: { ...ctx.originalPost.fields.movements[0].value, source_line_id: uuid(99) } }); },
    (ctx) => { ctx.originalPayload.action = 'reverse'; },
    (ctx) => { ctx.originalPost.fields.movements[0].value.po_line_id = uuid(99); },
    (ctx) => { ctx.lots[0].fields.issued_total = '1'; ctx.lots[0].fields.on_hand_qty = '1'; },
  ];
  for (const change of changes) {
    const ctx = reverseContext();
    change(ctx);
    assert.equal(run('receipt.reverse', ctx, supervisor, reverseExtra).status, 'refused');
  }
});

test('reverse retry and historical post retry require partner proof', () => {
  let ctx = reverseContext();
  const originalPost = ctx.originalPost;
  const result = planned(run('receipt.reverse', ctx, supervisor, reverseExtra));
  ctx = apply(result, ctx);
  assert.equal(run('receipt.reverse', ctx, supervisor, { ...reverseExtra, sourceRevision: '1' }).status, 'already-applied');
  const historical = { ...ctx, existingPosting: originalPost };
  assert.equal(run('receipt.post', historical, confirmer, { sourceRevision: '1' }).status, 'already-applied');
  delete historical.source.fields.reversed_by;
  assert.deepEqual(run('receipt.post', historical).errors, ['SOURCE_EVIDENCE']);
});

test('untrusted values produce only fixed errors and never escape', () => {
  for (const invalid of [null, {}, { action: 'UNKNOWN' }, { action: '<script>' }]) {
    const result = planInventoryAction(invalid, null, null);
    assert.deepEqual(result.errors, ['INVALID_INPUT']);
    assert.equal(result.action, null);
    assert.deepEqual(result.writes, []);
  }
});

test('PO aggregation spans different lots and preserves all native PO rows', () => {
  const ctx = context(document('receipt', 'pending', 4, [line(5, '6', 'L1'), line(6, '6', 'L2')]));
  assert.deepEqual(run('receipt.post', ctx).errors, ['PO_QUANTITY']);
  ctx.source.fields.lines[0].value.qty = '1';
  ctx.source.fields.lines[1].value.qty = '2';
  ctx.po.fields.po_lines.push({ id: 'untouched-native-id', value: { ...ctx.po.fields.po_lines[0].value, line_id: uuid(99) } });
  const result = planned(run('receipt.post', ctx));
  const rows = result.writes.find((write) => write.role === 'purchase_orders').fields.po_lines;
  assert.deepEqual(rows.map((row) => row.id), ['po-row-1', 'untouched-native-id']);
  assert.deepEqual(rows.map((row) => row.value.net_received_qty), ['3', '0']);
});

test('counter inconsistencies and cumulative bounds stop the whole transaction', () => {
  const ctx = context(document('receipt'), { lots: [lot('2')] });
  ctx.lots[0].fields.on_hand_qty = '1';
  assert.deepEqual(run('receipt.post', ctx).errors, ['LOT_COUNTERS']);
  const overflow = context(document('receipt'), { lots: [lot('999999999.999')] });
  assert.deepEqual(run('receipt.post', overflow).errors, ['QUANTITY_BOUND']);
  const poMismatch = context(document('receipt'));
  poMismatch.po.fields.po_lines[0].value.remaining_qty = '9';
  assert.deepEqual(run('receipt.post', poMismatch).errors, ['PO_COUNTERS']);
});

test('original maker and revision are part of reversal evidence', () => {
  const changedMaker = reverseContext();
  changedMaker.source.fields.maker = 'foreign-maker';
  assert.deepEqual(run('receipt.reverse', changedMaker, supervisor, reverseExtra).errors, ['ORIGINAL_PAYLOAD']);
  const impossibleRevision = reverseContext();
  impossibleRevision.originalPost.fields.source_revision = impossibleRevision.source.revision;
  assert.deepEqual(run('receipt.reverse', impossibleRevision, supervisor, reverseExtra).errors, ['POSTING_EVIDENCE']);
});

test('known stock evidence prevents every transition back through editable document states', () => {
  for (const type of ['receipt', 'issue']) {
    for (const [action, state, who] of [['submit', 'draft', maker], ['return', 'pending', confirmer], ['cancel', 'draft', maker], ['cancel', 'pending', confirmer]]) {
      const { ctx } = posted(type);
      ctx.source.fields.business_state = state;
      assert.deepEqual(run(`${type}.${action}`, ctx, who).errors, ['INTEGRITY_GAP']);
      ctx.existingPosting = null;
      assert.deepEqual(run(`${type}.${action}`, ctx, who).errors, ['INTEGRITY_GAP'], 'source markers alone retain the integrity gap');
    }
  }
});

test('PO state actions reject extraneous inventory ledger context', () => {
  const { ctx: completed, result } = posted();
  for (const [action, state, who] of [['submit', 'draft', maker], ['return', 'pending', confirmer], ['publish', 'pending', confirmer], ['cancel', 'draft', maker], ['close', 'open', confirmer]]) {
    for (const evidence of [{ existingPosting: completed.existingPosting }, { originalPost: completed.existingPosting }, { originalPayload: result.payload }]) {
      const ctx = context(po(state), evidence);
      assert.deepEqual(run(`po.${action}`, ctx, who, { reason: 'Reason' }).errors, ['INTEGRITY_GAP']);
    }
  }
});

test('append only ledger evidence must retain its creation revision', () => {
  const completed = posted();
  completed.ctx.existingPosting.revision = '2';
  assert.deepEqual(run('receipt.post', completed.ctx).errors, ['POSTING_EVIDENCE']);
  const reversal = reverseContext();
  reversal.originalPost.revision = '2';
  assert.deepEqual(run('receipt.reverse', reversal, supervisor, reverseExtra).errors, ['POSTING_EVIDENCE']);
});
