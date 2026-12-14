import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { inventoryApps } from '../tools/inventory-profile.mjs';
const source = readFileSync(new URL('../customizations/inventory/inventory.js', import.meta.url), 'utf8');
const context = vm.createContext({});
vm.runInContext(source, context);
const core = context.StewardInventoryCore;
const field = value => ({ value });
let sequence = 0;
const uuid = () => '11111111-1111-1111-1111-' + String(++sequence).padStart(12, '0');
function record(role) {
  const definition = inventoryApps[role];
  const make = fields => Object.fromEntries(Object.entries(fields).map(([name, spec]) => [name, field(spec.type === 'user' ? [] : '')]));
  return { ...make(definition.root), ...Object.fromEntries(Object.entries(definition.tables).map(([name, table]) => [name, field([{ value: make(table.fields) }])])) };
}
const options = fresh => ({ fresh, uuid, profile: inventoryApps, actor: { code: 'maker', name: 'Maker' }, today: '2026-11-14' });
test('exact thousandths retain decimal values without float rounding', () => {
  assert.equal(core.quantity('0.001', false), 1n);
  assert.equal(core.quantity('999999999.999', false), 999999999999n);
  assert.equal(core.sumQuantities(['0.1', '0.2']), '0.3');
  assert.equal(core.decimal(1200n), '1.2');
});
test('bad precision, quantities, signs, exponent and oversized totals are refused', () => {
  for (const value of ['0', '-1', '1.0001', '1e2', '01', '1000000000', 1, 'NaN']) assert.throws(() => core.quantity(value, false));
  assert.throws(() => core.sumQuantities(['999999999.999', '0.001']));
});
test('new document initializes maker state date UUIDs and counter defaults', () => {
  const r = core.initialize('purchase_orders', record('purchase_orders'), options(true));
  assert.equal(r.po_state.value, 'draft');
  assert.equal(r.order_date.value, '2026-11-14');
  assert.equal(r.maker.value[0].code, 'maker');
  assert.equal(r.po_lines.value[0].value.net_received_qty.value, '0');
  assert.match(r.po_no.value, /^D-/);
  assert.notEqual(r.po_id.value, r.po_lines.value[0].value.line_id.value);
});
test('copy resets document and line identities, number, actors and business state', () => {
  const r = core.initialize('receipts', record('receipts'), options(true));
  const previous = [r.document_id.value, r.lines.value[0].value.line_id.value, r.document_no.value];
  r.business_state.value = 'posted';
  r.posting_key.value = 'prior-key';
  r.confirmed_by.value = [{ code: 'old' }];
  core.initialize('receipts', r, options(true));
  assert.notEqual(r.document_id.value, previous[0]);
  assert.notEqual(r.lines.value[0].value.line_id.value, previous[1]);
  assert.notEqual(r.document_no.value, previous[2]);
  assert.equal(r.business_state.value, 'draft');
  assert.equal(r.posting_key.value, '');
  assert.equal(r.confirmed_by.value.length, 0);
});
test('adding a row initializes only missing identities and leaves existing line IDs stable', () => {
  const r = core.initialize('issues', record('issues'), options(true));
  const identity = r.document_id.value;
  const firstId = r.lines.value[0].value.line_id.value;
  r.lines.value.push(record('issues').lines.value[0]);
  core.initialize('issues', r, options(false));
  assert.equal(r.document_id.value, identity);
  assert.equal(r.lines.value[0].value.line_id.value, firstId);
  assert.notEqual(r.lines.value[1].value.line_id.value, firstId);
});
test('draft PO computes remaining while nonzero received counter refuses save', () => {
  const r = core.initialize('purchase_orders', record('purchase_orders'), options(true));
  r.po_lines.value[0].value.ordered_qty.value = '1.125';
  core.validate('purchase_orders', r, inventoryApps);
  assert.equal(r.po_lines.value[0].value.remaining_qty.value, '1.125');
  r.po_lines.value[0].value.net_received_qty.value = '0.001';
  assert.throws(() => core.validate('purchase_orders', r, inventoryApps), /非零/);
  assert.equal(r.po_lines.value[0].value.net_received_qty.value, '0.001');
});
test('duplicate line IDs, invalid batches and row limit refuse draft save', () => {
  const r = core.initialize('issues', record('issues'), options(true));
  r.lines.value.push(structuredClone(r.lines.value[0]));
  assert.throws(() => core.validate('issues', r, inventoryApps), /重复/);
  r.lines.value.pop();
  r.lines.value[0].value.lot_code.value = 'lower';
  assert.throws(() => core.validate('issues', r, inventoryApps), /批次号/);
  r.lines.value = Array.from({ length: 21 }, () => record('issues').lines.value[0]);
  assert.throws(() => core.validate('issues', r, inventoryApps), /20/);
});
test('non-draft documents and managed ledgers refuse native UI save', () => {
  for (const role of ['purchase_orders', 'receipts', 'issues']) {
    const r = core.initialize(role, record(role), options(true));
    r[role === 'purchase_orders' ? 'po_state' : 'business_state'].value = 'pending';
    assert.throws(() => core.validate(role, r, inventoryApps), /草稿/);
  }
  for (const role of ['lot_balances', 'inventory_postings']) assert.throws(() => core.validate(role, record(role), inventoryApps), /仅供查看/);
});
test('product selection uses exact identity and snapshots, rejects inactive products', () => {
  const p = record('products');
  p.product_id.value = uuid(); p.product_code.value = 'P1'; p.product_name.value = '<img onerror=bad>'; p.base_unit.value = '件'; p.product_state.value = 'active';
  const row = record('issues').lines.value[0].value;
  core.applyProduct('issues', row, p);
  assert.equal(row.product_id.value, p.product_id.value);
  assert.equal(row.product_name_snap.value, '<img onerror=bad>');
  p.product_state.value = 'inactive';
  assert.throws(() => core.applyProduct('issues', row, p), /停用/);
  assert.throws(() => core.applyProduct('receipts', row, p), /不支持/);
});
test('script uses only GET REST calls and scoped handwritten CSS', () => {
  assert.doesNotMatch(source, /innerHTML|insertAdjacentHTML|eval\(|new Function|Tailwind|tailwind/);
  assert.match(source, /'GET', \{ app: config.apps.products, query \}/);
  assert.doesNotMatch(source, /'POST'|'PUT'|'DELETE'/);
  const css = readFileSync(new URL('../customizations/inventory/inventory.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /@import|tailwind|body\s*\{|html\s*\{|\.gaia/);
  for (const line of css.split('\n').filter(line => line.includes('{') && !line.trim().startsWith('@'))) assert.match(line.trim(), /^#steward-inventory/);
});

function identityCodes() {
  return Object.fromEntries(Object.entries(inventoryApps).map(([role, definition]) => [role, {
    root: Object.fromEntries(Object.keys(definition.root).map(name => [name, name])),
    tables: Object.fromEntries(Object.entries(definition.tables).map(([name, table]) => [name, { code: name, fields: Object.fromEntries(Object.keys(table.fields).map(field => [field, field])) }])),
  }]));
}
function browser(role, initial, fieldCodes = identityCodes()) {
  const handlers = new Map();
  const host = { children: [], append(node) { this.children.push(node); } };
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.listeners = {}; this.value = ''; }
    append(...nodes) { this.children.push(...nodes); if (this.tag === 'select' && !this.value && nodes.length) this.value = nodes[0].value; }
    replaceChildren() { this.children = []; this.value = ''; }
    get options() { return this.children; }
    setAttribute() {}
    addEventListener(name, callback) { this.listeners[name] = callback; }
  }
  let active = initial;
  const requests = [];
  let responder;
  let inEvent = false;
  const appIds = Object.fromEntries(Object.keys(inventoryApps).map((name, i) => [name, i + 3]));
  const app = {
    getId: () => appIds[role], getHeaderSpaceElement: () => host,
    record: { getHeaderMenuSpaceElement: () => host, get: () => { assert.equal(inEvent, false); return { record: active }; }, set: next => { active = next.record; } },
  };
  const api = async (url, method, body) => { requests.push({ url, method, body }); return responder ? responder(body) : { records: browser.product ? [browser.product] : [] }; };
  api.url = path => path;
  const sandbox = vm.createContext({ location: { origin: 'https://dev.example' }, StewardInventoryConfig: { origin: 'https://dev.example', apps: appIds, names: Object.fromEntries(Object.keys(inventoryApps).map(name => [name, name])), profile: inventoryApps, fieldCodes }, kintone: { app, api, getLoginUser: () => ({ code: 'maker', name: 'Maker' }), events: { on: (names, callback) => names.forEach(name => handlers.set(name, callback)) } }, document: { createElement: tag => new Element(tag), getElementById: () => null }, crypto: { randomUUID: uuid }, Intl, Date });
  vm.runInContext(source, sandbox);
  return { requests, host, active: () => active, respondWith(callback) { responder = callback; }, fire(type, r = active) { inEvent = true; try { return handlers.get(type)({ type, record: r }); } finally { inEvent = false; } }, all() { const out = []; const visit = n => { out.push(n); for (const child of n.children || []) visit(child); }; visit(host); return out; } };
}
test('real event registration initializes form without calling record.get inside event and product button issues GET only', async () => {
  const initial = record('issues');
  const b = browser('issues', initial);
  const event = b.fire('app.record.create.show');
  assert.equal(event.error, undefined);
  assert.equal(initial.business_state.disabled, true);
  const elements = b.all();
  const input = elements.find(node => node.tag === 'input');
  input.value = 'P"2';
  const product = record('products');
  product.product_id.value = uuid(); product.product_code.value = 'P"2'; product.product_name.value = 'Product 2'; product.base_unit.value = 'kg'; product.product_state.value = 'active';
  browser.product = product;
  await elements.find(node => node.tag === 'button').listeners.click();
  assert.equal(b.requests.length, 1);
  assert.equal(b.requests[0].method, 'GET');
  assert.equal(b.requests[0].body.query, 'product_code = "P\\"2" limit 2');
  assert.equal(initial.lines.value[0].value.product_id.value, product.product_id.value);
  const saved = b.fire('app.record.create.submit');
  assert.equal(saved.error, undefined);
  assert.equal(b.requests.length, 1);
  browser.product = null;
});
test('UI save events block non-draft and managed records', () => {
  const r = record('purchase_orders');
  const b = browser('purchase_orders', r);
  b.fire('app.record.create.show');
  r.po_state.value = 'open';
  assert.match(b.fire('app.record.edit.submit').error, /草稿/);
  const ledger = browser('lot_balances', record('lot_balances'));
  assert.match(ledger.fire('app.record.create.submit').error, /仅供查看/);
});
test('code limit counts Unicode codepoints and native delete handlers refuse deletion', () => {
  const r = core.initialize('products', record('products'), options(true));
  r.product_code.value = '🎁'.repeat(64);
  assert.doesNotThrow(() => core.validate('products', r, inventoryApps));
  r.product_code.value += '🎁';
  assert.throws(() => core.validate('products', r, inventoryApps), /64/);
  const b = browser('products', r);
  assert.match(b.fire('app.record.detail.delete.submit').error, /删除/);
  assert.match(b.fire('app.record.index.delete.submit').error, /删除/);
});
test('table change refreshes product row selector from event record', () => {
  const r = record('issues');
  const b = browser('issues', r);
  b.fire('app.record.create.show');
  r.lines.value.push(record('issues').lines.value[0]);
  b.fire('app.record.create.change.lines');
  const selectors = b.all().filter(node => node.tag === 'select');
  assert.equal(selectors.at(-1).options.length, 2);
});

test('obsolete product response cannot overwrite a newer selection after header refresh', async () => {
  const r = record('issues');
  const b = browser('issues', r);
  const pending = [];
  b.respondWith(() => new Promise(resolve => pending.push(resolve)));
  b.fire('app.record.create.show');
  const oldElements = b.all();
  oldElements.find(node => node.tag === 'input').value = 'OLD';
  const oldLookup = oldElements.find(node => node.tag === 'button').listeners.click();
  b.fire('app.record.create.change.lines');
  const newerElements = b.all();
  newerElements.filter(node => node.tag === 'input').at(-1).value = 'NEW';
  const newLookup = newerElements.filter(node => node.tag === 'button').at(-1).listeners.click();
  const product = code => {
    const p = record('products');
    p.product_id.value = uuid(); p.product_code.value = code; p.product_name.value = code; p.base_unit.value = '件'; p.product_state.value = 'active';
    return p;
  };
  const newerProduct = product('NEW');
  pending[1]({ records: [newerProduct] });
  await newLookup;
  assert.equal(r.lines.value[0].value.product_code_snap.value, 'NEW');
  assert.equal(r.lines.value[0].value.product_id.value, newerProduct.product_id.value);
  pending[0]({ records: [product('OLD')] });
  await oldLookup;
  assert.equal(r.lines.value[0].value.product_code_snap.value, 'NEW');
  assert.equal(r.lines.value[0].value.product_id.value, newerProduct.product_id.value);
});

const nativeBlueprint = JSON.parse(readFileSync(new URL('./fixtures/inventory/blueprint.synthetic.json', import.meta.url), 'utf8'));
const nativeCodes = Object.fromEntries(Object.entries(nativeBlueprint.apps).map(([role, app]) => [role, {
  root: Object.fromEntries(Object.entries(app.fields).filter(([, field]) => field.type !== 'table').map(([name, field]) => [name, field.code])),
  tables: Object.fromEntries(Object.entries(app.fields).filter(([, field]) => field.type === 'table').map(([name, field]) => [name, { code: field.code, fields: Object.fromEntries(Object.entries(field.fields).map(([name, field]) => [name, field.code])) }])),
}]));
function nativeRecord(role) {
  const logical = record(role);
  const codes = nativeCodes[role];
  return { ...Object.fromEntries(Object.entries(codes.root).map(([logicalName, code]) => [code, logical[logicalName]])), ...Object.fromEntries(Object.entries(codes.tables).map(([name, table]) => [table.code, { value: logical[name].value.map((row, index) => ({ id: String(index + 57), value: Object.fromEntries(Object.entries(table.fields).map(([name, code]) => [code, row.value[name]])) })) }])) };
}
test('native prefixed fields initialize on create, preserve IDs on row add/save and reset on copy without adding logical aliases', () => {
  const native = nativeRecord('purchase_orders');
  const table = nativeCodes.purchase_orders.tables.po_lines;
  assert.equal(table.fields.line_id, 'po_lines_line_id');
  const b = browser('purchase_orders', native, nativeCodes);
  assert.equal(b.fire('app.record.create.show').error, undefined);
  const first = native.po_lines.value[0];
  const oldId = first.value.po_lines_line_id.value;
  const oldDocument = native.po_id.value;
  assert.match(oldId, /^[a-f0-9-]{36}$/);
  assert.equal(first.id, '57');
  assert.equal(first.value.po_lines_net_received_qty.value, '0');
  assert.equal(first.value.po_lines_line_id.disabled, true);
  assert.equal('line_id' in first.value, false);
  const newRow = nativeRecord('purchase_orders').po_lines.value[0];
  newRow.id = '58';
  native.po_lines.value.push(newRow);
  assert.equal(b.fire('app.record.create.change.po_lines').error, undefined);
  assert.equal(first.value.po_lines_line_id.value, oldId);
  assert.notEqual(newRow.value.po_lines_line_id.value, oldId);
  first.value.po_lines_ordered_qty.value = '1.125';
  newRow.value.po_lines_ordered_qty.value = '2';
  const saved = b.fire('app.record.create.submit');
  assert.equal(saved.error, undefined);
  assert.equal(saved.record, native);
  assert.equal(first.value.po_lines_remaining_qty.value, '1.125');
  assert.deepEqual(Object.keys(first.value).sort(), Object.values(table.fields).sort());
  assert.equal(b.fire('app.record.create.show').error, undefined);
  assert.notEqual(native.po_id.value, oldDocument);
  assert.notEqual(first.value.po_lines_line_id.value, oldId);
  assert.equal(first.id, '57');
});
test('native product lookup modifies prefixed snapshots and record.set retains physical-only keys', async () => {
  const native = nativeRecord('issues');
  const b = browser('issues', native, nativeCodes);
  b.fire('app.record.create.show');
  b.all().find(node => node.tag === 'input').value = 'P1';
  const product = nativeRecord('products');
  product.product_id.value = uuid(); product.product_code.value = 'P1'; product.product_name.value = 'Name'; product.base_unit.value = '件'; product.product_state.value = 'active';
  b.respondWith(() => ({ records: [product] }));
  await b.all().find(node => node.tag === 'button').listeners.click();
  assert.equal(b.requests.length, 1);
  assert.equal(b.requests[0].method, 'GET');
  const row = b.active().lines.value[0];
  assert.equal(row.value.lines_product_id.value, product.product_id.value);
  assert.equal(row.value.lines_product_name_snap.value, 'Name');
  assert.equal('product_id' in row.value, false);
  assert.equal(row.id, '57');
});
test('native adapter fails closed when mappings or required native fields are absent', () => {
  const native = nativeRecord('issues');
  const missing = structuredClone(nativeCodes);
  delete missing.issues.tables.lines.fields.line_id;
  assert.match(browser('issues', native, missing).fire('app.record.create.show').error, /映射/);
  assert.equal(native.document_id.value, '');
  const missingTables = structuredClone(nativeCodes);
  delete missingTables.issues.tables;
  const incomplete = browser('issues', native, missingTables);
  assert.match(incomplete.fire('app.record.create.show').error, /映射/);
  assert.match(incomplete.fire('app.record.create.submit').error, /映射/);
  assert.equal(native.document_id.value, '');
  delete native.lines.value[0].value.lines_line_id;
  assert.match(browser('issues', native, nativeCodes).fire('app.record.create.submit').error, /映射/);
  const aliases = nativeRecord('issues');
  aliases.lines.value[0].value.line_id = field('injected');
  const mapped = core.logicalRecord('issues', aliases, nativeCodes, inventoryApps);
  assert.notEqual(mapped.lines.value[0].value.line_id.value, 'injected');
  assert.equal(mapped.lines.value[0].value.line_id, aliases.lines.value[0].value.lines_line_id);
});
