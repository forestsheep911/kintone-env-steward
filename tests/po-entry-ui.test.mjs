import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const origin = 'https://ndxlpzp2vhiq.cybozu.com';
const source = readFileSync(new URL('../customizations/po-entry/entry.js', import.meta.url), 'utf8');
const fields = ['action', 'group_id', 'group_revision', 'fact_id', 'fact_revision', 'amount', 'settlement',
  'business_date', 'result_status', 'result_operation_key', 'result_po_key', 'result_link'];
const native = values => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]));
const group = (revision = '4', state = 'unassessed', date = '') => native({
  record_key: 'SYN-NATIVE-PO', currency: 'CNY', state, decision_date: date, $id: '51', $revision: revision,
});
const fact = (kind, amount = '100.00', settlement = kind === 'receivable' ? 'unsettled' : 'not_applicable') => native({
  record_key: 'SYN-NATIVE-PO-' + kind.toUpperCase(), po_key: 'SYN-NATIVE-PO', kind, amount, settlement,
  $id: String(60 + ['order', 'booking', 'receivable'].indexOf(kind)), $revision: '7',
});
const facts = () => [fact('order'), fact('booking'), fact('receivable')];
const response = (...records) => ({ records, totalCount: String(records.length) });
const good = () => [response(group()), response(...facts()), response(group())];

function element(tag) {
  const node = { tag, children: [], attrs: {}, handlers: {}, isConnected: true, value: '',
    append(...items) { node.children.push(...items); },
    setAttribute(key, value) { node.attrs[key] = value; },
    addEventListener(key, handler) { node.handlers[key] = handler; },
    remove() { node.isConnected = false; },
    set textContent(text) { node.text = text; node.children.length = 0; },
    get textContent() { return node.text || ''; },
  };
  return node;
}

function harness(actor, replies = [], { pageOrigin = origin, appId = 105 } = {}) {
  const handlers = new Map();
  const header = element('header');
  const calls = [], visibility = {};
  const record = native(Object.fromEntries(fields.map(field => [field, field === 'business_date' ? '2026-11-19' : ''])));
  const api = async (url, method, body) => { calls.push({ url, method, body }); return replies.shift(); };
  api.url = path => origin + path;
  const app = { getId: () => appId, record: {
    getHeaderMenuSpaceElement: () => header, setFieldShown(key, visible) { visibility[key] = visible; },
  } };
  const kintone = { app, api, getLoginUser: () => ({ code: actor }),
    events: { on(name, handler) { handlers.set(name, handler); } },
  };
  const document = { createElement: element, getElementById: id => header.children.find(node => node.id === id && node.isConnected) };
  runInNewContext(source, { document, kintone, location: { origin: pageOrigin } });
  const run = event => handlers.get('app.record.' + event)?.({ record });
  const card = () => header.children.at(-1);
  const load = () => card().children.find(node => node.tag === 'button').handlers.click();
  const control = name => card().children.find(node => node.tag === 'label' && node.textContent === name).children[0];
  const change = (name, value, event = 'change') => {
    const input = control(name);
    input.value = value;
    input.handlers[event]();
  };
  const text = () => card().children.map(node => node.textContent).join(' ');
  return { calls, visibility, record, run, card, load, change, text, setActor(value) { actor = value; } };
}

test('reconciliation reads a complete group and shows exact CNY totals, signed deltas and unsettled status', async () => {
  const a = fact('order', '0.30'), b = fact('booking', '0.29'), c = fact('receivable', '0.31');
  const ui = harness('steward_test_requester', [response(group()), response(a, b, c), response(group())]);
  ui.run('create.show');
  await ui.load();
  assert.match(ui.text(), /订单 0.30、入账 0.29、应收 0.31/);
  assert.match(ui.text(), /差额 −0.01，应收与订单差额 0.01/);
  assert.match(ui.text(), /未结清应收 1 条，待结清/);
  assert.deepEqual(ui.calls.map(call => [call.method, call.body.app, call.body.query, call.body.totalCount]), [
    ['GET', 67, 'record_key = "SYN-NATIVE-PO" limit 2', true],
    ['GET', 68, 'po_key = "SYN-NATIVE-PO" limit 4', true],
    ['GET', 67, 'record_key = "SYN-NATIVE-PO" limit 2', true],
  ]);
  assert.equal(ui.run('create.submit').error, undefined);
  assert.equal(ui.record.action.value, 'po.reconcile');
  assert.equal(ui.record.group_revision.value, '4');
  assert.equal(ui.record.fact_id.value, '');
  assert.equal(ui.record.amount.value, '');
  assert.equal(ui.record.settlement.value, '');
});

