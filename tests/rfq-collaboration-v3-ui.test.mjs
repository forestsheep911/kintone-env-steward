import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../customizations/rfq-collaboration-v3/entry.js', import.meta.url), 'utf8');
const refs = ['rfq_key', 'quote_key', 'input_version', 'input_digest', 'quote_version'];
const inputs = ['amendment_reason', 'title', 'requested_date', 'dispatch_date', 'feedback_date', 'material_code', 'supplier_name', 'contact_name', 'contact_phone', 'manufacturer_model', 'confirmed_brand', 'moq', 'lead_days', 'purchase_price', 'sales_price', 'procurement_note'];
const results = ['result_status', 'result_operation_key', 'result_rfq_key', 'result_quote_key', 'result_link'];
class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.handlers = {}; this.value = ''; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(k, v) { this[k] = v; }
  addEventListener(name, fn) { this.handlers[name] = fn; }
  remove() {}
}
function harness() {
  const handlers = {}, header = new Element('header'), requests = [];
  const record = Object.fromEntries([...refs, ...inputs, ...results, 'action'].map((key) => [key, { type: key.endsWith('_date') ? 'DATE' : 'SINGLE_LINE_TEXT', value: '' }]));
  record.lines = { type: 'SUBTABLE', value: [] };
  let current = { record };
  const api = (_url, _method, params) => new Promise((resolve) => requests.push({ params, resolve })); api.url = () => '/records';
  const kintone = { api, getLoginUser: () => ({code:"operator"}), events: { on: (type, fn) => { handlers[type] = fn; } }, app: { getId: () => 64, record: { getHeaderMenuSpaceElement: () => header, setFieldShown() {}, get: () => structuredClone(current), set: (next) => { current = structuredClone(next); } } } };
  vm.runInNewContext(code, { location: { origin: 'https://ndxlpzp2vhiq.cybozu.com' }, document: { createElement: (tag) => new Element(tag), getElementById: () => null }, kintone, URL });
  const shown = handlers['app.record.create.show']({ record });
  assert.equal(typeof shown?.then, 'undefined');
  current = { record: structuredClone(shown.record) };
  const root = header.children[0], [select, target, status] = root.children.slice(-3);
  return { handlers, requests, select, target, status, get record() { return current.record; } };
}
const field = (value) => ({ value });
const rfq = (key) => ({ record_key: field(key), title: field('RFQ'), input_version: field('1'), input_digest: field('d'.repeat(64)) });
const quote = (rfqKey) => ({ record_key: field('q'.repeat(64)), rfq_key: field(rfqKey), line_key: field('L1'), product_name: field('Part'), product_model: field('Model'), source_input_version: field('1'), source_input_digest: field('d'.repeat(64)), quote_version: field('2'), buyer_label: field('operator'), ...Object.fromEntries(['feedback_date','material_code','supplier_name','contact_name','contact_phone','manufacturer_model','confirmed_brand','moq','lead_days','purchase_price','sales_price','procurement_note'].map(k=>[k,field(k==='purchase_price'?'10.00':k)])) });

test('placeholder clears selected reference and prevents submission', async () => {
  const h = harness(); h.select.value = 'rfq.dispatch'; const pending = h.select.handlers.change();
  h.requests[0].resolve({ records: [rfq('rfqc:64:1'), rfq('rfqc:640:2'), rfq('rfqc:65:3')] }); await pending;
  assert.equal(h.target.children.length, 2); assert.match(h.status.textContent, /100/);
  assert.doesNotMatch(h.requests[0].params.query, /like/);
  h.target.value = '0'; h.target.handlers.change(); assert.equal(h.record.rfq_key.value, 'rfqc:64:1');
  h.target.value = ''; h.target.handlers.change(); assert.ok(refs.every((name) => h.record[name].value === ''));
  assert.ok(h.handlers['app.record.create.submit']({ record: h.record }).error);
});
test('late response cannot replace current action or current target list', async () => {
  const h = harness(); h.select.value = 'rfq.dispatch'; const first = h.select.handlers.change();
  h.select.value = 'quote.feedback'; const second = h.select.handlers.change();
  h.requests[1].resolve({ records: [quote('rfqc:64:1'), quote('rfqc:65:2')] }); await second;
  h.requests[0].resolve({ records: [rfq('rfqc:64:9')] }); await first;
  assert.equal(h.record.action.value, 'quote.feedback'); assert.equal(h.target.children.length, 2);
  h.target.value = '0'; h.target.handlers.change(); assert.equal(h.record.rfq_key.value, 'rfqc:64:1'); assert.equal(h.record.quote_key.value, 'q'.repeat(64));
});
test('amendment loads complete current feedback, requires reason, clears reason and references on target change',async()=>{
 const h=harness();h.select.value='quote.amend';const loading=h.select.handlers.change();assert.match(h.requests[0].params.query,/received/);
 const owned=quote('rfqc:64:1'),other=quote('rfqc:64:2');other.buyer_label.value='other';h.requests[0].resolve({records:[owned,other]});await loading;assert.equal(h.target.children.length,2);
 h.target.value='0';h.target.handlers.change();assert.equal(h.record.quote_version.value,'2');assert.equal(h.record.purchase_price.value,'10.00');assert.equal(h.record.contact_name.value,'contact_name');assert.match(h.status.textContent,/第2版/);assert.match(h.handlers['app.record.create.submit']({record:h.record}).error,/更正原因/);
 h.record.amendment_reason.value='调整';assert.equal(h.handlers['app.record.create.submit']({record:h.record}).error,undefined);
 h.target.value='';h.target.handlers.change();assert.ok(refs.every(f=>h.record[f].value===''));assert.equal(h.record.amendment_reason.value,'');assert.equal(h.record.purchase_price.value,'');
});
