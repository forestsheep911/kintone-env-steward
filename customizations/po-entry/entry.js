(function () {
  'use strict';

  const origin = 'https://ndxlpzp2vhiq.cybozu.com';
  if (location.origin !== origin) return;

  const groupKey = 'SYN-NATIVE-PO';
  const rootId = 'steward-po-entry';
  const factKinds = { order: '订单', booking: '入账', receivable: '应收' };
  const keys = Object.fromEntries(Object.keys(factKinds).map(kind => [kind, `${groupKey}-${kind.toUpperCase()}`]));
  const qualification = { unassessed: '待判定', unsettled: '待结清', ineligible: '金额不一致', eligible: '满足释放资格' };
  const roleActions = { steward_test_requester: 'po.reconcile', steward_test_operator: 'fact.amend' };
  const actionNames = { 'po.reconcile': '对账申请', 'fact.amend': '事实更正申请' };
  const alreadyAssessed = '未重复判定：当前事实已完成资格判定，请查看 PO 对账结果。';
  const retryable = new Set([
    '未处理：PO 或金额事实版本已更新，请重新读取后提交。',
    '未处理：判定日期早于最近一次判定，请更正后重新提交。',
    '未更正：新金额和结清状态与当前事实相同。',
  ]);
  const inputs = ['action', 'group_id', 'group_revision', 'fact_id', 'fact_revision', 'amount', 'settlement'];
  const results = ['result_status', 'result_operation_key', 'result_po_key', 'result_link'];
  const groupFields = ['record_key', 'currency', 'state', 'decision_date', '$id', '$revision'];
  const factFields = ['record_key', 'po_key', 'kind', 'amount', 'settlement', '$id', '$revision'];
  const value = (record, key) => record?.[key]?.value;
  const id = (input) => typeof input === 'string' && /^[1-9][0-9]{0,19}$/.test(input);
  const ownApp = () => String(kintone.app.getId());
  const supports = (record) => [...inputs, 'business_date', ...results].every(key => record?.[key]) &&
    id(ownApp()) && !['67', '68', '69'].includes(ownApp());
  let screen;

  function make(tag, text) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    return element;
  }

  function label(text, control) {
    const item = make('label', text);
    item.append(control);
    return item;
  }

  function option(control, text, key) {
    const item = make('option', text);
    item.value = key;
    control.append(item);
  }

  function panel(title, description) {
    document.getElementById(rootId)?.remove();
    const menu = kintone.app.record.getHeaderMenuSpaceElement();
    if (!menu) return null;
    const root = make('section');
    root.id = rootId;
    const style = make('style');
    style.textContent = '#steward-po-entry{box-sizing:border-box;max-width:980px;margin:10px 0;padding:16px 20px;border:1px solid #becfdb;border-radius:8px;background:#f6f9fc;color:#203a48;line-height:1.55}#steward-po-entry h2{margin:0;font-size:18px}#steward-po-entry p{margin:6px 0;white-space:normal}#steward-po-entry label{display:inline-flex;align-items:center;gap:6px;margin:8px 14px 4px 0}#steward-po-entry button,#steward-po-entry select,#steward-po-entry input{font:inherit;padding:4px 8px}#steward-po-entry [role=status]{font-weight:600}#steward-po-entry [hidden]{display:none}';
    root.append(style, make('h2', title), make('p', description));
    menu.append(root);
    return root;
  }

  function cents(text) {
    if (typeof text !== 'string' || !/^(0|[1-9][0-9]{0,8})(\.[0-9]{1,2})?$/.test(text)) return null;
    const [whole, fraction = ''] = text.split('.');
    return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  }

  function money(amount) {
    const absolute = amount < 0n ? -amount : amount;
    return `${amount < 0n ? '−' : ''}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, '0')}`;
  }

  function validDate(text) {
    if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text) ||
        text < '1900-01-01' || text > '2200-12-31') return false;
    const time = new Date(text + 'T00:00:00Z');
    return !Number.isNaN(time.valueOf()) && time.toISOString().slice(0, 10) === text;
  }

  function readGroup(record) {
    const group = {
      id: value(record, '$id'), revision: value(record, '$revision'),
      state: value(record, 'state'), date: value(record, 'decision_date') || '',
    };
    if (value(record, 'record_key') !== groupKey || value(record, 'currency') !== 'CNY' ||
        !id(group.id) || !id(group.revision) || !Object.hasOwn(qualification, group.state) ||
        group.state !== 'unassessed' && !validDate(group.date)) throw new Error('group');
    return group;
  }

  function readFact(record) {
    const row = {
      key: value(record, 'record_key'), kind: value(record, 'kind'),
      id: value(record, '$id'), revision: value(record, '$revision'),
      amount: cents(value(record, 'amount')), settlement: value(record, 'settlement'),
    };
    if (!Object.hasOwn(keys, row.kind) || row.key !== keys[row.kind] ||
        value(record, 'po_key') !== groupKey || !id(row.id) || !id(row.revision) || row.amount === null ||
        (row.kind === 'receivable' ? !['settled', 'unsettled'].includes(row.settlement) : row.settlement !== 'not_applicable')) {
      throw new Error('fact');
    }
    return row;
  }

  function summarize(rows) {
    const [order, booking, receivable] = ['order', 'booking', 'receivable']
      .map(kind => rows.find(row => row.kind === kind).amount);
    const unpaid = rows.filter(row => row.kind === 'receivable' && row.settlement === 'unsettled').length;
    const outcome = unpaid ? 'unsettled' : order === booking && order === receivable ? 'eligible' : 'ineligible';
    return `订单 ${money(order)}、入账 ${money(booking)}、应收 ${money(receivable)} CNY。入账与订单差额 ${money(booking - order)}，应收与订单差额 ${money(receivable - order)}。未结清应收 ${unpaid} 条，${qualification[outcome]}。`;
  }

  function clearRefs(record) {
    for (const key of inputs) record[key].value = '';
  }

  function hideMachineFields() {
    for (const key of [...inputs, ...results]) kintone.app.record.setFieldShown(key, false);
  }

  async function rows(app, query, fields) {
    const reply = await kintone.api(kintone.api.url('/k/v1/records.json', true), 'GET', { app, query, fields, totalCount: true });
    if (!Array.isArray(reply?.records) || String(reply.records.length) !== reply.totalCount) throw new Error('incomplete');
    return reply.records;
  }

  function choice(state) {
    if (!state?.group || !state.facts) return { message: '请先读取完整的当前金额事实。' };
    if (state.action === 'po.reconcile') {
      if (state.group.state !== 'unassessed') return { message: '当前依据已有判定。金额或结清状态变化时，请提交事实更正。' };
      return { preview: state.facts };
    }
    const selected = state.facts.find(row => row.key === state.fact.value);
    if (!selected) return { message: '请选择要更正的金额事实。' };
    const amount = cents(state.amount.value.trim());
    if (amount === null) return { message: '请输入有效的非负金额，最多两位小数。' };
    const settlement = selected.kind === 'receivable' ? state.settlement.value : 'not_applicable';
    if (selected.kind === 'receivable' && !['settled', 'unsettled'].includes(settlement)) {
      return { message: '请选择应收事实的结清状态。' };
    }
    if (selected.amount === amount && selected.settlement === settlement) {
      return { message: '更正后金额或结清状态至少有一项发生变化。' };
    }
    return { selected, amount, settlement, preview: state.facts.map(row =>
      row === selected ? { ...row, amount, settlement } : row) };
  }

  function render(state) {
    const picked = state.facts?.find(row => row.key === state.fact.value);
    state.settlementLabel.hidden = picked?.kind !== 'receivable';
    const result = choice(state);
    state.status.textContent = result.message || `预计处理后：${summarize(result.preview)}执行时会复核所选版本。`;
  }

  function showCreate(event) {
    screen = undefined;
    const record = event.record;
    if (!supports(record)) return event;
    clearRefs(record);
    hideMachineFields();
    const actor = kintone.getLoginUser().code;
    const action = Object.hasOwn(roleActions, actor) ? roleActions[actor] : null;
    const root = panel(actionNames[action] || 'PO 对账', '读取合成样本，核对三方金额和未结清数，再填写业务日期。保存只登记申请，执行结果在申请详情查看。');
    if (!root) return event;
    const status = make('p', action ? '请先读取当前对账组。' : '当前账号没有本样本的申请角色。');
    status.setAttribute('role', 'status');
    if (!action) {
      root.append(status);
      return event;
    }
    const load = make('button', '读取当前对账组');
    load.type = 'button';
    const summary = make('p');
    const fact = make('select');
    const amount = make('input');
    amount.type = 'text';
    amount.inputMode = 'decimal';
    const settlement = make('select');
    option(settlement, '请选择', '');
    option(settlement, '未结清', 'unsettled');
    option(settlement, '已结清', 'settled');
    const settlementLabel = label('结清状态', settlement);
    settlementLabel.hidden = true;
    const state = { app: ownApp(), actor, action, fact, amount, settlement, settlementLabel, status, loading: 0 };
    screen = state;
    root.append(load, summary);
    if (action === 'fact.amend') root.append(label('更正事实', fact), label('更正后金额（CNY）', amount), settlementLabel);
    root.append(status);
    fact.addEventListener('change', () => {
      const selected = state.facts?.find(row => row.key === fact.value);
      amount.value = selected ? money(selected.amount) : '';
      settlement.value = selected?.kind === 'receivable' ? selected.settlement : '';
      render(state);
    });
    amount.addEventListener('input', () => render(state));
    settlement.addEventListener('change', () => render(state));

    load.addEventListener('click', async () => {
      const loading = ++state.loading;
      state.group = undefined;
      state.facts = undefined;
      fact.textContent = '';
      option(fact, '请选择', '');
      fact.value = '';
      amount.value = '';
      settlement.value = '';
      settlementLabel.hidden = true;
      summary.textContent = '';
      status.textContent = '正在读取对账组与金额事实…';
      const current = () => screen === state && root.isConnected && state.loading === loading;
      try {
        const query = `record_key = "${groupKey}" limit 2`;
        const groups = await rows(67, query, groupFields);
        if (!current()) return;
        if (groups.length !== 1) throw new Error('group count');
        const group = readGroup(groups[0]);
        const facts = (await rows(68, `po_key = "${groupKey}" limit 4`, factFields)).map(readFact);
        if (!current()) return;
        if (facts.length !== 3 || new Set(facts.map(row => row.kind)).size !== 3 ||
            new Set(facts.map(row => row.id)).size !== 3) throw new Error('fact count');
        const checked = await rows(67, query, groupFields);
        if (!current()) return;
        if (checked.length !== 1 || value(checked[0], '$id') !== group.id || value(checked[0], '$revision') !== group.revision) {
          throw new Error('changed');
        }
        state.group = group;
        state.facts = facts;
        for (const row of facts) {
          option(fact, `${factKinds[row.kind]} · ${money(row.amount)} CNY`, row.key);
        }
        summary.textContent = `当前记录：${qualification[group.state]}。本次读取：${summarize(facts)}`;
        render(state);
      } catch (_) {
        if (current()) status.textContent = '无法核对完整的订单、入账、应收事实，或读取期间已有变更。请重新读取。';
      }
    });
    return event;
  }

  function submit(event) {
    const record = event.record;
    if (!supports(record)) return event;
    clearRefs(record);
    const state = screen?.app === ownApp() && screen.actor === kintone.getLoginUser().code ? screen : null;
    const result = choice(state);
    const date = value(record, 'business_date');
    if (result.message) event.error = result.message;
    else if (!validDate(date)) event.error = '请选择有效的业务日期。';
    else if (date < state.group.date) event.error = '业务日期不能早于上次判定日期。';
    else {
      record.action.value = state.action;
      record.group_id.value = state.group.id;
      record.group_revision.value = state.group.revision;
      if (result.selected) {
        record.fact_id.value = result.selected.id;
        record.fact_revision.value = result.selected.revision;
        record.amount.value = money(result.amount);
        record.settlement.value = result.selected.kind === 'receivable' ? result.settlement : '';
      }
    }
    return event;
  }

  function showDetail(event) {
    screen = undefined;
    const record = event.record;
    if (!supports(record)) return event;
    hideMachineFields();
    const status = value(record, 'result_status');
    const action = value(record, 'action');
    const root = panel(actionNames[action] || 'PO 对账申请', status || '申请已登记。等待处理，可刷新此页查看结果。');
    const amount = cents(value(record, 'amount'));
    const settlement = value(record, 'settlement');
    if (root && action === 'fact.amend' && amount !== null) {
      const state = settlement === 'settled' ? '，已结清' : settlement === 'unsettled' ? '，未结清' : '';
      root.append(make('p', `申请更正为 ${money(amount)} CNY${state}。`));
    }
    const group = value(record, 'group_id');
    const link = `${origin}/k/67/show#record=${group}`;
    if (root && status === '已完成' && value(record, 'result_po_key') === groupKey && id(group) &&
        value(record, 'result_link') === link) {
      const anchor = make('a', '查看对账结果');
      anchor.href = link;
      root.append(anchor);
    }
    const actor = kintone.getLoginUser().code;
    if (root && roleActions[actor] === action && value(record, 'Created_by')?.code === actor &&
        value(record, '$revision') === '2' && /^[a-f0-9]{64}$/.test(value(record, 'result_operation_key') || '')) {
      if (status === alreadyAssessed && action === 'po.reconcile' && id(group)) {
        const anchor = make('a', '查看当前对账结果');
        anchor.href = link;
        root.append(anchor);
      } else if (retryable.has(status)) {
        const anchor = make('a', '重新读取并新建申请');
        anchor.href = `${origin}/k/${ownApp()}/edit`;
        root.append(anchor);
      }
    }
    return event;
  }

  kintone.events.on('app.record.create.show', showCreate);
  kintone.events.on('app.record.create.submit', submit);
  kintone.events.on('app.record.edit.show', event => {
    screen = undefined;
    if (supports(event.record)) hideMachineFields();
    return event;
  });
  kintone.events.on('app.record.detail.show', showDetail);
}());
