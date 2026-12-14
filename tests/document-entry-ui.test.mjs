import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { candidates, configuration, documentNumber, documentType, pilotPolicy, target } from '../tools/document-entry/configuration.mjs';

const source = readFileSync(new URL('../customizations/document-entry/entry.js', import.meta.url), 'utf8');
const wrap = values => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]));
const reply = (...records) => ({ records, totalCount: String(records.length) });
const key = pilotPolicy.family_key;
const [first, next] = Object.keys(candidates);
const family = (options = {}) => wrap({
  $id: '20', $revision: '1', record_key: key, document_number: documentNumber, document_type: documentType,
  title: '合成点检规程', state: 'never_released', active_version_key: '', last_released_version_key: '', last_release_index: '-1',
  last_change_date: null, ...options,
});
function version(name, options = {}) {
  return wrap({
    $id: name === first ? '40' : '41', $revision: '1', record_key: name, family_key: key, version_name: candidates[name].name,
    content_digest: candidates[name].digest, state: 'draft', release_index: null, version_label: '',
    released_date: null, obsolete_date: null, obsolete_reason: '', predecessor_version_key: '', ...options,
  });
}

function element(tag) {
  return {
    tag, children: [], attrs: {}, handlers: {}, value: '', removed: false,
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    setAttribute(key, value) { this.attrs[key] = value; },
    addEventListener(key, callback) { this.handlers[key] = callback; },
    remove() { this.removed = true; },
    set textContent(text) { this.text = text; this.children = []; },
    get textContent() { return this.text ?? ''; },
  };
}
function harness(actor, replies) {
  const events = new Map(), header = element('header'), calls = [];
  const record = wrap(Object.fromEntries(Object.keys(configuration.properties).map(field => [field, ''])));
  const api = async (url, method, body) => { calls.push({ url, method, body }); return replies.shift(); };
  api.url = path => target.origin + path;
  const kintone = {
    api, getLoginUser: () => ({ code: actor }), events: { on(name, fn) { events.set(name, fn); } },
    app: { getId: () => 104, record: { getHeaderMenuSpaceElement: () => header, setFieldShown() {} } },
  };
  const document = { createElement: element, getElementById: id => header.children.find(node => !node.removed && node.id === id) };
  runInNewContext(source, { document, kintone, location: { origin: target.origin }, window: { confirm: () => false } });
  const walk = node => [node, ...node.children.flatMap(walk)];
  const nodes = () => walk(header.children.at(-1));
  return {
    run: event => events.get('app.record.' + event)({ record }), record, calls,
    field: name => nodes().find(node => node.tag === 'label' && node.children[0].textContent === name)?.children[1],
    anchors: () => nodes().filter(node => node.tag === 'a').map(node => [node.textContent, node.href]),
    text: () => nodes().filter(node => node.tag !== 'style').map(node => node.textContent).join(' '),
  };
}
const pause = () => new Promise(resolve => setImmediate(resolve));
const post = { state: 'released', release_index: '0', version_label: '-', released_date: '2026-11-18', $revision: '2' };
const active = family({ state: 'active', active_version_key: first, last_released_version_key: first, last_release_index: '0',
  last_change_date: '2026-11-18', $revision: '2' });
const gap = family({ state: 'no_active', last_released_version_key: first, last_release_index: '0', last_change_date: '2026-11-19', $revision: '3' });
const obsolete = version(first, { ...post, state: 'obsolete', obsolete_date: '2026-11-19', obsolete_reason: '已替换', $revision: '3' });

test('the first candidate previews the dash label, binds the content and shows the no-active gap before A', async () => {
  const draft = family(), versions = reply(version(first), version(next));
  const ui = harness(pilotPolicy.publisher_code, [reply(draft), versions, reply(draft)]);
  ui.run('create.show');
  await pause();
  assert.match(ui.text(), /当前无有效版本/);
  assert.match(ui.run('create.submit').error, /候选版本/);
  const select = ui.field('候选版本');
  select.value = first;
  select.handlers.change();
  assert.match(ui.text(), /发布为 - 版 · 初版候选/);
  assert.equal(ui.run('create.submit').error, undefined);
  assert.equal(ui.record.content_digest.value, candidates[first].digest);
  assert.equal(ui.record.family_revision.value, '1');
  assert.deepEqual(ui.calls.map(({ method, body }) => [method, body.app]), [['GET',73],['GET',74],['GET',73]]);

  const later = harness(pilotPolicy.publisher_code, [reply(gap), reply(obsolete, version(next)), reply(gap)]);
  later.run('create.show');
  await pause();
  assert.match(later.text(), /当前无有效版本/);
  assert.match(later.text(), /最近发布 - · 初版候选（已作废）/);
  assert.match(later.text(), /作废于 2026-11-19 · 已替换/);
  const choice = later.field('候选版本');
  assert.deepEqual(choice.children.map(option => option.value), ['', next]);
  choice.value = next;
  choice.handlers.change();
  assert.match(later.text(), /发布为 A 版 · 修订候选/);
  later.field('业务日期').value = '2026-11-18';
  assert.match(later.run('create.submit').error, /早于/);
});

test('publishing blocks while a version is active; obsoleting requires a reason and names the consequence', async () => {
  const fixtures = () => [reply(active), reply(version(first, post), version(next)), reply(active)];
  const publisher = harness(pilotPolicy.publisher_code, fixtures());
  publisher.run('create.show');
  await pause();
  assert.match(publisher.text(), /请先由维护人作废当前有效版/);
  assert.equal(publisher.field('候选版本'), undefined);
  const operator = harness(pilotPolicy.obsoleting_code, fixtures());
  operator.run('create.show');
  await pause();
  assert.match(operator.text(), /当前有效版 - · 初版候选/);
  assert.match(operator.text(), /作废 - 版后，当前文档将暂时无有效版本/);
  assert.match(operator.run('create.submit').error, /作废原因/);
  operator.field('作废原因').value = '设备规程更新';
  assert.equal(operator.run('create.submit').error, undefined);
  assert.equal(operator.record.action.value, 'document.obsolete');
  assert.equal(operator.record.version_id.value, '40');
});

test('an inconsistent pointer stops the form and completed history shows separate version and current links', async () => {
  const ui = harness(pilotPolicy.publisher_code, [reply(active), reply(version(first), version(next))]);
  ui.run('create.show');
  await pause();
  assert.match(ui.text(), /数据已变化/);
  assert.match(ui.run('create.submit').error, /先载入/);
  Object.assign(ui.record, wrap({
    action: 'document.release', family_id: '20', version_id: '40', Created_by: { code: pilotPolicy.publisher_code }, $revision: '2',
    result_status: '已发布', result_operation_key: '1'.repeat(64), result_version_key: first,
    result_link: target.origin + '/k/74/show#record=40',
  }));
  ui.run('detail.show');
  assert.deepEqual(ui.anchors(), [
    ['查看本次处理的版本', target.origin + '/k/74/show#record=40'],
    ['查看当前有效版', target.origin + '/k/73/show#record=20'],
  ]);
});
