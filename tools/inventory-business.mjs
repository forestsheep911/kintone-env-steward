import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import { inventoryApps, inventoryOperations } from './inventory-profile.mjs';
import { canonicalizeInventoryPayload } from './inventory-payload.mjs';

const schema = JSON.parse(readFileSync(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/inventory-business.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({ strict: true, allErrors: false });
ajv.addSchema(schema);
const inputValid = ajv.compile({ $ref: `${schema.$id}#/$defs/input` });
const outputValid = ajv.compile({ $ref: `${schema.$id}#/$defs/outcome` });
const MAX = 999999999999n;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const LOT = /^[A-Z0-9_-]{1,40}$/;
const HASH = /^[a-f0-9]{64}$/;
const QTY = /^(?:0|[1-9][0-9]*)(?:\.[0-9]{0,2}[1-9])?$/;
const counters = ['received_total', 'issued_total', 'receipt_reversed_total', 'issue_reversed_total'];
const snapshots = ['product_code_snap', 'product_name_snap', 'unit_snap'];
const lineFields = ['line_id', 'product_id', ...snapshots, 'lot_code', 'lot_key', 'qty'];
const failure = (code) => { throw new Error(code); };
const guard = (condition, code) => { if (!condition) failure(code); };
const text = (v) => typeof v === 'string' && v.isWellFormed() && v.trim().length > 0;
const pick = (value, names) => Object.fromEntries(names.map((name) => [name, value[name]]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const lotKey = (product, lot) => createHash('sha256').update(JSON.stringify(['main', product, lot]), 'utf8').digest('hex');
const dateValid = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(new Date(`${v}T00:00:00Z`).getTime()) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const timeValid = (v) => typeof v === 'string' && Number.isFinite(new Date(v).getTime()) && new Date(v).toISOString().replace('.000Z', 'Z') === v;
function quantity(value, signed = false) {
  guard(typeof value === 'string', 'QUANTITY');
  const negative = value.startsWith('-');
  const abs = negative ? value.slice(1) : value;
  guard(QTY.test(abs) && (!negative || (signed && abs !== '0')), 'QUANTITY');
  const [whole, fraction = ''] = abs.split('.');
  const result = BigInt(whole + fraction.padEnd(3, '0')) * (negative ? -1n : 1n);
  guard(result >= -MAX && result <= MAX, 'QUANTITY_BOUND');
  return result;
}
function decimal(value) {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const fraction = String(absolute % 1000n).padStart(3, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${absolute / 1000n}${fraction ? `.${fraction}` : ''}`;
}
function bounded(value) {
  guard(value >= 0n && value <= MAX, 'QUANTITY_BOUND');
  return value;
}
function leaf(value, spec) {
  if (value === undefined || value === null || value === '') {
    guard(!spec.required, 'REQUIRED_FIELD');
    return;
  }
  guard(typeof value === 'string' && value.isWellFormed(), 'FIELD_TYPE');
  if (spec.max_length) guard([...value].length <= spec.max_length, 'TEXT_BOUND');
  if (spec.type === 'number') {
    if (spec.scale === 0) guard(/^[1-9][0-9]*$/.test(value) && BigInt(value) <= 9007199254740991n, 'REVISION');
    else quantity(value, spec.minimum.startsWith('-'));
  }
  if (spec.type === 'enum') guard(spec.values.includes(value), 'ENUM_VALUE');
  if (spec.type === 'date') guard(dateValid(value), 'DATE');
  if (spec.type === 'datetime') guard(timeValid(value), 'TIME');
  if (spec.format === 'uuid') guard(UUID.test(value), 'UUID');
  if (spec.format === 'sha256') guard(HASH.test(value), 'HASH');
  if (spec.format === 'lot_code') guard(LOT.test(value), 'LOT_CODE');
}
function recordValid(record, role) {
  guard(BigInt(record.revision) <= 9007199254740991n, 'REVISION');
  if (role === 'inventory_postings') guard(record.revision === '1', 'POSTING_EVIDENCE');
  const definition = inventoryApps[role];
  const allowed = new Set([...Object.keys(definition.root), ...Object.keys(definition.tables)]);
  guard(Object.keys(record.fields).every((key) => allowed.has(key)), 'UNKNOWN_FIELD');
  for (const [name, spec] of Object.entries(definition.root)) leaf(record.fields[name], spec);
  for (const [name, table] of Object.entries(definition.tables)) {
    const rows = record.fields[name];
    guard(Array.isArray(rows) && rows.length >= 1 && rows.length <= 20, 'ROW_BOUND');
    const identities = new Set();
    const native = new Set();
    for (const row of rows) {
      guard(text(row.id) && !native.has(row.id), 'ROW_IDENTITY');
      native.add(row.id);
      guard(Object.keys(row.value).every((key) => Object.hasOwn(table.fields, key)), 'UNKNOWN_FIELD');
      for (const [field, spec] of Object.entries(table.fields)) leaf(row.value[field], spec);
      const identity = row.value[table.identity];
      guard(!identities.has(identity), 'ROW_IDENTITY');
      identities.add(identity);
    }
  }
}
function uniqueRecords(records, field) {
  const ids = new Set();
  const keys = new Set();
  for (const record of records) {
    guard(!ids.has(record.id) && !keys.has(record.fields[field]), 'DUPLICATE_RECORD');
    ids.add(record.id);
    keys.add(record.fields[field]);
  }
}
function stageRequired(fields, role) {
  const table = role === 'purchase_orders' ? 'po_lines' : 'lines';
  const roots = role === 'purchase_orders' ? ['order_date', 'supplier_label'] : ['business_date', ...(role === 'receipts' ? ['po_id', 'po_no_snap'] : ['recipient', 'purpose'])];
  for (const key of roots) guard(text(fields[key]), 'STAGE_REQUIRED');
  const names = role === 'purchase_orders' ? ['line_id', 'product_id', ...snapshots, 'ordered_qty'] : [...lineFields, ...(role === 'receipts' ? ['po_line_id'] : [])];
  const lots = new Set();
  for (const { value } of fields[table]) {
    for (const key of names) guard(text(value[key]), 'STAGE_REQUIRED');
    guard(quantity(value[role === 'purchase_orders' ? 'ordered_qty' : 'qty']) > 0n, 'POSITIVE_QUANTITY');
    if (role !== 'purchase_orders') {
      guard(value.lot_key === lotKey(value.product_id, value.lot_code), 'LOT_IDENTITY');
      lots.add(value.lot_key);
    }
  }
  guard(lots.size <= 10, 'LOT_BOUND');
}
function productFacts(line, products, active) {
  const product = products.find((record) => record.fields.product_id === line.product_id);
  guard(product, 'PRODUCT_REFERENCE');
  const fields = product.fields;
  guard(!active || fields.product_state === 'active', 'PRODUCT_INACTIVE');
  guard(line.product_code_snap === fields.product_code && line.product_name_snap === fields.product_name && line.unit_snap === fields.base_unit, 'PRODUCT_SNAPSHOT');
  return product;
}
function poFacts(fields, po, requireOpen) {
  guard(po && fields.po_id === po.fields.po_id && fields.po_no_snap === po.fields.po_no, 'PO_REFERENCE');
  guard(requireOpen ? ['open', 'received'].includes(po.fields.po_state) : ['open', 'received', 'closed'].includes(po.fields.po_state), 'PO_STATE');
  for (const { value } of fields.lines) {
    const target = po.fields.po_lines.find((row) => row.value.line_id === value.po_line_id)?.value;
    guard(target && target.product_id === value.product_id && snapshots.every((name) => target[name] === value[name]), 'PO_LINE_REFERENCE');
  }
}
function sourcePayload(type, fields) {
  const names = ['business_date', 'maker', 'note', ...(type === 'receipt' ? ['po_id', 'po_no_snap'] : ['recipient', 'purpose'])];
  return { ...pick({ ...fields, note: fields.note ?? null }, names), lines: fields.lines.map(({ value }) => pick({ ...value, supplier_lot_label: value.supplier_lot_label ?? null }, [...lineFields, ...(type === 'receipt' ? ['po_line_id', 'supplier_lot_label'] : [])])) };
}
function movements(payload, inverse = false) {
  const receipt = payload.source_type === 'receipt';
  const sign = (receipt ? 1n : -1n) * (inverse ? -1n : 1n);
  return payload.source.lines.map((line) => ({ source_line_id: line.line_id, product_id: line.product_id, lot_key: line.lot_key, ...pick(line, snapshots), stock_delta: decimal(quantity(line.qty) * sign), ...(receipt ? { po_id: payload.source.po_id, po_line_id: line.po_line_id, po_received_delta: decimal(quantity(line.qty) * (inverse ? -1n : 1n)) } : {}) }));
}
function ledgerFields(payload, hash, revision) {
  const inverse = payload.action === 'reverse';
  return {
    operation_key: JSON.stringify([payload.source_type, payload.source_id, payload.action]),
    posting_kind: `${payload.source_type}${inverse ? '_reversal' : ''}`, source_type: payload.source_type,
    source_id: payload.source_id, source_no_snap: payload.source_no, source_revision: revision,
    payload_hash: hash, business_date: payload.business_date, confirmed_at: payload.confirmed_at, confirmed_by: payload.actor,
    ...(inverse ? { reverses_key: payload.original_posting_key, reversal_reason: payload.reason } : {}),
    movements: movements(payload, inverse).map((value) => ({ value })),
  };
}
function ledgerMatches(record, payload, hash) {
  const expected = ledgerFields(payload, hash, record.fields.source_revision);
  const actual = record.fields;
  for (const [key, value] of Object.entries(expected)) {
    if (key !== 'movements') guard(actual[key] === value, 'POSTING_EVIDENCE');
  }
  for (const name of ['reverses_key', 'reversal_reason']) {
    if (!Object.hasOwn(expected, name)) guard(actual[name] === undefined || actual[name] === null || actual[name] === '', 'POSTING_EVIDENCE');
  }
  const rows = actual.movements.map((row) => row.value).sort((a, b) => a.source_line_id.localeCompare(b.source_line_id));
  const wanted = expected.movements.map((row) => row.value).sort((a, b) => a.source_line_id.localeCompare(b.source_line_id));
  guard(rows.length === wanted.length, 'POSTING_EVIDENCE');
  for (let i = 0; i < rows.length; i++) {
    for (const [key, value] of Object.entries(wanted[i])) guard(rows[i][key] === value, 'POSTING_EVIDENCE');
    if (payload.source_type === 'issue') for (const key of ['po_id', 'po_line_id', 'po_received_delta']) guard(rows[i][key] === undefined || rows[i][key] === null || rows[i][key] === '', 'POSTING_EVIDENCE');
  }
}
function originalEvidence(type, source, context) {
  guard(context.originalPost && context.originalPayload, 'ORIGINAL_REQUIRED');
  const payload = context.originalPayload;
  const canonical = canonicalizeInventoryPayload(payload);
  guard(canonical.errors.length === 0 && payload.action === 'post' && payload.source_type === type && payload.source_id === source.document_id && payload.source_no === source.document_no && payload.source.maker === source.maker && payload.actor !== source.maker, 'ORIGINAL_PAYLOAD');
  ledgerMatches(context.originalPost, payload, canonical.sha256);
  guard(source.posting_key === context.originalPost.fields.operation_key && source.confirmed_by === payload.actor && source.confirmed_at === payload.confirmed_at, 'SOURCE_EVIDENCE');
  return payload;
}
function partnerEvidence(source, payload, key) {
  guard(source.posting_key === JSON.stringify([payload.source_type, payload.source_id, 'post']), 'SOURCE_EVIDENCE');
  if (payload.action === 'post') {
    guard(['posted', 'reversed'].includes(source.business_state) && source.confirmed_by === payload.actor && source.confirmed_at === payload.confirmed_at, 'SOURCE_EVIDENCE');
    if (source.business_state === 'reversed') guard(source.reversal_key === JSON.stringify([payload.source_type, payload.source_id, 'reverse']) && text(source.reversed_by) && timeValid(source.reversed_at) && text(source.reversal_reason), 'SOURCE_EVIDENCE');
  } else guard(source.business_state === 'reversed' && source.reversal_key === key && source.reversed_by === payload.actor && source.reversed_at === payload.confirmed_at && source.reversal_reason === payload.reason, 'SOURCE_EVIDENCE');
}
function stockWrites(payload, context, read) {
  const receipt = payload.source_type === 'receipt';
  const inverse = payload.action === 'reverse';
  const counter = receipt ? (inverse ? 'receipt_reversed_total' : 'received_total') : (inverse ? 'issue_reversed_total' : 'issued_total');
  const groups = new Map();
  const poGroups = new Map();
  for (const line of payload.source.lines) {
    const prior = groups.get(line.lot_key);
    const amount = bounded((prior?.amount ?? 0n) + quantity(line.qty));
    guard(!prior || prior.line.product_id === line.product_id && prior.line.lot_code === line.lot_code && prior.line.product_code_snap === line.product_code_snap && prior.line.unit_snap === line.unit_snap, 'LOT_IDENTITY');
    groups.set(line.lot_key, { line, amount });
    if (receipt) {
      const key = JSON.stringify([payload.source.po_id, line.po_line_id]);
      poGroups.set(key, bounded((poGroups.get(key) ?? 0n) + quantity(line.qty)));
    }
  }
  const writes = [];
  for (const [key, { line, amount }] of groups) {
    const existing = context.lots.find((record) => record.fields.lot_key === key);
    guard(existing || receipt && !inverse, 'LOT_REQUIRED');
    let fields;
    if (existing) {
      read('lot_balances', existing);
      fields = { ...existing.fields };
      guard(fields.warehouse_id === 'main' && fields.product_id === line.product_id && fields.lot_code === line.lot_code && fields.product_code_snap === line.product_code_snap && fields.unit_snap === line.unit_snap, 'LOT_IDENTITY');
    } else fields = { lot_key: key, warehouse_id: 'main', product_id: line.product_id, lot_code: line.lot_code, product_code_snap: line.product_code_snap, unit_snap: line.unit_snap, ...Object.fromEntries(counters.map((name) => [name, '0'])), on_hand_qty: '0' };
    const totals = Object.fromEntries(counters.map((name) => [name, quantity(fields[name])]));
    guard(totals.receipt_reversed_total <= totals.received_total && totals.issue_reversed_total <= totals.issued_total, 'LOT_COUNTERS');
    const before = totals.received_total - totals.receipt_reversed_total - totals.issued_total + totals.issue_reversed_total;
    guard(before >= 0n && before <= MAX && before === quantity(fields.on_hand_qty), 'LOT_COUNTERS');
    totals[counter] = bounded(totals[counter] + amount);
    guard(totals.receipt_reversed_total <= totals.received_total && totals.issue_reversed_total <= totals.issued_total, 'LOT_COUNTERS');
    const after = totals.received_total - totals.receipt_reversed_total - totals.issued_total + totals.issue_reversed_total;
    guard(after >= 0n, 'INSUFFICIENT_STOCK');
    bounded(after);
    fields[counter] = decimal(totals[counter]);
    fields.on_hand_qty = decimal(after);
    writes.push({ kind: existing ? 'update' : 'create', role: 'lot_balances', ...(existing ? { id: existing.id, revision: existing.revision } : {}), fields });
  }
  if (receipt) {
    const po = context.po;
    poFacts({ ...payload.source, lines: payload.source.lines.map((value) => ({ value })) }, po, !inverse);
    read('purchase_orders', po);
    const rows = po.fields.po_lines.map(({ id, value }) => {
      const ordered = quantity(value.ordered_qty);
      const before = quantity(value.net_received_qty);
      guard(before <= ordered && quantity(value.remaining_qty) === ordered - before, 'PO_COUNTERS');
      const amount = poGroups.get(JSON.stringify([po.fields.po_id, value.line_id])) ?? 0n;
      const after = before + amount * (inverse ? -1n : 1n);
      guard(after >= 0n && after <= ordered && after <= MAX, 'PO_QUANTITY');
      return { id, value: { ...value, net_received_qty: decimal(after), remaining_qty: decimal(ordered - after) } };
    });
    const state = po.fields.po_state === 'closed' ? 'closed' : rows.every(({ value }) => value.remaining_qty === '0') ? 'received' : 'open';
    writes.push({ kind: 'update', role: 'purchase_orders', id: po.id, revision: po.revision, fields: { po_state: state, po_lines: rows } });
  }
  return writes;
}

const CODES = new Set(['INVALID_INPUT', 'INVALID_OUTCOME', 'QUANTITY', 'QUANTITY_BOUND', 'REQUIRED_FIELD', 'FIELD_TYPE', 'TEXT_BOUND', 'REVISION', 'ENUM_VALUE', 'DATE', 'TIME', 'UUID', 'HASH', 'LOT_CODE', 'UNKNOWN_FIELD', 'ROW_BOUND', 'ROW_IDENTITY', 'DUPLICATE_RECORD', 'STAGE_REQUIRED', 'POSITIVE_QUANTITY', 'LOT_IDENTITY', 'LOT_BOUND', 'PRODUCT_REFERENCE', 'PRODUCT_INACTIVE', 'PRODUCT_SNAPSHOT', 'PO_REFERENCE', 'PO_STATE', 'PO_LINE_REFERENCE', 'POSTING_EVIDENCE', 'ORIGINAL_REQUIRED', 'ORIGINAL_PAYLOAD', 'SOURCE_EVIDENCE', 'LOT_REQUIRED', 'LOT_COUNTERS', 'INSUFFICIENT_STOCK', 'PO_COUNTERS', 'PO_QUANTITY', 'ROLE', 'MAKER_SEPARATION', 'MAKER_OWNERSHIP', 'SOURCE_REVISION', 'SOURCE_STATE', 'UNRESOLVED_ATTEMPT', 'REASON_REQUIRED', 'PAYLOAD', 'IDEMPOTENCY_CONFLICT', 'SOURCE_ALREADY_POSTED', 'INTEGRITY_GAP']);

export function planInventoryAction(command, principal, context) {
  const refused = (error) => ({ status: 'refused', action: typeof command?.action === 'string' && Object.hasOwn(inventoryOperations, command.action) ? command.action : null, readSet: [], writes: [], audit: null, errors: [error] });
  try {
    guard(inputValid({ command, principal, context }), 'INVALID_INPUT');
    const operation = inventoryOperations[command.action];
    const [type, action] = command.action.split('.');
    const role = operation.app;
    recordValid(context.source, role);
    for (const product of context.products) recordValid(product, 'products');
    for (const lot of context.lots) recordValid(lot, 'lot_balances');
    if (context.po) recordValid(context.po, 'purchase_orders');
    if (context.existingPosting) recordValid(context.existingPosting, 'inventory_postings');
    if (context.originalPost) recordValid(context.originalPost, 'inventory_postings');
    uniqueRecords(context.products, 'product_id');
    uniqueRecords(context.lots, 'lot_key');
    const source = context.source.fields;
    const stateField = type === 'po' ? 'po_state' : 'business_state';
    const state = source[stateField];
    if (!operation.posting) {
      const ledgerContext = context.existingPosting || context.originalPost || context.originalPayload;
      const postedMarkers = ['posting_key', 'confirmed_by', 'confirmed_at', 'reversal_key', 'reversed_by', 'reversed_at', 'reversal_reason'];
      guard(!ledgerContext && (type === 'po' || postedMarkers.every((field) => source[field] === undefined || source[field] === null || source[field] === '')), 'INTEGRITY_GAP');
    }
    guard(text(principal.code) && timeValid(command.confirmedAt), 'TIME');
    guard(BigInt(command.sourceRevision) <= 9007199254740991n, 'REVISION');
    const reason = command.reason ?? null;
    if (reason !== null) guard(reason.isWellFormed(), 'FIELD_TYPE');
    const actorRule = operation.actors_by_state?.[state] ?? operation;
    guard(principal.roles.includes(actorRule.actor), 'ROLE');
    if (actorRule.maker_separation) guard(principal.code !== source.maker, 'MAKER_SEPARATION');
    if (actorRule.actor.endsWith('_maker')) guard(principal.code === source.maker, 'MAKER_OWNERSHIP');
    const readSet = [];
    const read = (recordRole, record) => {
      if (!readSet.some((entry) => entry.role === recordRole && entry.id === record.id)) readSet.push({ role: recordRole, id: record.id, revision: record.revision });
    };
    read(role, context.source);
    let payload;
    let canonical;
    let operationKey;
    if (operation.posting) {
      if (action === 'reverse') {
        guard(text(reason) && dateValid(command.businessDate), 'REASON_REQUIRED');
        const original = originalEvidence(type, source, context);
        guard(BigInt(context.originalPost.fields.source_revision) < BigInt(context.source.revision), 'POSTING_EVIDENCE');
        read('inventory_postings', context.originalPost);
        payload = { ...original, action: 'reverse', business_date: command.businessDate, confirmed_at: command.confirmedAt, actor: principal.code, reason, original_posting_key: JSON.stringify([type, source.document_id, 'post']) };
      } else {
        stageRequired(source, role);
        payload = { schema_version: '0.1', source_type: type, source_id: source.document_id, source_no: source.document_no, action, business_date: source.business_date, confirmed_at: command.confirmedAt, actor: principal.code, reason: null, original_posting_key: null, source: sourcePayload(type, source) };
        guard(command.reason === undefined || command.reason === null, 'PAYLOAD');
        guard(command.businessDate === undefined || command.businessDate === source.business_date, 'PAYLOAD');
      }
      if (action === 'post') for (const line of payload.source.lines) {
        const product = context.products.find((entry) => entry.fields.product_id === line.product_id);
        guard(product && product.fields.product_code === line.product_code_snap && product.fields.base_unit === line.unit_snap, 'PRODUCT_REFERENCE');
        read('products', product);
      }
      canonical = canonicalizeInventoryPayload(payload);
      guard(canonical.errors.length === 0, 'PAYLOAD');
      payload = JSON.parse(canonical.canonical);
      operationKey = JSON.stringify([type, source.document_id, action]);
      if (context.existingPosting) {
        guard(context.existingPosting.fields.operation_key === operationKey && context.existingPosting.fields.payload_hash === canonical.sha256, 'IDEMPOTENCY_CONFLICT');
        guard(BigInt(context.existingPosting.fields.source_revision) < BigInt(context.source.revision), 'POSTING_EVIDENCE');
        ledgerMatches(context.existingPosting, payload, canonical.sha256);
        partnerEvidence(source, payload, operationKey);
        read('inventory_postings', context.existingPosting);
        return { status: 'already-applied', action: command.action, operationKey, payload, payloadHash: canonical.sha256, readSet, writes: [], audit: { actor: principal.code, from: state, to: state, time: command.confirmedAt, reason }, errors: [] };
      }
    }
    guard(!context.unresolvedAttempt, 'UNRESOLVED_ATTEMPT');
    guard(command.sourceRevision === context.source.revision, 'SOURCE_REVISION');
    guard(operation.from.includes(state), 'SOURCE_STATE');
    if (type !== 'po' && action === 'post') guard(!source.posting_key && !source.reversal_key, 'SOURCE_ALREADY_POSTED');
    if (type !== 'po' && action === 'reverse') guard(!source.reversal_key, 'SOURCE_ALREADY_POSTED');
    let writes = [];
    const changes = { [stateField]: operation.to };
    if (action === 'submit' || command.action === 'po.publish') {
      stageRequired(source, role);
      if (role === 'receipts') {
        poFacts(source, context.po, true);
        read('purchase_orders', context.po);
      } else {
        for (const { value } of source[role === 'purchase_orders' ? 'po_lines' : 'lines']) read('products', productFacts(value, context.products, command.action === 'po.publish'));
      }
      if (role === 'purchase_orders') for (const { value } of source.po_lines) guard(quantity(value.net_received_qty) === 0n && quantity(value.remaining_qty) === quantity(value.ordered_qty), 'PO_COUNTERS');
    }
    if (command.action === 'po.publish') Object.assign(changes, { approved_by: principal.code, approved_at: command.confirmedAt });
    if (command.action === 'po.close') {
      guard(text(reason), 'REASON_REQUIRED');
      for (const { value } of source.po_lines) guard(quantity(value.net_received_qty) <= quantity(value.ordered_qty) && quantity(value.remaining_qty) === quantity(value.ordered_qty) - quantity(value.net_received_qty), 'PO_COUNTERS');
      Object.assign(changes, { closed_by: principal.code, closed_at: command.confirmedAt, close_reason: reason });
    }
    if (operation.posting) {
      writes = stockWrites(payload, context, read);
      writes.push({ kind: 'create', role: 'inventory_postings', fields: ledgerFields(payload, canonical.sha256, context.source.revision) });
      Object.assign(changes, action === 'post' ? { confirmed_by: principal.code, confirmed_at: command.confirmedAt, posting_key: operationKey } : { reversed_by: principal.code, reversed_at: command.confirmedAt, reversal_key: operationKey, reversal_reason: reason });
    }
    writes.push({ kind: 'update', role, id: context.source.id, revision: context.source.revision, fields: changes });
    const result = { status: 'planned', action: command.action, ...(payload ? { operationKey, payload, payloadHash: canonical.sha256 } : {}), readSet, writes, audit: { actor: principal.code, from: state, to: operation.to, time: command.confirmedAt, reason }, errors: [] };
    guard(outputValid(result), 'INVALID_OUTCOME');
    return result;
  } catch (error) {
    return refused(error instanceof Error && CODES.has(error.message) ? error.message : 'INVALID_INPUT');
  }
}
