import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { configuration, pilotPolicy, target } from '../tools/stability-entry/configuration.mjs';
import { observationKey } from '../tools/source-business/domains/stability-followup.mjs';
import { metrics, periods, tracks } from '../tools/stability-entry/readings.mjs';

const source = readFileSync(new URL('../customizations/stability-entry/entry.js', import.meta.url), 'utf8');
const wrap = values => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]));
const reply = (...records) => ({ records, totalCount: String(records.length) });
const pilot = pilotPolicy.batch_record_key;
const batch = wrap({ $id: '4', $revision: '2', record_key: pilot, product_name: '合成稳定性批次', plan_version: '1', state: 'initialized' });
const schedule = (recorded = false) => tracks.flatMap((track, group) => periods.map((period, index) => {
  const hasReading = recorded && group === 0 && index === 0;
  return wrap({
    $id: String(41 + group * periods.length + index), $revision: hasReading ? '2' : '1',
    record_key: observationKey(pilot, track, period), batch_record_key: pilot, track, period_months: String(period),
    due_date: group ? '2090-11-01' : '2025-01-01', state: hasReading ? 'recorded' : 'empty',
    reading_revision: hasReading ? '1' : '0', measured_date: hasReading ? '2026-11-19' : null,
    readings: metrics.map((metric, at) => ({ id: String(50 + at), value: wrap({
      metric, row_revision: hasReading ? '1' : '0', row_measured_date: hasReading ? '2026-11-19' : null,
      presence: hasReading && metric === 'ph' ? 'present' : 'missing',
      numeric_value: hasReading && metric === 'ph' ? '0' : null, text_value: '',
    }) })),
  });
}));

function element(tag) {
  return {
    tag, children: [], attrs: {}, handlers: {}, value: '', visible: true,
    append(...entries) { this.children.push(...entries); },
    replaceChildren(...entries) { this.children = entries; },
    setAttribute(key, value) { this.attrs[key] = value; },
    addEventListener(key, callback) { this.handlers[key] = callback; },
    remove() { this.visible = false; },
    set textContent(text) { this.text = text; this.children = []; },
    get textContent() { return this.text ?? ''; },
  };
}

function harness(actor, responses) {
  const events = new Map(), header = element('header'), calls = [], fields = {};
  const record = wrap(Object.fromEntries(Object.keys(configuration.properties).map(key => [key, ''])));
  const api = async (url, method, body) => {
    calls.push({ url, method, body });
    return responses.shift();
  };
  api.url = path => target.origin + path;
  const kintone = {
    api, getLoginUser: () => ({ code: actor }), events: { on(name, handler) { events.set(name, handler); } },
    app: { getId: () => 103, record: {
      getHeaderMenuSpaceElement: () => header,
      setFieldShown(key, visible) { fields[key] = visible; },
    } },
  };
  const document = { createElement: element, getElementById: id => header.children.find(node => node.visible && node.id === id) };
  runInNewContext(source, { document, kintone, location: { origin: target.origin }, window: { confirm: () => false } });
  const walk = node => typeof node === 'string' ? [node] : [node, ...node.children.flatMap(walk)];
  const nodes = () => walk(header.children.at(-1));
  return {
    record, calls, fields, run: mode => events.get('app.record.' + mode)({ record }),
    control: label => nodes().find(node => node.attrs?.['aria-label'] === label),
    locate: (tag, title) => nodes().find(node => node.tag === tag && node.text === title),
    text: () => nodes().map(node => typeof node === 'string' ? node : node.tag === 'style' ? '' : node.textContent).join(' '),
  };
}

const pause = () => new Promise(resolve => setImmediate(resolve));

test('the intake calendar requires all twelve distinct slots and binds a recorded zero to a native revision', async () => {
  const rows = schedule(), ui = harness(pilotPolicy.recorder_code, [reply(batch), reply(...rows), reply(batch), reply(rows[0])]);
  ui.run('create.show');
  await pause();
  assert.match(ui.text(), /合成稳定性批次 · 计划第 1 版/);
  assert.match(ui.text(), /已到期 · 待观测/);
  await ui.control('登记观测 最终品 · 1 个月').handlers.click();
  assert.match(ui.run('create.submit').error, /黏度.*状态/);
  for (const metric of ['黏度', '硬度', 'L 值', '浊度', '外观', '气味', '备注']) ui.control(metric + '登记状态').value = 'missing';
  const ph = ui.control('pH登记状态');
  ph.value = 'present';
  ph.handlers.change();
  ui.control('pH读数').value = '0';
  assert.equal(ui.run('create.submit').error, undefined);
  assert.equal(ui.record.observation_id.value, '41');
  assert.equal(ui.record.observation_revision.value, '1');
  assert.equal(JSON.parse(ui.record.readings_json.value)[1].numeric_value, '0.000');
  assert.deepEqual(JSON.parse(ui.record.readings_json.value)[2], { metric: 'hardness', presence: 'missing' });
  assert.deepEqual(ui.calls.map(call => [call.method, call.body.app]), [['GET', '70'], ['GET', '71'], ['GET', '70'], ['GET', '71']]);

  const duplicate = harness(pilotPolicy.recorder_code, [reply(batch), reply(...rows.slice(1), rows[1]), reply(batch)]);
  duplicate.run('create.show');
  await pause();
  assert.match(duplicate.text(), /期次不完整/);
  assert.match(duplicate.run('create.submit').error, /先选择/);
});

test('reviser sees a source zero as 0.000 and must add a reason', async () => {
  const rows = schedule(true), ui = harness(pilotPolicy.reviser_code, [reply(batch), reply(...rows), reply(batch), reply(rows[0])]);
  ui.run('create.show');
  await pause();
  assert.equal(ui.control('修订读数 中试品 · 1 个月').disabled, true);
  await ui.control('修订读数 最终品 · 1 个月').handlers.click();
  assert.match(ui.text(), /上次观测 2026-11-19 · 读数第 1 版/);
  assert.match(ui.text(), /pH\s+0\.000/);
  assert.equal(ui.control('pH读数').value, '0.000');
  assert.match(ui.run('create.submit').error, /修订原因/);
  ui.locate('label', '修订原因').children[0].value = '复测';
  ui.control('pH读数').value = '0.1';
  assert.equal(ui.run('create.submit').error, undefined);
  assert.equal(ui.record.observation_revision.value, '2');
  assert.equal(ui.record.reason.value, '复测');
  assert.equal(JSON.parse(ui.record.readings_json.value)[1].numeric_value, '0.100');
});

test('a stale selection neither exposes an editor nor leaves a submittable target', async () => {
  const rows = schedule(), changed = structuredClone(rows[0]);
  changed.$revision.value = '2';
  const ui = harness(pilotPolicy.recorder_code, [reply(batch), reply(...rows), reply(batch), reply(changed)]);
  ui.run('create.show');
  await pause();
  await ui.control('登记观测 最终品 · 1 个月').handlers.click();
  assert.match(ui.text(), /记录已变化/);
  assert.match(ui.run('create.submit').error, /先选择/);
  assert.equal(ui.record.observation_id.value, '');
});
