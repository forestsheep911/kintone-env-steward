(function () {
  'use strict';
  if (location.origin !== 'https://ndxlpzp2vhiq.cybozu.com') return;

  const formulaApp = '59';
  const creatorField = 'Created_by';
  const prepare = 'formula.prepare';
  const freeze = 'formula.freeze';
  const draftFields = ['family', 'version', 'product', 'composition'];
  const references = ['draft_request_id', 'formula_id', 'formula_revision'];
  const results = ['result_status', 'result_operation_key', 'result_formula_key', 'result_link'];
  const rowFields = ['material', 'phase', 'role', 'dosage'];
  const phases = ['A', 'B', 'Disperser', 'Pre-mix', 'Kneader'];
  const actionNames = { [prepare]: '创建配方草稿', [freeze]: '冻结配方' };
  const duplicateStatus = '未生成草稿：配方族已存在。请使用新的配方族编号。';
  const staleStatus = '未重新冻结：该草稿已经冻结。请返回草稿申请查看配方结果。';
  const rootId = 'steward-formula-entry';
  const id = (value) => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
  const familyKey = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(value);
  const value = (record, code) => record?.[code]?.value;
  const rowValues = (record) => value(record, 'composition')?.map((row) => row.value) ?? [];
  const ownApp = () => String(kintone.app.getId());
  const requires = (record) => [...draftFields, ...references, ...results, 'action', 'business_date'].every((name) => record?.[name]);

  function node(tag, text) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    return element;
  }

  function link(label, href) {
    const element = node('a', label);
    element.href = href;
    return element;
  }

  function card(title, body) {
    const header = kintone.app.record.getHeaderMenuSpaceElement();
    if (!header) return null;
    document.getElementById(rootId)?.remove();
    const section = node('section');
    section.id = rootId;
    const style = node('style');
    style.textContent = '#steward-formula-entry{box-sizing:border-box;max-width:960px;padding:16px 20px;margin:10px 0;border:1px solid #bdcfdc;border-radius:8px;background:#f4f9fc;color:#203743;line-height:1.5}#steward-formula-entry h2{font-size:18px;margin:0 0 6px}#steward-formula-entry p{margin:6px 0;white-space:normal}#steward-formula-entry a,#steward-formula-entry button{display:inline-block;margin:8px 12px 0 0;padding:6px 12px;border:1px solid #567a91;border-radius:4px;background:#fff;color:#234f69;font:inherit;cursor:pointer}#steward-formula-entry [role=status]{font-weight:600}';
    section.append(style, node('h2', title), node('p', body));
    header.append(section);
    return section;
  }

  function visibility(record, editing) {
    const action = value(record, 'action');
    kintone.app.record.setFieldShown('action', false);
    for (const code of references) kintone.app.record.setFieldShown(code, false);
    for (const code of draftFields) kintone.app.record.setFieldShown(code, action === prepare);
    for (const code of results) kintone.app.record.setFieldShown(code, !editing && code === 'result_status' && !!value(record, code));
  }

  function preciseDosage(text) {
    if (typeof text !== 'string') return null;
    const match = /^(0|[1-9][0-9]{0,2})(?:\.([0-9]{1,3}))?$/.exec(text);
    if (!match) return null;
    const fraction = (match[2] || '').padEnd(3, '0');
    return { amount: BigInt(match[1]) * 1000n + BigInt(fraction), text: `${match[1]}.${fraction}` };
  }

  function display(amount) {
    return `${amount / 1000n}.${(amount % 1000n).toString().padStart(3, '0')}`;
  }

  function inspectComposition(rows, persisted = false) {
    if (rows.length < 1 || rows.length > 30) return { error: '请填写 1 至 30 条组分。' };
    let balanceRow;
    let ordinary = 0n;
    const normalized = [];
    for (const [index, row] of rows.entries()) {
      const number = index + 1;
      const material = String(value(row, 'material') ?? '').trim();
      const phase = String(value(row, 'phase') ?? '').trim();
      const role = String(value(row, 'role') ?? '').trim();
      const dosage = String(value(row, 'dosage') ?? '').trim();
      if (!material || material.length > 128) return { error: `第 ${number} 行材料名称需为 1 至 128 字符。` };
      if (!phases.includes(phase)) return { error: `第 ${number} 行请选择 A、B、Disperser、Pre-mix 或 Kneader 阶段。` };
      if (role === '平衡') {
        if (phase !== 'A' || balanceRow || (persisted ? dosage !== '0.000' && dosage !== '0' : dosage !== '')) {
          return { error: `第 ${number} 行平衡组分必须位于 A 阶段，只能有一条，比例由系统计算。` };
        }
        balanceRow = row;
        normalized.push({ material, phase, role, dosage: '' });
      } else {
        const decimal = preciseDosage(dosage);
        if (role !== '普通') return { error: `第 ${number} 行角色请填“普通”或“平衡”。` };
        if (!decimal || decimal.amount >= 100000n) return { error: `第 ${number} 行比例需大于等于 0、小于 100，最多三位小数。` };
        ordinary += decimal.amount;
        normalized.push({ material, phase, role, dosage: decimal.text });
      }
    }
    if (!balanceRow) return { error: '请添加一条 A 阶段平衡组分，比例留空。' };
    if (ordinary > 100000n) return { error: '普通组分合计超过 100%。请调整比例后重新试算。' };
    return { normalized, ordinary, balance: 100000n - ordinary };
  }

  function resultUrl(record) {
    const key = value(record, 'result_formula_key');
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}#1$/.test(key || '')) return null;
    const raw = value(record, 'result_link');
    if (typeof raw !== 'string' || !raw.startsWith(location.origin + '/k/59/')) return null;
    const created = value(record, 'action') === prepare;
    if (created) {
      const expected = `${location.origin}/k/59/?query=${encodeURIComponent(`record_key = "${key}"`)}`;
      return raw === expected ? expected : null;
    }
    const match = /^\/k\/59\/show#record=([1-9][0-9]{0,19})$/.exec(raw.slice(location.origin.length));
    return match && match[1] === value(record, 'formula_id') ? raw : null;
  }

  function ownDraft(record, recordId) {
    const creator = record?.[creatorField];
    const family = value(record, 'family');
    return id(recordId) && value(record, '$id') === recordId && value(record, '$revision') === '2' &&
      value(record, 'action') === prepare && creator?.type === 'CREATOR' &&
      creator.value?.code === kintone.getLoginUser().code && familyKey(family) &&
      value(record, 'version') === '1' && value(record, 'result_formula_key') === `${family}#1` &&
      value(record, 'result_status') === '已完成' &&
      /^[a-f0-9]{64}$/.test(value(record, 'result_operation_key') || '') && !!resultUrl(record);
  }

  async function getOne(app, query, fields) {
    const response = await kintone.api(kintone.api.url('/k/v1/records.json', true), 'GET', { app, query, fields });
    return response?.records?.length === 1 ? response.records[0] : null;
  }

  function summary(outcome) {
    return `普通组分合计 ${display(outcome.ordinary)}%，A 阶段平衡量 ${display(outcome.balance)}%，配方合计 100.000%。`;
  }

  function phaseTemplate() {
    return [
      ['A', '平衡'], ...phases.map((phase) => [phase, '普通']),
    ].map(([phase, role]) => ({
      value: Object.fromEntries(Object.entries({ material: '', phase, role, dosage: '' })
        .map(([code, value]) => [code, { type: 'SINGLE_LINE_TEXT', value }])),
    }));
  }

  let pendingFreeze;
  function showCreate(event) {
    pendingFreeze = undefined;
    const record = event.record;
    if (!requires(record) || !id(ownApp()) || ownApp() === formulaApp) return event;
    const draftId = new URLSearchParams(location.search || '').get('freeze_draft');
    const isFreeze = draftId !== null;
    record.action.value = isFreeze ? freeze : prepare;
    for (const code of references) record[code].value = '';
    if (!isFreeze) record.version.value = '1';
    else {
      for (const code of draftFields) record[code].value = code === 'composition' ? [] : '';
    }
    visibility(record, true);
    kintone.app.record.setFieldShown('version', false);

    const root = card(actionNames[record.action.value], isFreeze
      ? '读取您已经创建的草稿。核对配方和版本，选择业务日期，再点击页面“保存”登记冻结申请。'
      : '创建新配方族第 1 版。填写业务日期、配方族、产品和组分。A 阶段须有且只有一条平衡组分，比例留空。保存仅登记申请。');
    if (!root) return event;
    const status = node('p'); status.setAttribute('role', 'status');
    if (!isFreeze) {
      const preview = node('button', '试算平衡量'); preview.type = 'button';
      preview.addEventListener('click', () => {
        const current = kintone.app.record.get()?.record;
        const result = inspectComposition(rowValues(current));
        status.textContent = result.error || `试算：${summary(result)}`;
      });
      const template = node('button', '填入五阶段模板');
      template.type = 'button';
      template.addEventListener('click', () => {
        const current = kintone.app.record.get();
        if (!requires(current?.record) || value(current.record, 'action') !== prepare) return;
        if (rowValues(current.record).some((row) => rowFields.some((code) => String(value(row, code) ?? '').trim()))) {
          status.textContent = '组分表已有内容。可继续编辑，或在清空组分后填入模板。';
          return;
        }
        current.record.composition.value = phaseTemplate();
        kintone.app.record.set(current);
        status.textContent = '模板已填入。请填写实际材料和比例，移除不使用的普通组分行。';
      });
      root.append(template, preview, status);
      return event;
    }

    root.append(status);
    if (!id(draftId)) {
      status.textContent = '草稿申请编号无效。请返回您自己的草稿申请详情，重新打开冻结入口。';
      return event;
    }
    const requestApp = ownApp();
    const state = { app: requestApp, draft: draftId, ready: false };
    pendingFreeze = state;
    status.textContent = '正在读取草稿…';
    async function loadDraft() {
      status.textContent = '正在读取草稿…';
      try {
        const draft = await getOne(requestApp, `$id = "${draftId}" limit 2`, ['action','family','version',creatorField,'$id','$revision',...results]);
        if (!ownDraft(draft, draftId)) throw new Error('draft');
        const key = value(draft, 'result_formula_key');
        const formula = await getOne(formulaApp, `record_key = "${key}" limit 2`, ['record_key','product','state','composition','$id','$revision']);
        const recordId = value(formula, '$id');
        if (!id(recordId) || value(formula, 'record_key') !== key || value(formula, '$revision') !== '1' || value(formula, 'state') !== '草稿') throw new Error('state');
        const outcome = inspectComposition(rowValues(formula), true);
        if (outcome.error) {
          status.textContent = `草稿无法继续冻结：${outcome.error}`;
          return;
        }
        if (pendingFreeze !== state || !root.isConnected) return;
        const current = kintone.app.record.get();
        if (!requires(current?.record) || value(current.record, 'action') !== freeze) return;
        current.record.draft_request_id.value = draftId;
        current.record.formula_id.value = recordId;
        current.record.formula_revision.value = '1';
        kintone.app.record.set(current);
        Object.assign(state, { recordId, ready: true });
        status.textContent = `${value(formula, 'product')}（${key}） · ${summary(outcome)}`;
        root.append(link('查看当前配方草稿', `${location.origin}/k/59/show#record=${recordId}`));
      } catch (_) {
        if (pendingFreeze !== state || !root.isConnected) return;
        status.textContent = '无法载入可冻结草稿。请确认原申请由您创建、已处理成功，且配方仍处于原草稿版本。';
      }
    }
    const load = node('button', '读取草稿'); load.type = 'button';
    load.addEventListener('click', async () => {
      load.disabled = true;
      await loadDraft();
      if (!state.ready) load.disabled = false;
      else load.remove();
    });
    root.append(load);
    status.textContent = '请点击“读取草稿”核对当前配方。';
    return event;
  }

  function submit(event) {
    const record = event.record;
    if (!requires(record)) return event;
    const action = value(record, 'action');
    if (!value(record, 'business_date')) {
      event.error = '请选择业务日期。';
    } else if (action === prepare) {
      const family = String(value(record, 'family') ?? '').trim();
      const product = String(value(record, 'product') ?? '').trim();
      const rows = rowValues(record);
      const outcome = inspectComposition(rows);
      if (!familyKey(family)) event.error = '配方族需以字母或数字开头，最多 32 个字符，可用下划线和连字符。';
      else if (!product || product.length > 128) event.error = '请填写产品名称，最多 128 个字符。';
      else if (outcome.error) event.error = outcome.error;
      else {
        record.family.value = family;
        record.version.value = '1';
        record.product.value = product;
        rows.forEach((row, index) => {
          for (const field of rowFields) row[field].value = outcome.normalized[index][field];
        });
      }
    } else if (action === freeze) {
      if (!pendingFreeze?.ready || pendingFreeze.app !== ownApp() ||
          value(record, 'draft_request_id') !== pendingFreeze.draft ||
          value(record, 'formula_id') !== pendingFreeze.recordId ||
          value(record, 'formula_revision') !== '1') event.error = '请先读取并核对您自己的配方草稿。';
    } else {
      event.error = '无法识别操作，请重新打开申请页面。';
    }
    return event;
  }

  kintone.events.on('app.record.create.show', showCreate);
  kintone.events.on('app.record.create.submit', submit);
  kintone.events.on(draftFields.map(code => `app.record.create.change.${code}`).concat(rowFields.map(code => `app.record.create.change.${code}`)), (event) => {
    if (value(event.record, 'action') === prepare) {
      const status = document.getElementById(rootId)?.querySelector('[role="status"]');
      if (status) status.textContent = '';
    }
    return event;
  });
  kintone.events.on('app.record.detail.show', (event) => {
    pendingFreeze = undefined;
    const record = event.record;
    if (!requires(record)) return event;
    visibility(record, false);
    const action = value(record, 'action');
    const status = value(record, 'result_status');
    const recordId = value(record, '$id');
    const root = card(actionNames[action] || '配方申请', status
      ? `申请 ${recordId} · ${status}`
      : `申请 ${recordId} 已保存。等待执行人员处理；刷新本页可查看结果，请勿重复提交。`);
    if (!root) return event;
    const url = status === '已完成' ? resultUrl(record) : null;
    if (url) root.append(link('查看配方结果', url));
    if (ownDraft(record, recordId) && id(ownApp())) {
      root.append(link('创建冻结申请', `${location.origin}/k/${ownApp()}/edit?freeze_draft=${recordId}`));
    }
    if (record[creatorField]?.value?.code === kintone.getLoginUser().code && id(ownApp()) &&
        value(record, '$revision') === '2' && /^[a-f0-9]{64}$/.test(value(record, 'result_operation_key') || '')) {
      const appUrl = `${location.origin}/k/${ownApp()}`;
      if (action === prepare && status === duplicateStatus) root.append(link('新建配方申请', `${appUrl}/edit`));
      const draft = value(record, 'draft_request_id');
      if (action === freeze && status === staleStatus && id(draft)) root.append(link('返回草稿申请', `${appUrl}/show#record=${draft}`));
    }
    return event;
  });
}());
