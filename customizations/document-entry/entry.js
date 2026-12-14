(function () {
  'use strict';

  const origin = 'https://ndxlpzp2vhiq.cybozu.com';
  if (location.origin !== origin) return;

  const rootId = 'steward-document-entry';
  const familyKey = 'b5b10133ab9f2e5310415c4079e95b87bc9230cf443dcd043f5e3c5ceca7b410';
  const docNumber = 'SYN-NATIVE-ENG-DOC';
  const versionKeys = ['SYN-NATIVE-ENG-DOC-FIRST', 'SYN-NATIVE-ENG-DOC-NEXT'];
  const actors = { steward_test_requester: 'document.release', steward_test_operator: 'document.obsolete' };
  const actions = { 'document.release': '申请发布', 'document.obsolete': '申请作废' };
  const fieldNames = ['action', 'family_id', 'family_revision', 'version_id', 'version_revision', 'content_digest', 'business_date', 'reason'];
  const resultFields = ['result_status', 'result_operation_key', 'result_version_key', 'result_link'];
  const familyFields = ['$id', '$revision', 'record_key', 'document_number', 'document_type', 'title', 'state',
    'active_version_key', 'last_released_version_key', 'last_release_index', 'last_change_date'];
  const versionFields = ['$id', '$revision', 'record_key', 'family_key', 'version_name', 'content_digest', 'state',
    'release_index', 'version_label', 'released_date', 'obsolete_date', 'obsolete_reason', 'predecessor_version_key'];
  const value = (record, key) => record?.[key]?.value;
  const id = input => typeof input === 'string' && /^[1-9][0-9]{0,19}$/.test(input);
  const sha = input => typeof input === 'string' && /^[0-9a-f]{64}$/.test(input);
  const appId = () => String(kintone.app.getId());
  const supports = record => [...fieldNames, ...resultFields].every(key => record?.[key]) &&
    id(appId()) && !['73', '74', '75'].includes(appId());
  const labelFor = index => index === 0 ? '-' : String.fromCharCode(64 + index);
  let screen;

  function make(tag, contents) {
    const element = document.createElement(tag);
    if (contents) element.textContent = contents;
    return element;
  }

  function createPanel(title) {
    document.getElementById(rootId)?.remove();
    const host = kintone.app.record.getHeaderMenuSpaceElement();
    if (!host) return null;
    const root = make('section');
    root.id = rootId;
    const style = make('style');
    style.textContent = `
#steward-document-entry{box-sizing:border-box;width:min(950px,100%);padding:18px 20px;margin:12px 0;border:1px solid #c0ced9;border-radius:8px;background:#f6f9fc;color:#173747;line-height:1.55}
#steward-document-entry h2,#steward-document-entry h3{margin:0 0 8px}
#steward-document-entry p{margin:8px 0;white-space:normal}
#steward-document-entry table{width:100%;border-collapse:collapse;margin:12px 0;text-align:left}
#steward-document-entry th,#steward-document-entry td{padding:7px 8px;border-bottom:1px solid #d2dde6;white-space:normal}
#steward-document-entry .steward-document-current{padding:8px 12px;background:#edf5fa;border-left:3px solid #3c7595}
#steward-document-entry label{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:8px 0}
#steward-document-entry label span{flex-shrink:0}
#steward-document-entry input,#steward-document-entry select,#steward-document-entry button{font:inherit;padding:5px 8px;color:inherit}
#steward-document-entry input[type=text]{width:min(360px,100%)}
#steward-document-entry [role=status]{font-weight:600}
#steward-document-entry a{display:inline-block;margin-right:16px}
`;
    root.append(style, make('h2', title));
    host.append(root);
    return root;
  }

  function dateIsValid(text) {
    if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text) || text < '1900-01-01' || text > '2200-12-31') return false;
    const date = new Date(text + 'T00:00:00Z');
    return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === text;
  }

  function readDate() {
    const now = new Date();
    return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(number => String(number).padStart(2, '0')).join('-');
  }

  async function query(app, query, fields) {
    const response = await kintone.api(kintone.api.url('/k/v1/records.json', true), 'GET', { app, query, fields, totalCount: true });
    if (!Array.isArray(response?.records) || response.totalCount !== String(response.records.length)) throw new Error('incomplete');
    return response.records;
  }

  async function readFamily() {
    const records = await query(73, `record_key = "${familyKey}" limit 2`, familyFields);
    const [row] = records;
    const family = {
      id: value(row, '$id'), revision: value(row, '$revision'), title: value(row, 'title'), state: value(row, 'state'),
      active: value(row, 'active_version_key') || '', last: value(row, 'last_released_version_key') || '',
      index: value(row, 'last_release_index'), date: value(row, 'last_change_date') || '',
    };
    if (records.length !== 1 || value(row, 'record_key') !== familyKey || value(row, 'document_number') !== docNumber ||
        value(row, 'document_type') !== 'SOP' || !id(family.id) || !id(family.revision) || !family.title ||
        !['never_released', 'active', 'no_active'].includes(family.state) ||
        !/^(?:-1|0|[1-9]|1\d|2[0-6])$/.test(family.index) || (family.date && !dateIsValid(family.date))) throw new Error('family');
    return family;
  }

  function readVersions(records, family) {
    const versions = records.map(row => ({
      id: value(row, '$id'), revision: value(row, '$revision'), key: value(row, 'record_key'), family: value(row, 'family_key'),
      name: value(row, 'version_name'), digest: value(row, 'content_digest'), state: value(row, 'state'),
      index: value(row, 'release_index') ?? '', label: value(row, 'version_label') || '',
      predecessor: value(row, 'predecessor_version_key') || '', released: value(row, 'released_date') || '',
      obsolete: value(row, 'obsolete_date') || '', reason: value(row, 'obsolete_reason') || '',
    }));
    if (versions.length !== 2 || new Set(versions.map(v => v.key)).size !== 2 ||
        new Set(versions.map(v => v.id)).size !== 2 || versions.some(v => v.family !== familyKey || !versionKeys.includes(v.key) ||
          !v.name || !sha(v.digest) || !id(v.id) || !id(v.revision) ||
          !['draft', 'released', 'obsolete'].includes(v.state))) throw new Error('version');
    const posted = versions.filter(v => v.state !== 'draft').sort((a, b) => Number(a.index) - Number(b.index));
    const active = posted.filter(v => v.state === 'released');
    if (active.length > 1 || (active[0]?.key || '') !== family.active || (posted.at(-1)?.key || '') !== family.last ||
        posted.length !== Number(family.index) + 1 || family.state !== (active.length ? 'active' : posted.length ? 'no_active' : 'never_released') ||
        posted.some((v, index) => v.index !== String(index) || v.label !== labelFor(index) || !dateIsValid(v.released) ||
          v.predecessor !== (posted[index - 1]?.key || '') || (index < posted.length - 1 && v.state !== 'obsolete') ||
          (v.state === 'obsolete' && (!dateIsValid(v.obsolete) || v.obsolete < v.released || !v.reason.trim())))) throw new Error('history');
    return versions;
  }

  function field(label, input) {
    const control = make('label');
    control.append(make('span', label), input);
    return control;
  }

  function option(menu, text, key) {
    const node = make('option', text);
    node.value = key;
    menu.append(node);
  }

  function renderVersions(state, family, versions) {
    const active = versions.find(v => v.key === family.active), last = versions.find(v => v.key === family.last);
    const current = make('p', active ? `当前有效版 ${active.label} · ${active.name}` : '当前无有效版本');
    current.className = 'steward-document-current';
    const table = make('table'), header = make('thead'), titles = make('tr'), body = make('tbody');
    for (const heading of ['版本', '正式标签', '状态', '生效与作废记录']) {
      const cell = make('th', heading);
      cell.scope = 'col';
      titles.append(cell);
    }
    header.append(titles);
    for (const v of versions) {
      const row = make('tr');
      const date = v.state === 'obsolete' ? `作废于 ${v.obsolete} · ${v.reason}` : v.released ? `发布于 ${v.released}` : '—';
      for (const text of [v.name, v.label || '—', { draft: '待发布', released: '有效', obsolete: '已作废' }[v.state], date]) {
        row.append(make('td', text));
      }
      body.append(row);
    }
    table.append(header, body);
    state.content.append(make('h3', family.title), make('p', `${docNumber} · SOP`), current);
    if (last && !active) state.content.append(make('p', `最近发布 ${last.label} · ${last.name}（已作废）`));
    state.content.append(table);

    const release = state.action === 'document.release';
    const nextIndex = Number(family.index) + 1;
    const choices = release ? !active && nextIndex <= 26 ? versions.filter(v => v.state === 'draft') : [] : active ? [active] : [];
    if (!choices.length) {
      state.status.textContent = release && active ? '请先由维护人作废当前有效版，再申请发布下一版。'
        : release ? '没有可发布的候选版本。' : '当前没有可作废的有效版本。';
      return;
    }
    const select = make('select'), date = make('input'), reason = make('input'), preview = make('p');
    option(select, '请选择候选版本', '');
    for (const v of choices) option(select, v.name, v.key);
    select.value = release ? '' : choices[0].key;
    date.type = 'date';
    if (family.date) date.min = family.date;
    date.value = family.date > readDate() ? family.date : readDate();
    reason.type = 'text';
    reason.maxLength = 128;
    const renderPreview = () => {
      const version = choices.find(v => v.key === select.value);
      preview.textContent = version ? release
        ? `处理后将发布为 ${labelFor(nextIndex)} 版 · ${version.name}。`
        : `作废 ${version.label} 版后，当前文档将暂时无有效版本。`
        : '选择候选后核对将取得的正式标签。';
    };
    select.addEventListener('change', renderPreview);
    renderPreview();
    if (release) state.content.append(field('候选版本', select));
    state.content.append(field('业务日期', date));
    if (!release) state.content.append(field('作废原因', reason));
    state.content.append(preview);
    state.current = { family, choices, select, date, reason };
    state.status.textContent = '核对版本和业务日期后保存申请。';
  }

  async function refresh(state) {
    const request = ++state.request;
    state.current = undefined;
    state.content.replaceChildren();
    state.status.textContent = '正在读取文档及版本历史…';
    try {
      const family = await readFamily();
      const records = await query(74, `family_key = "${familyKey}" limit 3`, versionFields);
      const versions = readVersions(records, family);
      const latest = await readFamily();
      if (family.id !== latest.id || family.revision !== latest.revision) throw new Error('stale');
      if (state !== screen || request !== state.request) return;
      renderVersions(state, family, versions);
    } catch {
      if (state === screen && request === state.request) state.status.textContent = '文档或版本数据已变化，或暂时无法读取，请重新载入。';
    }
  }

  function create(event) {
    screen = undefined;
    if (!supports(event.record)) return event;
    for (const key of fieldNames) event.record[key].value = '';
    for (const key of [...fieldNames, ...resultFields]) kintone.app.record.setFieldShown(key, false);
    const actor = kintone.getLoginUser().code, action = actors[actor];
    const root = createPanel(actions[action] || '工程文档');
    if (!root) return event;
    const status = make('p'), content = make('div');
    status.setAttribute('role', 'status');
    if (!action) {
      status.textContent = '当前账号没有此样本的操作角色。';
      root.append(status);
      return event;
    }
    const button = make('button', '重新载入文档');
    button.type = 'button';
    const state = { actor, action, status, content, request: 0 };
    screen = state;
    button.addEventListener('click', () => {
      if (!state.current || window.confirm('重新载入会清除本次输入，继续吗？')) return refresh(state);
    });
    root.append(button, status, content);
    refresh(state);
    return event;
  }

  function submit(event) {
    if (!supports(event.record)) return event;
    for (const key of fieldNames) event.record[key].value = '';
    const state = screen;
    const fail = message => {
      event.error = message;
      if (state) state.status.textContent = message;
      return event;
    };
    if (!state?.current || state.actor !== kintone.getLoginUser().code) return fail('请先载入可操作的文档版本。');
    const { family, choices, select, date, reason } = state.current;
    const v = choices.find(v => v.key === select.value);
    if (!v) return fail('请选择一个候选版本。');
    const release = state.action === 'document.release';
    const why = release ? '' : reason.value.trim();
    if (!dateIsValid(date.value) || (family.date && date.value < family.date)) return fail('业务日期不能早于最近一次版本操作。');
    if (!release && (!why || [...why].length > 128)) return fail('请填写作废原因。');
    const values = {
      action: state.action, family_id: family.id, family_revision: family.revision, version_id: v.id,
      version_revision: v.revision, content_digest: v.digest, business_date: date.value, reason: why,
    };
    for (const [key, input] of Object.entries(values)) event.record[key].value = input;
    return event;
  }

  function detail(event) {
    screen = undefined;
    if (!supports(event.record)) return event;
    for (const key of [...fieldNames, ...resultFields]) kintone.app.record.setFieldShown(key, false);
    const action = value(event.record, 'action'), status = value(event.record, 'result_status');
    const root = createPanel(actions[action] || '工程文档申请');
    if (!root) return event;
    root.append(make('p', status || '申请已登记。刷新此页查看处理结果。'));
    const date = value(event.record, 'business_date'), why = value(event.record, 'reason');
    if (dateIsValid(date)) root.append(make('p', `业务日期 ${date}`));
    if (action === 'document.obsolete' && why) root.append(make('p', `作废原因 ${why}`));
    const actor = kintone.getLoginUser().code;
    const verified = actors[actor] === action && value(event.record, 'Created_by')?.code === actor &&
      value(event.record, '$revision') === '2' && sha(value(event.record, 'result_operation_key'));
    if (!verified) return event;
    const linkTo = (label, href) => {
      const link = make('a', label);
      link.href = href;
      root.append(link);
    };
    const family = value(event.record, 'family_id'), version = value(event.record, 'version_id');
    const resultLink = `${origin}/k/74/show#record=${version}`;
    if (['已发布', '已作废'].includes(status) && id(version) &&
        versionKeys.includes(value(event.record, 'result_version_key')) && value(event.record, 'result_link') === resultLink) {
      linkTo('查看本次处理的版本', resultLink);
    }
    if (id(family)) linkTo('查看当前有效版', `${origin}/k/73/show#record=${family}`);
    if (status?.startsWith('未处理：')) linkTo('重新读取并申请', `${origin}/k/${appId()}/edit`);
    return event;
  }

  kintone.events.on('app.record.create.show', create);
  kintone.events.on('app.record.create.submit', submit);
  kintone.events.on('app.record.detail.show', detail);
}());
