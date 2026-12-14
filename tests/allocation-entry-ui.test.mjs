import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { configuration, employees, month, pilotPolicy, projects, target } from '../tools/allocation-entry/configuration.mjs';

const script = readFileSync(new URL('../customizations/allocation-entry/entry.js', import.meta.url), 'utf8');
const [alpha, beta] = Object.keys(projects), [alice, bob] = Object.keys(employees);
const wrap = values => Object.fromEntries(Object.entries(values).map(([field, value]) => [field, { value }]));
const reply = (...records) => ({ records, totalCount: String(records.length) });

function declaration(project, rate, state = 'collected') {
  return wrap({
    $id: project === alpha ? '21' : '22', $revision: '3', record_key: projects[project].declaration,
    project_key: project, project_label: projects[project].label, month, state, collected_date: state === 'collected' ? '2026-11-19' : null,
    items: [{ id: '51', value: wrap({ line_key: 'L1', employee_key: alice, employee_label: employees[alice], allocation_rate: rate }) }],
  });
}

const contribution = (project, rate) => wrap({
  employee_key: alice, employee_label: employees[alice], declaration_key: projects[project].declaration, line_key: 'L1', month,
  allocation_rate: rate, state: 'active',
});
const summary = (rate = '90') => wrap({
  $id: '31', $revision: '2', employee_key: alice, employee_label: employees[alice], month,
  total_rate: rate, unallocated_rate: '10', contribution_count: '2',
});

function element(tag) {
  return {
    tag, children: [], attrs: {}, handlers: {}, value: '', isConnected: true,
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    setAttribute(key, value) { this.attrs[key] = value; },
    addEventListener(key, callback) { this.handlers[key] = callback; },
    remove() { this.isConnected = false; },
    set textContent(text) { this.text = text; this.children = []; },
    get textContent() { return this.text ?? ''; },
  };
}

function harness(actor, replies) {
  const events = new Map(), header = element('header'), calls = [];
  const record = wrap(Object.fromEntries(Object.keys(configuration.properties).map(field => [field, ''])));
  const api = async (url, method, body) => { calls.push({ url, method, body }); return replies.shift(); };
  api.url = path => target.origin + path;
  const kintone = { api, getLoginUser: () => ({ code: actor }), events: { on(name, fn) { events.set(name, fn); } },
    app: { getId: () => 105, record: { getHeaderMenuSpaceElement: () => header, setFieldShown() {} } } };
  const document = { createElement: element, getElementById: id => header.children.find(node => node.isConnected && node.id === id) };
  runInNewContext(script, { document, kintone, location: { origin: target.origin }, window: { confirm: () => false } });
  const walk = node => typeof node === 'string' ? [node] : [node, ...node.children.flatMap(walk)];
  const nodes = () => walk(header.children.at(-1));
  const project = key => {
    const control = nodes().find(node => node.tag === 'label' && node.children[0].textContent === '项目').children[1];
    control.value = key;
    control.handlers.change();
  };
  return { run: event => events.get('app.record.' + event)({ record }), record, calls, project,
    control: name => nodes().find(node => node.attrs?.['aria-label'] === name),
    text: () => nodes().map(node => typeof node === 'string' ? node : node.tag === 'style' ? '' : node.textContent).join(' '),
    anchors: () => nodes().filter(node => node.tag === 'a').map(node => [node.textContent, node.href]),
  };
}
const pause = () => new Promise(resolve => setImmediate(resolve));

test('the ordinary applicant creates a draft from scratch, records explicit zero and resolves the result link', async () => {
  const ui = harness(pilotPolicy.submitter_code, [reply(), reply(declaration(alpha, '0', 'draft'))]);
  ui.run('create.show');
  await pause();
  ui.project(alpha);
  assert.match(ui.run('create.submit').error, /至少一条/);
  ui.control('第 1 行员工').value = alice;
  ui.control('第 1 行员工').handlers.change();
  ui.control('第 1 行分配率').value = '0';
  ui.control('第 1 行分配率').handlers.input();
  assert.match(ui.text(), /登记 1 条分配行/);
  assert.equal(ui.run('create.submit').error, undefined);
  assert.equal(ui.record.declaration_id.value, '');
  assert.equal(ui.record.summary_basis.value, '');
  assert.equal(JSON.parse(ui.record.rows_json.value)[0].allocation_rate, '0.000');

  Object.assign(ui.record, wrap({ Created_by: { code: pilotPolicy.submitter_code }, $revision: '2', result_status: '草案已登记',
    result_declaration_key: projects[alpha].declaration, result_operation_key: 'a'.repeat(64) }));
  ui.run('detail.show');
  await pause();
  assert.deepEqual(ui.anchors(), [['查看已登记申报', target.origin + '/k/76/show#record=21']]);
});

test('reassignment previews both employees and captures the exact source and summary basis', async () => {
  const rows = reply(declaration(alpha, '50'), declaration(beta, '40'));
  const ui = harness(pilotPolicy.coordinator_code, [rows, reply(contribution(alpha, '50'), contribution(beta, '40')), reply(summary()), rows]);
  ui.run('create.show');
  await pause();
  ui.project(beta);
  assert.match(ui.run('create.submit').error, /没有变化/);
  const choice = ui.control('第 1 行员工');
  choice.value = bob;
  choice.handlers.change();
  assert.match(ui.text(), /原分配/);
  assert.match(ui.text(), /合成员工甲 · 40\.000%/);
  assert.match(ui.text(), /变化（百分点）/);
  assert.match(ui.text(), /合成员工甲\s+90\.000%\s+50\.000%\s+−40\.000/);
  assert.match(ui.text(), /合成员工乙\s+0\.000%\s+40\.000%\s+40\.000/);
  assert.equal(ui.run('create.submit').error, undefined);
  assert.equal(ui.record.declaration_revision.value, '3');
  assert.deepEqual(JSON.parse(ui.record.summary_basis.value), ['31:2', '']);
  assert.deepEqual(ui.calls.map(({ body, method }) => [body.app, method]), [[76,'GET'],[77,'GET'],[78,'GET'],[76,'GET']]);
});

test('disagreement between contribution and summary blocks the workbench', async () => {
  const rows = reply(declaration(alpha, '50'), declaration(beta, '40'));
  const ui = harness(pilotPolicy.coordinator_code, [rows, reply(contribution(alpha, '50'), contribution(beta, '40')), reply(summary('91'))]);
  ui.run('create.show');
  await pause();
  assert.match(ui.text(), /无法完整核对/);
  assert.match(ui.run('create.submit').error, /先选择/);
});
