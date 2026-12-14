import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../customizations/cheque-entry/entry.js', import.meta.url), 'utf8');
const origin = 'https://ndxlpzp2vhiq.cybozu.com';
const key = 'SYN-NATIVE-CHQ';
const fields = ['action', 'cheque_id', 'cheque_revision', 'contract_revision', 'business_date', 'void_reason', 'result_status', 'result_operation_key', 'result_cheque_key', 'result_link'];
const fieldsOf = (values) => Object.fromEntries(Object.entries(values).map(([code, value]) => [code, { value }]));
const contract = (paid, reserved, available, revision = '7') => fieldsOf({
  record_key: key, currency: 'CNY', limit_amount: '1000', paid_amount: paid, reserved_amount: reserved,
  available_amount: available, $revision: revision,
});
const cheque = (ordinal, state, amount = '300.01', revision = '8') => fieldsOf({
  record_key: `${key}-${ordinal}`, contract_key: key, amount, state, $id: String(40 + ordinal), $revision: revision,
  issued_date: state === 'issued' ? '2026-11-19' : '',
});
function element(tag) {
  let content = '';
  return {
    tag, children: [], value: '', isConnected: true,
    setAttribute() {},
    get textContent() { return content; },
    set textContent(text) { content = text; this.children = []; },
    append(...children) { this.children.push(...children); },
    addEventListener(name, action) { this[name] = action; },
    remove() { this.isConnected = false; },
  };
}
function harness(actor, replies = []) {
  const header = element('header');
  const events = new Map(), calls = [], visibility = {};
  const record = fieldsOf(Object.fromEntries(fields.map((field) => [field, ''])));
  const api = async (...args) => { calls.push(args); return replies.shift(); };
  api.url = (url) => url;
  const kintone = {
    app: { getId: () => 101, record: { getHeaderMenuSpaceElement: () => header, setFieldShown: (code, shown) => { visibility[code] = shown; } } },
    api, getLoginUser: () => ({ code: actor }),
    events: { on(name, handler) { events.set(name, handler); } },
  };
  const document = {
    createElement: element,
    getElementById: (id) => header.children.find((node) => node.id === id && node.isConnected),
  };
  runInNewContext(source, { location: { origin }, document, kintone });
  const run = (event) => events.get(`app.record.${event}`)({ record });
  const card = () => header.children.at(-1);
  const control = (name) => card().children.find((item) => item.tag === 'label' && item.textContent === name).children[0];
  const select = (name, value) => { const node = control(name); node.value = value; node.change(); };
  const load = () => card().children.find((item) => item.tag === 'button').click();
  return { run, card, control, select, load, record, calls, visibility };
}
const status = (ui) => ui.card().children.at(-1).textContent;
const response = (...records) => ({ records });

test('issuer reads only exact fixed synthetic scope and submits record identity and revisions', async () => {
  const ui = harness('steward_test_requester', [response(contract('0.00', '0', '1000')), response(cheque(1, 'draft'), cheque(2, 'draft'))]);
  ui.run('create.show');
  await ui.load();
  assert.deepEqual(ui.calls.map(([,method,{app,query}]) => [method, app, query]), [
    ['GET', 64, 'record_key = "SYN-NATIVE-CHQ" limit 2'],
    ['GET', 65, 'record_key in ("SYN-NATIVE-CHQ-1", "SYN-NATIVE-CHQ-2") limit 3'],
  ]);
  assert.deepEqual(ui.control('操作').children.map(({ value }) => value), ['', 'cheque.issue']);
  ui.select('操作', 'cheque.issue');
  ui.select('票据', `${key}-1`);
  assert.match(status(ui), /已付 0\.00、占用 300\.01、可用 699\.99/);
  ui.record.business_date.value = '2026-11-19';
  ui.record.void_reason.value = 'leftover';
  assert.equal(ui.run('create.submit').error, undefined);
  assert.equal(ui.record.cheque_id.value, '41');
  assert.equal(ui.record.cheque_revision.value, '8');
  assert.equal(ui.record.contract_revision.value, '7');
  assert.equal(ui.record.void_reason.value, '');
});

