import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../customizations/formula-entry/entry.js', import.meta.url), 'utf8');
const origin = 'https://ndxlpzp2vhiq.cybozu.com';
const scalar = (value = '', type = 'SINGLE_LINE_TEXT') => ({ value, type });
const unprocessed = () => Object.assign(Object.fromEntries([
  'action', 'business_date', 'family', 'version', 'product', 'draft_request_id', 'formula_id', 'formula_revision',
  'result_status', 'result_operation_key', 'result_formula_key', 'result_link'
].map((key) => [key, scalar()])), { composition: scalar([], 'SUBTABLE') });
const row = (material, phase, role, dosage) => ({ value: { material: scalar(material), phase: scalar(phase), role: scalar(role), dosage: scalar(dosage) } });
const composition = () => [row('base', 'A', '平衡', ''), row('one', 'B', '普通', '33.333'), row('two', 'Pre-mix', '普通', '33.333')];

function element(tag = 'div') {
  return {
    tag, children: [], isConnected: true,
    setAttribute() {},
    append(...children) { this.children.push(...children); },
    addEventListener(name, callback) { this[name] = callback; },
    querySelector() { return this.children.find(child => child.tag === 'p' && child.children.length === 0 && !child.textContent); },
    remove() { this.isConnected = false; },
  };
}

function harness(record, { search = '', replies = [] } = {}) {
  const events = new Map(), header = element(), calls = [];
  const api = async (...args) => { calls.push(args); return replies.shift(); };
  api.url = (url) => url;
  const location = { origin, search };
  const document = {
    createElement: element,
    getElementById: (id) => header.children.find(child => child.id === id && child.isConnected)
  };
  const app = { getId: () => 100, record: { get: () => ({ record }), set: () => {}, setFieldShown: () => {}, getHeaderMenuSpaceElement: () => header } };
  const kintone = { app, api, getLoginUser: () => ({ code: 'alice' }), events: {
    on(names, handler) { for (const name of [names].flat()) events.set(name, handler); }
  } };
  runInNewContext(script, { URLSearchParams, location, document, kintone });
  const run = (name) => events.get(`app.record.${name}`)({ record });
  const button = (name) => header.children.at(-1).children.find(child => child.textContent === name && child.tag === 'button');
  return { run, button, header, calls };
}

function successfulDraft(owner) {
  return Object.assign(unprocessed(), {
    action: scalar('formula.prepare'), family: scalar('PLANT'), version: scalar('1'), result_formula_key: scalar('PLANT#1'),
    result_operation_key: scalar('a'.repeat(64)), result_status: scalar('已完成'), result_link: scalar(`${origin}/k/59/?query=${encodeURIComponent('record_key = "PLANT#1"')}`),
    $id: scalar('5'), $revision: scalar('2'), Created_by: scalar({ code: owner }, 'CREATOR'),
  });
}

test('draft form validates the amount and only submits normalized version one', () => {
  const record = unprocessed();
  const ui = harness(record);
  ui.run('create.show');
  Object.assign(record, { business_date: scalar('2026-11-19'), family: scalar(' PLANT '), product: scalar(' Example '), composition: scalar(composition(), 'SUBTABLE') });
  ui.button('试算平衡量').click();
  assert.match(ui.header.children[0].children.at(-1).textContent, /33\.334%/);
  record.composition.value[1].value.dosage.value = '1.2';
  assert.equal(ui.run('create.submit').error, undefined);
  assert.equal(record.family.value, 'PLANT');
  assert.equal(record.version.value, '1');
  assert.equal(record.composition.value[1].value.dosage.value, '1.200');
  record.composition.value[1].value.dosage.value = '66.668';
  assert.match(ui.run('create.submit').error, /超过 100%/);
});

test('phase template sets one balance row and preserves any existing input', () => {
  const record = unprocessed();
  const ui = harness(record);
  ui.run('create.show');
  ui.button('填入五阶段模板').click();
  const rows = record.composition.value;
  assert.equal(rows.length, 6);
  assert.equal(rows[0].value.phase.value, 'A');
  assert.equal(rows[0].value.role.value, '平衡');
  assert.equal(rows.filter(({ value }) => value.role.value === '平衡').length, 1);
  rows[0].value.material.value = '现有材料';
  ui.button('填入五阶段模板').click();
  assert.equal(record.composition.value[0].value.material.value, '现有材料');
});

test('freeze only uses IDs read from the caller’s own processed draft and current first revision', async () => {
  const record = unprocessed();
  const persisted = composition(); persisted[0].value.dosage.value = '0.000';
  const current = { record_key: scalar('PLANT#1'), product: scalar('Example'), state: scalar('草稿'), composition: scalar(persisted), $id: scalar('7'), $revision: scalar('1') };
  const ui = harness(record, { search: '?freeze_draft=5', replies: [{ records: [successfulDraft('alice')] }, { records: [current] }] });
  ui.run('create.show');
  record.business_date.value = '2026-11-19';
  assert.match(ui.run('create.submit').error, /先读取/);
  await ui.button('读取草稿').click();
  assert.equal(ui.run('create.submit').error, undefined);
  assert.equal(record.action.value, 'formula.freeze');
  assert.equal(record.formula_id.value, '7');
  assert.equal(record.draft_request_id.value, '5');
  assert.equal(record.formula_revision.value, '1');
  assert.equal(record.composition.value.length, 0);
  record.formula_id.value = '8';
  assert.match(ui.run('create.submit').error, /先读取/);
});

test('a different creator never triggers App 59 read or a freeze reference', async () => {
  const record = unprocessed();
  const ui = harness(record, { search: '?freeze_draft=5', replies: [{ records: [successfulDraft('bob')] }] });
  ui.run('create.show');
  record.business_date.value = '2026-11-19';
  await ui.button('读取草稿').click();
  assert.equal(ui.calls.length, 1);
  assert.equal(record.formula_id.value, '');
  assert.match(ui.run('create.submit').error, /先读取/);
});

test('typed stale result returns the owner to the original draft, with no freeze action', () => {
  const record = successfulDraft('alice');
  Object.assign(record, {
    action: scalar('formula.freeze'), draft_request_id: scalar('4'),
    result_formula_key: scalar(''), result_link: scalar(''),
    result_status: scalar('未重新冻结：该草稿已经冻结。请返回草稿申请查看配方结果。'),
  });
  const ui = harness(record);
  ui.run('detail.show');
  const links = ui.header.children.at(-1).children.filter(({ tag }) => tag === 'a');
  assert.deepEqual(links.map(({ textContent, href }) => [textContent, href]), [['返回草稿申请', `${origin}/k/100/show#record=4`]]);
  record.Created_by.value.code = 'bob';
  ui.run('detail.show');
  assert.equal(ui.header.children.at(-1).children.filter(({ tag }) => tag === 'a').length, 0);
});
