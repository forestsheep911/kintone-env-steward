(function () {
  'use strict';

  const origin = 'https://ndxlpzp2vhiq.cybozu.com';
  if (location.origin !== origin) return;
  const rootId = 'steward-allocation-entry', month = '2026-11';
  const projects = {
    'SYN-NATIVE-ALLOC-ALPHA': { label: '合成项目甲', declaration: 'SYN-NATIVE-ALLOC-ALPHA-NOV26' },
    'SYN-NATIVE-ALLOC-BETA': { label: '合成项目乙', declaration: 'SYN-NATIVE-ALLOC-BETA-NOV26' },
  };
  const employees = { 'SYN-NATIVE-ALLOC-E1': '合成员工甲', 'SYN-NATIVE-ALLOC-E2': '合成员工乙' };
  const employeeKeys = Object.keys(employees), lines = ['L1', 'L2'];
  const requester = 'steward_test_requester', coordinator = 'steward_test_operator';
  const actions = { 'allocation.submit': '登记项目月申报', 'allocation.collect': '归集项目分配', 'allocation.replace': '调整已归集分配' };
  const inputs = ['action', 'project_key', 'declaration_id', 'declaration_revision', 'effective_date', 'rows_json', 'summary_basis'];
  const results = ['result_status', 'result_operation_key', 'result_declaration_key', 'result_link'];
  const declarationFields = ['$id', '$revision', 'record_key', 'project_key', 'project_label', 'month', 'state', 'items', 'collected_date'];
  const contributionFields = ['employee_key', 'employee_label', 'declaration_key', 'line_key', 'allocation_rate', 'state', 'month'];
  const summaryFields = ['$id', '$revision', 'employee_key', 'employee_label', 'month', 'total_rate', 'unallocated_rate', 'contribution_count'];
  const value = (record, key) => record?.[key]?.value;
  const id = input => typeof input === 'string' && /^[1-9][0-9]{0,19}$/.test(input);
  const appId = () => String(kintone.app.getId());
  const supports = record => [...inputs, ...results].every(key => record?.[key]) && id(appId()) &&
    !['76', '77', '78', '79'].includes(appId());
  let screen;

  function make(tag, contents) {
    const node = document.createElement(tag);
    if (contents) node.textContent = contents;
    return node;
  }

  function field(label, input) {
    const node = make('label');
    node.append(make('span', label), input);
    return node;
  }

  function option(control, text, key) {
    const node = make('option', text);
    node.value = key;
    control.append(node);
  }

  function panel(title) {
    document.getElementById(rootId)?.remove();
    const host = kintone.app.record.getHeaderMenuSpaceElement();
    if (!host) return null;
    const root = make('section'), style = make('style');
    root.id = rootId;
    style.textContent = `
#steward-allocation-entry{box-sizing:border-box;width:min(940px,100%);margin:12px 0;padding:18px 20px;border:1px solid #b0c4d9;border-radius:8px;background:#f5f9fd;color:#203b5a;line-height:1.5}
#steward-allocation-entry h2,#steward-allocation-entry h3{margin:0 0 8px}
#steward-allocation-entry p{margin:7px 0;white-space:normal}
#steward-allocation-entry label{display:inline-flex;flex-wrap:wrap;align-items:center;gap:8px;margin:8px 14px 8px 0}
#steward-allocation-entry label span{flex-shrink:0}
#steward-allocation-entry table{width:100%;border-collapse:collapse;text-align:left;margin:10px 0}
#steward-allocation-entry th,#steward-allocation-entry td{padding:6px 8px;border-bottom:1px solid #d5e1ef;white-space:normal}
#steward-allocation-entry button,#steward-allocation-entry input,#steward-allocation-entry select{font:inherit;padding:5px 7px;color:inherit}
#steward-allocation-entry input[inputmode=decimal]{width:96px}
#steward-allocation-entry [aria-live]{font-weight:600}
#steward-allocation-entry .steward-allocation-over{color:#8b371e;font-weight:650}
#steward-allocation-entry a{display:inline-block;margin-right:16px}
`;
    root.append(style, make('h2', title));
    host.append(root);
    return root;
  }

  function table(headers, values) {
    const result = make('table'), head = make('thead'), headings = make('tr'), body = make('tbody');
    for (const header of headers) {
      const node = make('th', header);
      node.scope = 'col';
      headings.append(node);
    }
    head.append(headings);
    for (const row of values) {
      const tr = make('tr');
      for (const content of row) {
        const td = make('td');
        td.append(content);
        tr.append(td);
      }
      body.append(tr);
    }
    result.append(head, body);
    return result;
  }

  function dateValid(text) {
    if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text) || text < month + '-01') return false;
    const parsed = new Date(text + 'T00:00:00Z');
    return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === text;
  }

  function amount(text) {
    if (typeof text !== 'string' || !/^-?(0|[1-9][0-9]{0,11})(\.[0-9]{1,3})?$/.test(text)) return null;
    const [whole, fraction = ''] = text.replace(/^-/, '').split('.');
    const scaled = BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, '0'));
    return text.startsWith('-') ? -scaled : scaled;
  }

  function label(amount) {
    const absolute = amount < 0n ? -amount : amount;
    return `${amount < 0n ? '−' : ''}${absolute / 1000n}.${String(absolute % 1000n).padStart(3, '0')}%`;
  }

  async function query(app, filter, fields) {
    const result = await kintone.api(kintone.api.url('/k/v1/records.json', true), 'GET', { app, query: filter, fields, totalCount: true });
    if (!Array.isArray(result?.records) || result.totalCount !== String(result.records.length)) throw new Error('incomplete');
    return result.records;
  }

  const whereDeclarations = Object.values(projects).map(project => `record_key = "${project.declaration}"`).join(' or ') + ' limit 3';
  const whereMonth = `month = "${month}" and (${employeeKeys.map(key => `employee_key = "${key}"`).join(' or ')})`;

  function parseDeclaration(row) {
    const key = value(row, 'project_key'), project = projects[key];
    const data = {
      key, id: value(row, '$id'), revision: value(row, '$revision'), state: value(row, 'state'),
      collected: value(row, 'collected_date') || '', rows: value(row, 'items'),
    };
    if (!Object.hasOwn(projects, key) || project.declaration !== value(row, 'record_key') || project.label !== value(row, 'project_label') ||
        value(row, 'month') !== month || !id(data.id) || !id(data.revision) ||
        !['draft','collected'].includes(data.state) || (data.state === 'collected' && !dateValid(data.collected)) ||
        !Array.isArray(data.rows)) throw new Error('declaration');
    data.rows = data.rows.map(({ value: row }) => ({
      line_key: value(row, 'line_key'), employee_key: value(row, 'employee_key'),
      employee_label: value(row, 'employee_label'), allocation_rate: amount(value(row, 'allocation_rate')),
    }));
    if (data.rows.some(item => !lines.includes(item.line_key) || !Object.hasOwn(employees, item.employee_key) ||
      employees[item.employee_key] !== item.employee_label || item.allocation_rate === null ||
      item.allocation_rate < 0n || item.allocation_rate > 100000n) ||
      new Set(data.rows.map(item => item.line_key)).size !== data.rows.length) throw new Error('invalid rows');
    return data;
  }

  function actualSummaries(contributions, summaries, declarations) {
    return Object.fromEntries(employeeKeys.map(employee => {
      const owned = contributions.filter(row => value(row, 'employee_key') === employee);
      const active = owned.filter(row => value(row, 'state') === 'active');
      const expected = [...declarations.values()].filter(row => row.state === 'collected').flatMap(row =>
        row.rows.filter(item => item.employee_key === employee).map(item => ({ declaration: projects[row.key].declaration, ...item })));
      const seen = new Set(owned.map(row => value(row, 'declaration_key') + ':' + value(row, 'line_key')));
      if (seen.size !== owned.length || owned.some(row => value(row, 'month') !== month ||
          value(row, 'employee_label') !== employees[employee] || !lines.includes(value(row, 'line_key')) ||
          !Object.values(projects).some(project => project.declaration === value(row, 'declaration_key')) ||
          !['active','inactive'].includes(value(row, 'state')) ||
          (value(row, 'state') === 'inactive' && amount(value(row, 'allocation_rate')) !== 0n)) ||
          active.length !== expected.length || expected.some(item => !active.some(row =>
            value(row, 'declaration_key') === item.declaration && value(row, 'line_key') === item.line_key &&
            amount(value(row, 'allocation_rate')) === item.allocation_rate))) throw new Error('contribution');
      const found = summaries.filter(row => value(row, 'employee_key') === employee);
      const total = expected.reduce((sum, row) => sum + row.allocation_rate, 0n);
      if (!found.length && !owned.length) return [employee, { basis: '', total: 0n }];
      const [row] = found;
      const rowId = value(row, '$id'), version = value(row, '$revision');
      if (found.length !== 1 || !id(rowId) || !id(version) || value(row, 'month') !== month ||
          value(row, 'employee_label') !== employees[employee] || amount(value(row, 'total_rate')) !== total ||
          amount(value(row, 'unallocated_rate')) !== 100000n - total ||
          value(row, 'contribution_count') !== String(active.length)) throw new Error('summary');
      return [employee, { basis: rowId + ':' + version, total }];
    }));
  }

  async function load(state) {
    const attempt = ++state.load;
    state.draft = undefined;
    state.data = undefined;
    state.content.replaceChildren();
    state.status.textContent = '正在读取项目与月度汇总…';
    try {
      const raw = await query(76, whereDeclarations, declarationFields);
      const list = raw.map(parseDeclaration);
      const declarations = new Map(list.map(row => [row.key, row]));
      if (declarations.size !== list.length) throw new Error('duplicate');
      let totals;
      if (state.actor === coordinator) {
        const contributions = await query(77, whereMonth + ' limit 10', contributionFields);
        const summaries = await query(78, whereMonth + ' limit 3', summaryFields);
        if ([...contributions, ...summaries].some(row => !Object.hasOwn(employees, value(row, 'employee_key')))) {
          throw new Error('employee');
        }
        totals = actualSummaries(contributions, summaries, declarations);
        const confirm = await query(76, whereDeclarations, declarationFields);
        if (confirm.length !== raw.length || confirm.some(item => !raw.some(old =>
          value(item, '$id') === value(old, '$id') && value(item, '$revision') === value(old, '$revision')))) throw new Error('stale');
      }
      if (screen !== state || state.load !== attempt) return;
      state.data = { declarations, totals };
      renderProjectMenu(state);
    } catch {
      if (screen === state && state.load === attempt) state.status.textContent = '项目与员工月汇总暂时无法完整核对，请重新载入。';
    }
  }

  function renderProjectMenu(state) {
    const menu = make('select'), editor = make('div'), applicant = state.actor === requester;
    option(menu, '请选择项目', '');
    const options = Object.entries(projects).filter(([key]) => applicant
      ? !state.data.declarations.has(key) : state.data.declarations.has(key));
    for (const [key, project] of options) option(menu, project.label, key);
    state.content.append(make('p', `归属月份 ${month}`));
    if (!options.length) {
      state.status.textContent = applicant ? '这两个合成项目已有申报。' : '当前没有可处理的项目申报。';
      return;
    }
    state.content.append(field('项目', menu), editor);
    state.status.textContent = '选择需要办理的项目。';
    let selected = '';
    menu.addEventListener('change', () => {
      if (state.draft?.dirty && !window.confirm('切换项目会清除当前输入，继续吗？')) {
        menu.value = selected;
        return;
      }
      selected = menu.value;
      state.draft = undefined;
      editor.replaceChildren();
      if (Object.hasOwn(projects, selected)) showEditor(state, editor, selected);
    });
  }

  function readRows(controls) {
    const rows = [];
    for (const { line, employee, rate } of controls) {
      if (!employee.value && !rate.value.trim()) continue;
      const scaled = amount(rate.value.trim());
      if (!Object.hasOwn(employees, employee.value) || scaled === null || scaled < 0n || scaled > 100000n) return null;
      const precise = label(scaled).slice(0, -1);
      rows.push({ line_key: line, employee_key: employee.value, allocation_rate: precise });
    }
    return rows;
  }

  function impact(draft, state) {
    draft.preview.replaceChildren();
    const rows = draft.controls ? readRows(draft.controls) : draft.existing.rows.map(item => ({
      employee_key: item.employee_key, allocation_rate: label(item.allocation_rate).slice(0, -1),
    }));
    if (!rows) {
      draft.preview.append(make('p', '请核对员工和 0 至 100% 的占比。'));
      return;
    }
    if (draft.action === 'allocation.submit') {
      if (rows.length) draft.preview.append(make('p', `将登记 ${rows.length} 条分配行，月汇总在归集后更新。`));
      return;
    }
    const entries = employeeKeys.map(key => {
      const before = state.data.totals[key].total;
      const old = draft.action === 'allocation.replace' ? draft.existing.rows.filter(row => row.employee_key === key)
        .reduce((sum, row) => sum + row.allocation_rate, 0n) : 0n;
      const add = rows.filter(row => row.employee_key === key).reduce((sum, row) => sum + amount(row.allocation_rate), 0n);
      const after = before - old + add;
      const status = make('span', after > 100000n ? `超出 ${label(after - 100000n)}` : `剩余 ${label(100000n - after)}`);
      if (after > 100000n) status.className = 'steward-allocation-over';
      return [employees[key], label(before), label(after), label(add - old).slice(0, -1), status];
    });
    draft.preview.append(make('h3', '员工月汇总影响'), table(['员工', '调整前', '预计调整后', '变化（百分点）', '未分配情况'], entries));
  }

  function showEditor(state, host, key) {
    const existing = state.data.declarations.get(key);
    const action = state.actor === requester ? 'allocation.submit' : existing.state === 'draft' ? 'allocation.collect' : 'allocation.replace';
    host.append(make('h3', actions[action]));
    const date = make('input'), rows = existing?.rows ?? [];
    const today = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
    date.type = 'date';
    date.min = existing?.collected || month + '-01';
    date.max = today;
    date.value = today;
    const preview = make('div');
    host.append(field('业务日期', date));
    const draft = { action, project: key, existing, date, preview, dirty: false, today };
    if (action === 'allocation.collect') {
      host.append(table(['来源行', '员工', '分配率'], rows.map(row => [row.line_key, employees[row.employee_key], label(row.allocation_rate)])));
    } else {
      draft.controls = lines.map((line, index) => {
        const original = rows.find(row => row.line_key === line), employee = make('select'), rate = make('input');
        option(employee, '未使用此行', '');
        for (const [key, label] of Object.entries(employees)) option(employee, label, key);
        employee.value = original?.employee_key || '';
        employee.setAttribute('aria-label', `第 ${index + 1} 行员工`);
        rate.type = 'text';
        rate.inputMode = 'decimal';
        rate.maxLength = 7;
        rate.value = original ? label(original.allocation_rate).slice(0, -1) : '';
        rate.setAttribute('aria-label', `第 ${index + 1} 行分配率`);
        employee.addEventListener('change', () => {
          if (!employee.value) rate.value = '';
          draft.dirty = true;
          impact(draft, state);
        });
        rate.addEventListener('input', () => {
          draft.dirty = true;
          impact(draft, state);
        });
        return { line, employee, rate, original };
      });
      const replacing = action === 'allocation.replace';
      host.append(table(
        ['来源行', ...(replacing ? ['原分配'] : []), '员工', '分配率（%）'],
        draft.controls.map(({ line, employee, rate, original }) =>
          [line, ...(replacing ? [original ? `${employees[original.employee_key]} · ${label(original.allocation_rate)}` : '未分配'] : []), employee, rate]),
      ));
    }
    date.addEventListener('change', () => { draft.dirty = true; });
    host.append(preview);
    state.draft = draft;
    impact(draft, state);
    state.status.textContent = '核对分配行和日期后保存申请。';
  }

  function clear(record) {
    for (const key of inputs) record[key].value = '';
  }

  function create(event) {
    screen = undefined;
    if (!supports(event.record)) return event;
    clear(event.record);
    for (const key of [...inputs, ...results]) kintone.app.record.setFieldShown(key, false);
    const actor = kintone.getLoginUser().code;
    const root = panel(actor === requester ? '项目月度申报' : '项目月度归集');
    if (!root) return event;
    const status = make('p'), content = make('div');
    status.setAttribute('aria-live', 'polite');
    if (![requester, coordinator].includes(actor)) {
      root.append(make('p', '当前账号没有此样本的申报或归集角色。'));
      return event;
    }
    const refresh = make('button', '重新载入');
    refresh.type = 'button';
    const state = { actor, status, content, load: 0 };
    screen = state;
    refresh.addEventListener('click', () => {
      if (!state.draft?.dirty || window.confirm('重新载入会清除当前输入，继续吗？')) return load(state);
    });
    root.append(refresh, status, content);
    load(state);
    return event;
  }

  function submit(event) {
    if (!supports(event.record)) return event;
    clear(event.record);
    const current = screen, draft = current?.draft;
    const fail = message => {
      event.error = message;
      if (current) current.status.textContent = message;
      return event;
    };
    if (!draft || current.actor !== kintone.getLoginUser().code) return fail('请先选择项目并核对申报。');
    const date = draft.date.value;
    if (!dateValid(date) || date < draft.date.min || date > draft.today) return fail('请选择有效的业务日期。');
    const rows = draft.controls ? readRows(draft.controls) : [];
    if (!rows || (draft.action === 'allocation.submit' && !rows.length)) return fail('请填写至少一条有效的申报行。');
    if (draft.action === 'allocation.replace' && rows.length === draft.existing.rows.length &&
        rows.every(row => draft.existing.rows.some(prior => prior.line_key === row.line_key &&
          prior.employee_key === row.employee_key && prior.allocation_rate === amount(row.allocation_rate)))) {
      return fail('分配行没有变化。请选择需要调整的员工或比例。');
    }
    if (draft.action === 'allocation.replace' && !rows.length && !window.confirm('本次调整会移除该项目的全部分配行，继续吗？')) {
      return fail('已保留原申请，请核对移除范围。');
    }
    const values = { action: draft.action, project_key: draft.project, declaration_id: draft.existing?.id || '',
      declaration_revision: draft.existing?.revision || '', effective_date: date,
      rows_json: draft.controls ? JSON.stringify(rows) : '',
      summary_basis: current.data.totals ? JSON.stringify(employeeKeys.map(key => current.data.totals[key].basis)) : '' };
    for (const [key, entry] of Object.entries(values)) event.record[key].value = entry;
    return event;
  }

  function detail(event) {
    screen = undefined;
    if (!supports(event.record)) return event;
    for (const key of [...inputs, ...results]) kintone.app.record.setFieldShown(key, false);
    const { record } = event;
    const action = value(record, 'action'), status = value(record, 'result_status'), project = projects[value(record, 'project_key')];
    const root = panel(actions[action] || '项目月度分配申请');
    if (!root) return event;
    root.append(make('p', status || '申请已登记。刷新此页查看处理结果。'));
    if (project) root.append(make('p', `${project.label} · ${month}`));
    const actor = kintone.getLoginUser().code;
    const own = value(record, 'Created_by')?.code === actor && value(record, '$revision') === '2' &&
      /^[0-9a-f]{64}$/.test(value(record, 'result_operation_key') || '');
    if (!own || !project) return event;
    const link = (name, href) => {
      const node = make('a', name);
      node.href = href;
      root.append(node);
    };
    const nativeId = value(record, 'declaration_id');
    const detailUrl = `${origin}/k/76/show#record=${nativeId}`;
    if (value(record, 'result_declaration_key') === project.declaration && ['归集完成','调整完成'].includes(status) &&
        id(nativeId) && value(record, 'result_link') === detailUrl) link('查看申报和当前版本', detailUrl);
    if (status === '草案已登记' && value(record, 'result_declaration_key') === project.declaration) {
      query(76, `record_key = "${project.declaration}" limit 2`, declarationFields).then(found => {
        if (found.length !== 1 || !root.isConnected) return;
        const draft = parseDeclaration(found[0]);
        link('查看已登记申报', `${origin}/k/76/show#record=${draft.id}`);
      }).catch(() => {
        if (root.isConnected) root.append(make('p', '暂时无法读取申报链接，请刷新。'));
      });
    }
    if (status?.startsWith('未处理：')) link('重新核对并申请', `${origin}/k/${appId()}/edit`);
    return event;
  }

  kintone.events.on('app.record.create.show', create);
  kintone.events.on('app.record.create.submit', submit);
  kintone.events.on('app.record.detail.show', detail);
}());