test('operator amends one fact, previews settlement qualification and clears fields after a new selection', async () => {
  const existing = group('4', 'unsettled', '2026-11-18');
  const ui = harness('steward_test_operator', [response(existing), response(...facts()), response(existing)]);
  ui.run('create.show');
  await ui.load();
  ui.change('更正事实', 'SYN-NATIVE-PO-RECEIVABLE');
  assert.match(ui.run('create.submit').error, /至少有一项/);
  ui.change('结清状态', 'settled');
  assert.match(ui.text(), /预计处理后：.*未结清应收 0 条，满足释放资格/);
  assert.equal(ui.run('create.submit').error, undefined);
  assert.equal(ui.record.action.value, 'fact.amend');
  assert.equal(ui.record.fact_id.value, '62');
  assert.equal(ui.record.fact_revision.value, '7');
  assert.equal(ui.record.amount.value, '100.00');
  assert.equal(ui.record.settlement.value, 'settled');

  ui.change('更正事实', 'SYN-NATIVE-PO-BOOKING');
  assert.match(ui.run('create.submit').error, /至少有一项/);
  assert.equal(ui.record.fact_id.value, '');
  assert.equal(ui.record.settlement.value, '');
  ui.change('更正后金额（CNY）', '99.9', 'input');
  assert.match(ui.text(), /入账与订单差额 −0.10/);
  assert.equal(ui.run('create.submit').error, undefined);
  assert.equal(ui.record.amount.value, '99.90');
  assert.equal(ui.record.settlement.value, '');
});

test('refuses missing, unexpected or moving snapshot facts without pretending totals are zero', async () => {
  for (const replies of [
    [response(group()), response(fact('order'), fact('receivable'))],
    [response(group()), { records: facts(), totalCount: '4' }],
    [response(group()), response(fact('order'), fact('order'), fact('receivable'))],
    [response(group()), response(...facts()), response(group('5'))],
  ]) {
    const ui = harness('steward_test_requester', replies);
    ui.run('create.show');
    await ui.load();
    assert.match(ui.text(), /无法核对完整/);
    assert.doesNotMatch(ui.text(), /订单 0\.00|入账 0\.00|应收 0\.00/);
    assert.match(ui.run('create.submit').error, /读取完整/);
    assert.equal(ui.record.group_id.value, '');
  }
});

test('reread invalidates previous selected fact even while the refreshed read is unresolved', async () => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const ui = harness('steward_test_operator', [...good(), waiting, response(...facts()), response(group('5'))]);
  ui.run('create.show');
  await ui.load();
  ui.change('更正事实', 'SYN-NATIVE-PO-RECEIVABLE');
  ui.change('结清状态', 'settled');
  assert.equal(ui.run('create.submit').error, undefined);
  const refresh = ui.load();
  assert.match(ui.run('create.submit').error, /读取完整/);
  assert.equal(ui.record.fact_id.value, '');
  release(response(group('5')));
  await refresh;
  assert.match(ui.run('create.submit').error, /请选择/);
  ui.change('更正事实', 'SYN-NATIVE-PO-RECEIVABLE');
  ui.change('结清状态', 'settled');
  assert.equal(ui.run('create.submit').error, undefined);
  assert.equal(ui.record.group_revision.value, '5');
});

test('scopes application and role, and binds current actor at save', async () => {
  const noRole = harness('not-in-sample');
  noRole.run('create.show');
  assert.match(noRole.text(), /没有本样本的申请角色/);
  assert.match(noRole.run('create.submit').error, /读取完整/);
  assert.equal(noRole.calls.length, 0);
  const noApp = harness('steward_test_requester', [], { appId: 67 });
  noApp.run('create.show');
  assert.equal(noApp.card(), undefined);

  const ui = harness('steward_test_requester', good());
  ui.run('create.show');
  await ui.load();
  ui.setActor('steward_test_operator');
  assert.match(ui.run('create.submit').error, /读取完整/);
  assert.equal(ui.record.action.value, '');
});

test('detail hides machine fields and exposes only the exact completed App 67 result', () => {
  const ui = harness('steward_test_requester');
  const link = origin + '/k/67/show#record=51';
  ui.record.group_id.value = '51';
  ui.record.result_po_key.value = 'SYN-NATIVE-PO';
  ui.record.result_link.value = link;
  ui.run('detail.show');
  assert.match(ui.text(), /等待处理/);
  assert.ok(!ui.card().children.some(child => child.tag === 'a'));
  ui.record.result_status.value = '已完成';
  ui.record.result_link.value = origin + '/k/67/show#record=52';
  ui.run('detail.show');
  assert.ok(!ui.card().children.some(child => child.tag === 'a'));
  ui.record.result_link.value = link;
  ui.run('detail.show');
  assert.equal(ui.card().children.at(-1).href, link);
  for (const code of fields.filter(code => code !== 'business_date')) assert.equal(ui.visibility[code], false);
});

test('the author of a proved refusal can start a new request without reusing its references', () => {
  const ui = harness('steward_test_requester');
  ui.record.action.value = 'po.reconcile';
  ui.record.result_status.value = '未处理：PO 或金额事实版本已更新，请重新读取后提交。';
  ui.record.result_operation_key.value = 'a'.repeat(64);
  ui.record.Created_by = { type: 'CREATOR', value: { code: 'steward_test_requester' } };
  ui.record.$revision = { type: '__REVISION__', value: '2' };
  ui.run('detail.show');
  assert.equal(ui.card().children.at(-1).href, origin + '/k/105/edit');
  ui.setActor('steward_test_operator');
  ui.run('detail.show');
  assert.ok(!ui.card().children.some(child => child.tag === 'a'));
});
