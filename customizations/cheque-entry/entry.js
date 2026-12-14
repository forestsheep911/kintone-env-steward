(function () {
  'use strict';

  const origin = 'https://ndxlpzp2vhiq.cybozu.com';
  if (location.origin !== origin) return;

  const rootId = 'steward-cheque-entry';
  const contractKey = 'SYN-NATIVE-CHQ';
  const chequeKeys = ['SYN-NATIVE-CHQ-1', 'SYN-NATIVE-CHQ-2'];
  const refs = ['cheque_id', 'cheque_revision', 'contract_revision'];
  const resultFields = ['result_status', 'result_operation_key', 'result_cheque_key', 'result_link'];
  const required = ['action', ...refs, 'business_date', 'void_reason', ...resultFields];
  const balanceFields = ['paid_amount', 'reserved_amount', 'available_amount'];
  const balanceNames = ['已付', '占用', '可用'];
  const states = { draft: '待开具', issued: '已开具', cashed: '已兑付', void: '已作废' };
  const transitions = {
    'cheque.issue': { label: '开具', from: 'draft', delta: [0n, 1n, -1n] },
    'cheque.cash': { label: '兑付', from: 'issued', delta: [1n, -1n, 0n] },
    'cheque.void': { label: '作废', from: 'issued', delta: [0n, -1n, 1n] },
  };
  const roleActions = {
    steward_test_requester: ['cheque.issue'],
    steward_test_operator: ['cheque.cash', 'cheque.void'],
  };
  const refusalStatuses = new Set([
    '未处理：支票或合同版本已更新，请重新读取后提交。',
    '未开具：合同可用金额不足，请重新核对余额。',
    '未开具：该支票已不处于草稿状态，请重新读取。',
    '未处理：该支票已不处于已开具状态，请重新读取。',
    '未处理：业务日期早于开具日期，请更正后重新提交。',
    '未开具：支票金额必须大于零，请核对草稿。',
  ]);
  const value = (record, code) => record?.[code]?.value;
  const ownApp = () => String(kintone.app.getId());
  const id = (number) => typeof number === 'string' && /^[1-9][0-9]{0,19}$/.test(number);
  const supported = (record) => required.every((code) => record?.[code]) &&
    id(ownApp()) && !['64', '65', '66'].includes(ownApp());
  let screen;

  function make(tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }

  function select(label) {
    const container = make('label', label);
    const control = make('select');
    container.append(control);
    return { container, control };
  }

  function addOption(control, label, value) {
    const option = make('option', label);
    option.value = value;
    control.append(option);
  }

  function panel(title, help) {
    document.getElementById(rootId)?.remove();
    const header = kintone.app.record.getHeaderMenuSpaceElement();
    if (!header) return null;
    const root = make('section');
    root.id = rootId;
    const style = make('style');
    style.textContent = '#steward-cheque-entry{box-sizing:border-box;max-width:960px;margin:10px 0;padding:16px 20px;border:1px solid #bdd0dc;border-radius:8px;background:#f4f9fc;color:#203743;line-height:1.5}#steward-cheque-entry h2{margin:0;font-size:18px}#steward-cheque-entry p{margin:6px 0;white-space:normal}#steward-cheque-entry label{display:inline-flex;align-items:center;gap:6px;margin:6px 12px 6px 0}#steward-cheque-entry select,#steward-cheque-entry button,#steward-cheque-entry a{font:inherit;padding:4px 8px}#steward-cheque-entry [role=status]{font-weight:600}';
    root.append(style, make('h2', title), make('p', help));
    header.append(root);
    return root;
  }

  function cents(text) {
    if (typeof text !== 'string' || !/^(0|[1-9][0-9]{0,9})(\.[0-9]{1,2})?$/.test(text)) return null;
    const [whole, fraction = ''] = text.split('.');
    return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  }

  function display(amount) {
    return `${amount / 100n}.${(amount % 100n).toString().padStart(2, '0')}`;
  }

  function balances(values) {
    return balanceNames.map((name, index) => `${name} ${display(values[index])}`).join('、') + ' CNY';
  }

  function validDate(date) {
    if (typeof date !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date) ||
        date < '1900-01-01' || date > '2200-12-31') return false;
    const parsed = new Date(date + 'T00:00:00Z');
    return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date;
  }

  function readContract(row) {
    const revision = value(row, '$revision');
    const values = balanceFields.map((code) => cents(value(row, code)));
    const limit = cents(value(row, 'limit_amount'));
    if (value(row, 'record_key') !== contractKey || value(row, 'currency') !== 'CNY' ||
        !id(revision) || values.includes(null) || limit === null ||
        values.reduce((sum, amount) => sum + amount, 0n) !== limit) throw new Error('contract');
    return { revision, values };
  }

  function readCheque(row) {
    const key = value(row, 'record_key');
    const rowId = value(row, '$id');
    const revision = value(row, '$revision');
    const state = value(row, 'state');
    const amount = cents(value(row, 'amount'));
    const issued = value(row, 'issued_date');
    if (!chequeKeys.includes(key) || value(row, 'contract_key') !== contractKey || !id(rowId) ||
        !id(revision) || !Object.hasOwn(states, state) || amount === null ||
        state === 'issued' && !validDate(issued)) throw new Error('cheque');
    return { key, id: rowId, revision, state, amount, issued };
  }

  async function fetchRows(app, query, fields) {
    const response = await kintone.api(kintone.api.url('/k/v1/records.json', true), 'GET', { app, query, fields });
    if (!Array.isArray(response?.records)) throw new Error('records');
    return response.records;
  }

  function clearRefs(record) {
    for (const code of ['action', ...refs]) record[code].value = '';
  }

  function setVisibility(editing, voiding = false) {
    for (const code of ['action', ...refs, ...resultFields]) kintone.app.record.setFieldShown(code, false);
    kintone.app.record.setFieldShown('void_reason', !editing || voiding);
  }

  function selection(state, key = state?.cheque.value) {
    const action = state?.action.value;
    const cheque = state?.cheques?.get(key);
    const transition = transitions[action];
    if (!state?.actions.includes(action) || !transition || !cheque || cheque.state !== transition.from) return null;
    const current = state.contract.values;
    const next = current.map((amount, index) => amount + transition.delta[index] * cheque.amount);
    if (cheque.amount <= 0n || next.some((amount) => amount < 0n)) return null;
    return { action, cheque, next, revision: state.contract.revision };
  }

  function render(state) {
    const choice = selection(state);
    for (const option of state.cheque.children) {
      if (option.value) option.disabled = !selection(state, option.value);
    }
    setVisibility(true, state.action.value === 'cheque.void');
    state.status.textContent = choice
      ? `票面金额 ${display(choice.cheque.amount)} CNY。预计处理后 ${balances(choice.next)}。提交后会按最新版本复核。`
      : '请选择符合当前操作和余额的票据。';
  }

  function showCreate(event) {
    screen = undefined;
    const record = event.record;
    if (!supported(record)) return event;
    clearRefs(record);
    setVisibility(true);

    const root = panel('合成支票处理申请', '选择操作和票据，核对金额变化，再填写业务日期。保存只登记申请，处理结果在申请详情查看。');
    if (!root) return event;
    const actor = kintone.getLoginUser().code;
    const actions = Object.hasOwn(roleActions, actor) ? roleActions[actor] : [];
    const status = make('p');
    status.setAttribute('role', 'status');
    if (!actions.length) {
      status.textContent = '当前账号没有本样本的申请角色。';
      root.append(status);
      return event;
    }

    const action = select('操作');
    const cheque = select('票据');
    addOption(action.control, '请选择', '');
    addOption(cheque.control, '请选择', '');
    for (const actionId of actions) addOption(action.control, transitions[actionId].label, actionId);
    const load = make('button', '读取当前票据');
    load.type = 'button';
    const balance = make('p');
    const state = { app: ownApp(), actor, root, actions, action: action.control, cheque: cheque.control, status, balance, loadVersion: 0 };
    screen = state;
    root.append(load, balance, action.container, cheque.container, status);

    action.control.addEventListener('change', () => {
      cheque.control.value = '';
      render(state);
    });
    cheque.control.addEventListener('change', () => render(state));
    async function loadCurrent() {
      const version = ++state.loadVersion;
      state.contract = undefined;
      state.cheques = undefined;
      action.control.value = '';
      cheque.control.textContent = '';
      addOption(cheque.control, '请选择', '');
      balance.textContent = '';
      setVisibility(true);
      status.textContent = '正在读取合同和票据…';
      const currentScreen = () => screen === state && root.isConnected && state.loadVersion === version;
      try {
        const contractRows = await fetchRows(64, `record_key = "${contractKey}" limit 2`, ['record_key', 'currency', 'limit_amount', ...balanceFields, '$revision']);
        if (!currentScreen()) return;
        if (contractRows.length !== 1) throw new Error('contract count');
        const contract = readContract(contractRows[0]);
        const tickets = await fetchRows(65, `record_key in ("${chequeKeys.join('", "')}") limit 3`, ['record_key', 'contract_key', 'amount', 'state', 'issued_date', '$id', '$revision']);
        if (!currentScreen()) return;
        const rows = tickets.map(readCheque);
        if (rows.length !== chequeKeys.length || new Set(rows.map(({ key }) => key)).size !== chequeKeys.length ||
            new Set(rows.map(({ id }) => id)).size !== rows.length) throw new Error('cheque count');
        state.contract = contract;
        state.cheques = new Map(rows.map((row) => [row.key, row]));
        for (const row of rows) {
          addOption(cheque.control, `${row.key} · ${states[row.state]} · ${display(row.amount)} CNY`, row.key);
        }
        balance.textContent = `合同 ${contractKey} 当前 ${balances(contract.values)}。`;
        render(state);
      } catch (_) {
        if (currentScreen()) status.textContent = '无法核对当前合同和票据。确认权限后重新读取。';
      }
    }
    load.addEventListener('click', loadCurrent);
    status.textContent = '请先读取当前票据。';
    return event;
  }

  function submit(event) {
    const record = event.record;
    if (!supported(record)) return event;
    clearRefs(record);
    const choice = screen?.app === ownApp() && screen.actor === kintone.getLoginUser().code ? selection(screen) : null;
    if (!choice) {
      event.error = '请读取当前票据，并重新选择有效的操作和票据。';
      return event;
    }
    const date = value(record, 'business_date');
    const reason = String(value(record, 'void_reason') ?? '').trim();
    if (!validDate(date)) event.error = '请选择有效的业务日期。';
    else if (choice.action !== 'cheque.issue' && date < choice.cheque.issued) event.error = '业务日期不能早于开具日期。';
    else if (choice.action === 'cheque.void' && (!reason || [...reason].length > 255 || /[\r\n]/.test(reason))) event.error = '请用一行填写作废原因，最多 255 个字符。';
    else {
      record.action.value = choice.action;
      record.cheque_id.value = choice.cheque.id;
      record.cheque_revision.value = choice.cheque.revision;
      record.contract_revision.value = choice.revision;
      record.void_reason.value = choice.action === 'cheque.void' ? reason : '';
    }
    return event;
  }

  function showDetail(event) {
    screen = undefined;
    const record = event.record;
    if (!supported(record)) return event;
    setVisibility(false, value(record, 'action') === 'cheque.void');
    const status = value(record, 'result_status');
    const root = panel('合成支票申请', status || '申请已登记。等待处理，可刷新此页查看结果。');
    const key = value(record, 'result_cheque_key');
    const rowId = value(record, 'cheque_id');
    const url = `${origin}/k/65/show#record=${rowId}`;
    if (root && status === '已完成' && chequeKeys.includes(key) && id(rowId) && value(record, 'result_link') === url) {
      const link = make('a', '查看票据结果');
      link.href = url;
      root.append(link);
    }
    const owner = kintone.getLoginUser().code;
    if (root && refusalStatuses.has(status) && value(record, 'Created_by')?.code === owner &&
        roleActions[owner]?.includes(value(record, 'action')) && value(record, '$revision') === '2' &&
        /^[a-f0-9]{64}$/.test(value(record, 'result_operation_key') || '')) {
      const retry = make('a', '重新读取票据并新建申请');
      retry.href = `${origin}/k/${ownApp()}/edit`;
      root.append(retry);
    }
    return event;
  }

  kintone.events.on('app.record.create.show', showCreate);
  kintone.events.on('app.record.create.submit', submit);
  kintone.events.on('app.record.detail.show', showDetail);
}());