test('cash transfers reserved into paid while void releases capacity and needs reason', async () => {
  const ui = harness('steward_test_operator', [response(contract('25', '300.01', '674.99')), response(cheque(1, 'issued'), cheque(2, 'void'))]);
  ui.run('create.show');
  await ui.load();
  assert.deepEqual(ui.control('操作').children.map(({ value }) => value), ['', 'cheque.cash', 'cheque.void']);
  ui.select('操作', 'cheque.cash');
  assert.equal(ui.control('票据').children.find(({ value }) => value === `${key}-2`).disabled, true);
  ui.select('票据', `${key}-1`);
  assert.match(status(ui), /已付 325\.01、占用 0\.00、可用 674\.99/);
  ui.record.business_date.value = '2026-11-18';
  assert.match(ui.run('create.submit').error, /早于开具/);
  ui.record.business_date.value = '2026-11-19';
  assert.equal(ui.run('create.submit').error, undefined);
  assert.equal(ui.record.action.value, 'cheque.cash');
  ui.select('操作', 'cheque.void');
  assert.match(ui.run('create.submit').error, /重新选择/);
  assert.equal(ui.record.cheque_id.value, '');
  ui.select('票据', `${key}-1`);
  assert.equal(ui.visibility.void_reason, true);
  assert.match(status(ui), /已付 25\.00、占用 0\.00、可用 975\.00/);
  assert.match(ui.run('create.submit').error, /作废原因/);
  ui.record.void_reason.value = '  合成票据作废  ';
  assert.equal(ui.run('create.submit').error, undefined);
  assert.equal(ui.record.void_reason.value, '合成票据作废');
});

test('rereading clears selection and binds refreshed revisions after a deliberate new choice', async () => {
  const ui = harness('steward_test_requester', [
    response(contract('0', '0', '1000')), response(cheque(1, 'draft'), cheque(2, 'draft')),
    response(contract('0', '0', '1000', '11')), response(cheque(1, 'draft', '300.01', '12'), cheque(2, 'draft')),
  ]);
  ui.run('create.show');
  ui.record.business_date.value = '2026-11-19';
  await ui.load();
  ui.select('操作', 'cheque.issue');
  ui.select('票据', `${key}-1`);
  assert.equal(ui.run('create.submit').error, undefined);
  const loading = ui.load();
  assert.match(ui.run('create.submit').error, /重新选择/);
  assert.equal(ui.record.contract_revision.value, '');
  await loading;
  assert.match(ui.run('create.submit').error, /重新选择/);
  ui.select('操作', 'cheque.issue');
  ui.select('票据', `${key}-1`);
  assert.equal(ui.run('create.submit').error, undefined);
  assert.equal(ui.record.cheque_revision.value, '12');
  assert.equal(ui.record.contract_revision.value, '11');
});

test('pending is not completed, and detail links accept only exact App 65 scope and identity', () => {
  const ui = harness('steward_test_requester');
  ui.run('detail.show');
  assert.match(status(ui), /等待处理/);
  ui.record.result_status.value = '已完成';
  ui.record.result_cheque_key.value = `${key}-1`;
  ui.record.cheque_id.value = '41';
  ui.record.result_link.value = `${origin}/k/65/show#record=42`;
  ui.run('detail.show');
  assert.equal(ui.card().children.some(({ tag }) => tag === 'a'), false);
  ui.record.result_link.value = `${origin}/k/65/show#record=41`;
  ui.run('detail.show');
  assert.equal(ui.card().children.at(-1).href, ui.record.result_link.value);
});

test('an owned stale request offers a new selection without reusing old inputs', () => {
  const ui = harness('steward_test_requester');
  ui.record.action.value = 'cheque.issue';
  ui.record.result_status.value = '未处理：支票或合同版本已更新，请重新读取后提交。';
  ui.record.result_operation_key.value = 'a'.repeat(64);
  ui.record.Created_by = { type: 'CREATOR', value: { code: 'steward_test_requester' } };
  ui.record.$revision = { type: '__REVISION__', value: '2' };
  ui.run('detail.show');
  assert.equal(ui.card().children.at(-1).href, `${origin}/k/101/edit`);
  ui.record.Created_by.value.code = 'steward_test_operator';
  ui.run('detail.show');
  assert.equal(ui.card().children.some(({ tag }) => tag === 'a'), false);
});

test('insufficient contract capacity and unassigned users cannot submit an operation', async () => {
  const ui = harness('steward_test_requester', [response(contract('900', '0', '100')), response(cheque(1, 'draft'), cheque(2, 'draft'))]);
  ui.run('create.show');
  await ui.load();
  ui.select('操作', 'cheque.issue');
  ui.select('票据', `${key}-1`);
  assert.match(ui.run('create.submit').error, /重新选择/);
  const unassigned = harness('another-user');
  unassigned.run('create.show');
  assert.match(status(unassigned), /没有本样本的申请角色/);
  assert.match(unassigned.run('create.submit').error, /重新选择/);
  assert.equal(unassigned.calls.length, 0);
});
