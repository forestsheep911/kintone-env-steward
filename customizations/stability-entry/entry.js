(function () {
  'use strict';

  const origin = 'https://ndxlpzp2vhiq.cybozu.com';
  if (location.origin !== origin) return;

  const rootId = 'steward-stability-entry';
  const pilot = 'SYN-NATIVE-STABILITY';
  const batchApp = '70', observationApp = '71';
  const observationFields = ['$id', '$revision', 'record_key', 'batch_record_key', 'track', 'period_months', 'due_date',
    'state', 'reading_revision', 'measured_date', 'readings'];
  const batchFields = ['$id', '$revision', 'record_key', 'product_name', 'plan_version', 'state'];
  const roles = { steward_test_requester: 'observation.record', steward_test_operator: 'observation.revise' };
  const actions = { 'observation.record': '登记观测', 'observation.revise': '修订读数' };
  const tracks = { final: '最终品', pilot: '中试品' };
  const states = { empty: '待观测', recorded: '已登记', revised: '已修订' };
  const periods = ['1', '3', '6', '12', '36', '60'];
  const metrics = [
    ['viscosity', '黏度'], ['ph', 'pH'], ['hardness', '硬度'], ['l_value', 'L 值'], ['turbidity', '浊度'],
    ['appearance', '外观'], ['odor', '气味'], ['remark', '备注'],
  ];
  const inputs = ['action', 'batch_id', 'batch_revision', 'observation_id', 'observation_revision', 'measured_date', 'readings_json', 'reason'];
  const results = ['result_status', 'result_operation_key', 'result_observation_key', 'result_link'];
  const allFields = [...inputs, ...results];
  const value = (record, key) => record?.[key]?.value;
  const id = input => typeof input === 'string' && /^[1-9][0-9]{0,19}$/.test(input);
  const sha = input => typeof input === 'string' && /^[0-9a-f]{64}$/.test(input);
  const appId = () => String(kintone.app.getId());
  const supports = record => allFields.every(key => record?.[key]) && id(appId()) && !['70', '71', '72'].includes(appId());
  let screen;

  function make(tag, text) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    return element;
  }

  function option(control, text, key) {
    const item = make('option', text);
    item.value = key;
    control.append(item);
  }

  function panel(title) {
    document.getElementById(rootId)?.remove();
    const host = kintone.app.record.getHeaderMenuSpaceElement();
    if (!host) return null;
    const root = make('section');
    root.id = rootId;
    const style = make('style');
    style.textContent = `
#steward-stability-entry{box-sizing:border-box;width:min(940px,100%);margin:12px 0;padding:18px 20px;border:1px solid #b5ceca;border-radius:8px;background:#f5faf9;color:#163936;line-height:1.5}
#steward-stability-entry h2,#steward-stability-entry h3{margin:0 0 8px}
#steward-stability-entry p{margin:6px 0;white-space:normal}
#steward-stability-entry table{width:100%;margin:12px 0;border-collapse:collapse;text-align:left}
#steward-stability-entry td,#steward-stability-entry th{padding:6px 10px;border-bottom:1px solid #d6e3de;white-space:normal}
#steward-stability-entry label{display:inline-flex;align-items:center;gap:8px;margin:4px 0}
#steward-stability-entry button,#steward-stability-entry input,#steward-stability-entry select{font:inherit;padding:4px 7px;color:inherit}
#steward-stability-entry input[type=text]{box-sizing:border-box;width:min(240px,100%)}
#steward-stability-entry button{cursor:pointer}
#steward-stability-entry [aria-live]{font-weight:600}
#steward-stability-entry [hidden]{display:none}
`;
    root.append(style, make('h2', title));
    host.append(root);
    return root;
  }

  function clear(record) {
    for (const key of inputs) record[key].value = '';
  }

  function hideFields() {
    for (const key of allFields) kintone.app.record.setFieldShown(key, false);
  }

  function validDate(input) {
    if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input) || input < '1900-01-01' || input > '2200-12-31') return false;
    const parsed = new Date(input + 'T00:00:00Z');
    return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === input;
  }

  function localDate() {
    const now = new Date();
    return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(number => String(number).padStart(2, '0')).join('-');
  }

  function decimal(input) {
    if (!/^-?(0|[1-9][0-9]{0,8})(\.[0-9]{1,3})?$/.test(input) || Math.abs(Number(input)) > 999999999) return null;
    const [whole, fraction = ''] = input.split('.');
    const value = `${whole}.${fraction.padEnd(3, '0')}`;
    return value === '-0.000' ? '0.000' : value;
  }

  async function query(app, query, fields) {
    const response = await kintone.api(kintone.api.url('/k/v1/records.json', true), 'GET', { app, query, fields, totalCount: true });
    if (!Array.isArray(response?.records) || response.totalCount !== String(response.records.length)) throw new Error('incomplete');
    return response.records;
  }

  async function readBatch() {
    const records = await query(batchApp, `record_key = "${pilot}" limit 2`, batchFields);
    const [record] = records;
    const batch = {
      id: value(record, '$id'), revision: value(record, '$revision'), product: value(record, 'product_name'),
      version: value(record, 'plan_version'),
    };
    if (records.length !== 1 || value(record, 'record_key') !== pilot || value(record, 'state') !== 'initialized' ||
        !id(batch.id) || !id(batch.revision) || !id(batch.version) || !batch.product) throw new Error('batch');
    return batch;
  }

  function latestReading(raw, revision, date) {
    const rows = value(raw, 'readings');
    if (!Array.isArray(rows)) throw new Error('reading rows');
    const current = rows.filter(row => value(row.value, 'row_revision') === revision);
    if (current.length !== metrics.length) throw new Error('reading revisions');
    return metrics.map(([metric], index) => {
      const matches = current.filter(row => value(row.value, 'metric') === metric);
      const fields = matches[0]?.value;
      const presence = value(fields, 'presence');
      const numeric = value(fields, 'numeric_value') || '';
      const note = value(fields, 'text_value') || '';
      const reading = index < 5 ? decimal(numeric) : note;
      if (matches.length !== 1 || (value(fields, 'row_measured_date') || '') !== date ||
          (presence === 'missing' ? numeric || note : presence !== 'present' || !reading ||
            (index < 5 ? note : numeric || !note.trim()))) throw new Error('reading value');
      return { presence, reading: presence === 'missing' ? '' : reading };
    });
  }

  function observation(raw) {
    const row = {
      id: value(raw, '$id'), revision: value(raw, '$revision'), key: value(raw, 'record_key'),
      track: value(raw, 'track'), period: value(raw, 'period_months'), due: value(raw, 'due_date'),
      state: value(raw, 'state'), readingRevision: value(raw, 'reading_revision'), date: value(raw, 'measured_date') || '',
    };
    if (value(raw, 'batch_record_key') !== pilot || !id(row.id) || !id(row.revision) || !sha(row.key) ||
        !Object.hasOwn(tracks, row.track) || !periods.includes(row.period) || !validDate(row.due) ||
        !(row.state === 'empty' ? row.readingRevision === '0' && row.date === '' :
          validDate(row.date) && (row.state === 'recorded' ? row.readingRevision === '1' :
            row.state === 'revised' && /^(?:[2-9]|10|11)$/.test(row.readingRevision)))) throw new Error('observation');
    return row;
  }

  function table(headings, rows) {
    const element = make('table');
    const head = make('thead'), title = make('tr'), body = make('tbody');
    for (const heading of headings) {
      const cell = make('th', heading);
      cell.scope = 'col';
      title.append(cell);
    }
    head.append(title);
    for (const row of rows) {
      const tr = make('tr');
      for (const content of row) {
        const td = make('td');
        td.append(content);
        tr.append(td);
      }
      body.append(tr);
    }
    element.append(head, body);
    return element;
  }

  function caption(row) {
    return `${tracks[row.track]} · ${row.period} 个月`;
  }

  function editable(action, row) {
    return action === 'observation.record' ? row.state === 'empty' : row.state !== 'empty' && row.readingRevision !== '11';
  }

  function makeReadingControl(metric, title, index, previous) {
    const presence = make('select'), reading = make('input'), controls = make('div');
    presence.setAttribute('aria-label', `${title}登记状态`);
    option(presence, '请选择', '');
    option(presence, '实测', 'present');
    option(presence, '缺测', 'missing');
    presence.value = previous?.presence || '';
    reading.type = 'text';
    reading.maxLength = index < 5 ? 14 : 128;
    reading.setAttribute('aria-label', `${title}读数`);
    if (index < 5) reading.inputMode = 'decimal';
    reading.value = previous?.reading || '';
    reading.hidden = presence.value !== 'present';
    reading.disabled = reading.hidden;
    presence.addEventListener('change', () => {
      reading.hidden = presence.value !== 'present';
      reading.disabled = reading.hidden;
      if (reading.hidden) reading.value = '';
    });
    controls.append(presence, reading);
    return { metric, title, index, presence, reading, controls };
  }

  async function editObservation(state, selected) {
    const request = ++state.selection;
    state.current = undefined;
    state.editor.replaceChildren();
    state.status.textContent = `正在读取${caption(selected)}的记录…`;
    try {
      const records = await query(observationApp, `$id = "${selected.id}" limit 2`, observationFields);
      const row = observation(records[0]);
      if (records.length !== 1 || row.id !== selected.id || row.key !== selected.key || row.revision !== selected.revision ||
          row.track !== selected.track || row.period !== selected.period || !editable(state.action, row)) throw new Error('stale');
      const history = latestReading(records[0], row.readingRevision, row.date);
      if (screen !== state || state.selection !== request) return;
      const previous = state.action === 'observation.revise' ? history : null;
      const controls = metrics.map(([metric, label], index) => makeReadingControl(metric, label, index, previous?.[index]));
      const date = make('input'), dateLabel = make('label', '实际观测日');
      date.type = 'date';
      date.value = previous ? row.date : localDate();
      dateLabel.append(date);
      const reason = make('input'), reasonLabel = make('label', '修订原因');
      reason.type = 'text';
      reason.maxLength = 128;
      reasonLabel.append(reason);
      reasonLabel.hidden = !previous;
      state.editor.append(make('h3', caption(row)), make('p', previous
        ? `上次观测 ${row.date} · 读数第 ${row.readingRevision} 版。修订会保留旧读数。` : '每项请选择实测或缺测。至少登记一项读数。'),
      dateLabel, table(previous ? ['指标', '上次读数', '本次读数'] : ['指标', '本次读数'], controls.map((control, index) =>
        [control.title, ...(previous ? [previous[index].reading || '缺测'] : []), control.controls])), reasonLabel);
      state.current = { row, controls, date, reason };
      state.editor.scrollIntoView?.({ block: 'nearest' });
      state.status.textContent = '核对本次读数后保存申请。';
    } catch {
      if (screen === state && state.selection === request) state.status.textContent = '所选记录已变化或暂时无法读取，请重新载入计划。';
    }
  }

  async function loadPlan(state) {
    const request = ++state.load;
    state.selection++;
    state.current = undefined;
    state.batch = undefined;
    state.calendar.replaceChildren();
    state.editor.replaceChildren();
    state.status.textContent = '正在读取双轨观测计划…';
    try {
      const batch = await readBatch();
      const raws = await query(observationApp, `batch_record_key = "${pilot}" limit 13`, observationFields.slice(0, -1));
      const rows = raws.map(observation);
      const check = await readBatch();
      if (check.id !== batch.id || check.revision !== batch.revision || rows.length !== 12 ||
          new Set(rows.map(row => `${row.track}/${row.period}`)).size !== 12 ||
          new Set(rows.map(row => row.id)).size !== 12 || new Set(rows.map(row => row.key)).size !== 12) throw new Error('schedule');
      if (screen !== state || state.load !== request) return;
      state.batch = batch;
      const today = localDate();
      const entries = rows.sort((a, b) => a.due.localeCompare(b.due) || a.track.localeCompare(b.track)).map(row => {
        const button = make('button', actions[state.action]);
        button.type = 'button';
        button.setAttribute('aria-label', `${actions[state.action]} ${caption(row)}`);
        button.disabled = !editable(state.action, row);
        button.addEventListener('click', () => {
          if (!state.current || window.confirm('切换期次会清除当前录入，继续吗？')) return editObservation(state, row);
        });
        const status = row.state === 'empty' && row.due <= today ? (row.due === today ? '今日到期 · 待观测' : '已到期 · 待观测') : states[row.state];
        return [tracks[row.track], row.period + ' 个月', row.due, status, button];
      });
      state.calendar.append(make('h3', `${batch.product} · 计划第 ${batch.version} 版`),
        table(['轨道', '期次', '计划日期', '状态', '操作'], entries));
      state.status.textContent = entries.some(entry => !entry[4].disabled) ? '选择一个观测期次。' : '当前计划没有可操作的期次。';
    } catch {
      if (screen === state && state.load === request) state.status.textContent = '计划读取失败或期次不完整，请重新载入。';
    }
  }

  function create(event) {
    screen = undefined;
    if (!supports(event.record)) return event;
    clear(event.record);
    hideFields();
    const actor = kintone.getLoginUser().code, action = roles[actor];
    const root = panel(actions[action] || '稳定性观测');
    if (!root) return event;
    const status = make('p');
    status.setAttribute('aria-live', 'polite');
    if (!action) {
      status.textContent = '当前账号没有样本的登记或修订角色。';
      root.append(status);
      return event;
    }
    const refresh = make('button', '重新载入计划'), calendar = make('div'), editor = make('div');
    refresh.type = 'button';
    const state = { actor, action, status, calendar, editor, load: 0, selection: 0 };
    screen = state;
    refresh.addEventListener('click', () => {
      if (!state.current || window.confirm('重新载入会清除当前录入，继续吗？')) loadPlan(state);
    });
    root.append(refresh, status, calendar, editor);
    loadPlan(state);
    return event;
  }

  function submission(event) {
    if (!supports(event.record)) return event;
    const state = screen, record = event.record;
    clear(record);
    if (!state?.current || !state.batch || state.actor !== kintone.getLoginUser().code) {
      event.error = '请先选择并读取一个可操作的观测期次。';
      return event;
    }
    const { row, controls, date, reason } = state.current;
    const fail = message => {
      event.error = message;
      state.status.textContent = message;
      return event;
    };
    if (!validDate(date.value)) return fail('请填写有效的实际观测日。');
    const readings = [];
    for (const { metric, title, index, presence, reading } of controls) {
      if (presence.value === 'missing') readings.push({ metric, presence: 'missing' });
      else if (presence.value === 'present') {
        const text = reading.value.trim();
        const normalized = index < 5 ? decimal(text) : text;
        if (!normalized || [...normalized].length > 128) return fail(`请填写有效的${title}读数。`);
        readings.push({ metric, presence: 'present', [index < 5 ? 'numeric_value' : 'text_value']: normalized });
      } else return fail(`请选择${title}的登记状态。`);
    }
    if (readings.every(reading => reading.presence === 'missing')) return fail('请至少填写一项实测读数。');
    const revisionReason = state.action === 'observation.revise' ? reason.value.trim() : '';
    if (state.action === 'observation.revise' && (!revisionReason || [...revisionReason].length > 128)) return fail('请填写修订原因。');
    const values = {
      action: state.action, batch_id: state.batch.id, batch_revision: state.batch.revision, observation_id: row.id,
      observation_revision: row.revision, measured_date: date.value, readings_json: JSON.stringify(readings), reason: revisionReason,
    };
    for (const [key, entry] of Object.entries(values)) record[key].value = entry;
    return event;
  }

  function detail(event) {
    screen = undefined;
    const record = event.record;
    if (!supports(record)) return event;
    hideFields();
    const status = value(record, 'result_status');
    const action = value(record, 'action');
    const root = panel(actions[action] || '稳定性观测申请');
    if (!root) return event;
    root.append(make('p', status || '申请已登记，等待处理。刷新此页可以查看处理结果。'));
    const measured = value(record, 'measured_date');
    if (validDate(measured)) root.append(make('p', `实际观测日 ${measured}`));
    const reason = value(record, 'reason');
    if (reason) root.append(make('p', `修订原因 ${reason}`));
    const observationId = value(record, 'observation_id');
    const link = `${origin}/k/${observationApp}/show#record=${observationId}`;
    const actor = kintone.getLoginUser().code;
    if (status === '已完成' && id(observationId) && sha(value(record, 'result_observation_key')) && value(record, 'result_link') === link) {
      const result = make('a', '查看观测结果和修订历史');
      result.href = link;
      root.append(result);
    } else if (status?.startsWith('未处理：') && roles[actor] === action && value(record, 'Created_by')?.code === actor &&
        value(record, '$revision') === '2' && sha(value(record, 'result_operation_key'))) {
      const retry = make('a', '载入当前版本并重新申请');
      retry.href = `${origin}/k/${appId()}/edit`;
      root.append(retry);
    }
    return event;
  }

  kintone.events.on('app.record.create.show', create);
  kintone.events.on('app.record.create.submit', submission);
  kintone.events.on('app.record.edit.show', event => {
    screen = undefined;
    if (supports(event.record)) hideFields();
    return event;
  });
  kintone.events.on('app.record.detail.show', detail);
}());
