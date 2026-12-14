(function () {
  'use strict';
  if (location.origin !== 'https://ndxlpzp2vhiq.cybozu.com') return;
  const actions = [['rfq.create', '新建询价'], ['rfq.dispatch', '分派询价'], ['quote.feedback', '报价反馈'], ['quote.amend', '更正已提交报价']];
  const groups = {
    'rfq.create': ['title', 'requested_date', 'lines'],
    'rfq.dispatch': ['dispatch_date'],
    'quote.feedback': ['feedback_date', 'material_code', 'supplier_name', 'contact_name', 'contact_phone', 'manufacturer_model', 'confirmed_brand', 'moq', 'lead_days', 'purchase_price', 'sales_price', 'procurement_note']
  };
  const feedbackFields = [...groups['quote.feedback']];
  groups['quote.amend'] = [...feedbackFields, 'amendment_reason'];
  const references = ['rfq_key', 'quote_key', 'input_version', 'input_digest', 'quote_version'];
  const results = ['result_status', 'result_operation_key', 'result_rfq_key', 'result_quote_key', 'result_link'];
  const allInputs = [...new Set(Object.values(groups).flat())];
  const value = (record, code) => record[code] && record[code].value;
  const key = (record) => value(record, 'record_key');
  const api = (app, query, fields) => kintone.api(kintone.api.url('/k/v1/records.json', true), 'GET', {app, query, fields});
  function node(tag, text) { const element = document.createElement(tag); if (text) element.textContent = text; return element; }
  const lineFields = ['product_name','product_model','product_line','requested_brand','unit','quantity'];
  function refusal(record) {
    const marker = value(record, 'result_link'), match = /^rfq-entry-refusal\/0\.1:(title|requested_date|lines|product_name|product_model|product_line|requested_brand|unit|quantity):(0|[1-9][0-9]*)$/.exec(marker || '');
    if (!match || String(kintone.app.getId()) !== '99' || value(record, '$revision') !== '2' || !/^[a-f0-9]{64}$/.test(value(record, 'result_operation_key') || '') || value(record, 'result_rfq_key') || value(record, 'result_quote_key')) return false;
    const row = Number(match[2]), labels = {product_name:'产品名称',product_model:'产品型号',product_line:'产品线',requested_brand:'期望品牌',unit:'单位'};
    if ((['title','requested_date','lines'].includes(match[1]) && row !== 0) || (!['title','requested_date','lines'].includes(match[1]) && (row < 1 || row > 10))) return false;
    const reason = match[1] === 'title' ? '申请标题不能为空或超过长度限制' : match[1] === 'requested_date' ? '请选择需求日期' : match[1] === 'lines' ? '至少需要一条询价明细' : match[1] === 'quantity' ? `第${row}行数量须大于零，最多三位小数且不超过999999999.999` : `第${row}行${labels[match[1]]}不能为空或超过长度限制`;
    return value(record, 'result_status') === `已拒绝：${reason}。请复制并更正后新建申请；可能仍有其他问题。`;
  }
  function visibility(record, editing) {
    const action = value(record, 'action');
    kintone.app.record.setFieldShown('action', !editing);
    for (const code of references) kintone.app.record.setFieldShown(code, !editing && !['input_digest','quote_key'].includes(code) && !!value(record, code));
    for (const code of allInputs) kintone.app.record.setFieldShown(code, (groups[action] || []).includes(code));
    for (const code of results) kintone.app.record.setFieldShown(code, !editing && ['result_status','result_rfq_key'].includes(code) && !!value(record, code));
  }
  function clean(record, action) {
    record.action.value = action;
    record.amendment_reason.value = '';
    for (const code of references) record[code].value = '';
    for (const code of allInputs) if (!(groups[action] || []).includes(code)) {
      if (code === 'lines') record.lines.value = [];
      else record[code].value = record[code].type === 'DATE' ? null : '';
    }
    if (action === 'rfq.create' && !record.lines.value.length) record.lines.value = [{value:Object.fromEntries(['product_name','product_model','product_line','requested_brand','unit','quantity'].map((code) => [code,{type:'SINGLE_LINE_TEXT',value:''}]))}];
  }
  kintone.events.on('app.record.create.show', function (event) {
    const header = kintone.app.record.getHeaderMenuSpaceElement();
    if (!header) return event;
    const old = document.getElementById('steward-rfq-entry'); if (old) old.remove();
    const root = node('section'); root.id = 'steward-rfq-entry';
    const style = node('style'); style.textContent = '#steward-rfq-entry{padding:16px;margin:8px 0;background:#f3f8fb;border:1px solid #c6dbe5;border-radius:8px;color:#223746;font:14px/1.6 sans-serif}#steward-rfq-entry select{padding:8px;margin:0 12px 8px 0;max-width:680px;background:white;color:#223746;border:1px solid #8aa8ba;border-radius:4px}#steward-rfq-entry p{margin:6px 0}'; root.append(style);
    root.append(node('strong', '询价协作申请'));
    root.append(node('p', '选择操作并填写业务内容，点击页面右上角“保存”提交。保存后不能修改；由管理员执行并核对后，处理结果会显示在申请详情中。请勿重复保存同一业务申请。'));
    const select = node('select'); select.setAttribute('aria-label','选择业务操作');
    for (const [id,label] of actions) { const option = node('option',label); option.value = id; select.append(option); }
    const target = node('select'); target.setAttribute('aria-label','选择要处理的询价或报价任务');
    const status = node('p'); status.setAttribute('role','status');
    root.append(select,target,status); header.append(root);
    const selectedAction = 'rfq.create'; select.value = selectedAction;
    clean(event.record, selectedAction); visibility(event.record,true);
    let options = [], requestNumber = 0, correctionToken = 0;
    async function targets(action) {
      const token = ++requestNumber; target.replaceChildren(); target.disabled = true; target.hidden = action === 'rfq.create'; options = [];
      status.textContent = action === 'rfq.create' ? '填写询价明细。本次样本由“验收测试·处理人”负责报价。' : '正在读取可处理项目…';
      if (action === 'rfq.create') return;
      try {
        const response = action === 'rfq.dispatch'
          ? await api(61,'state in ("draft") order by $id desc limit 100',['record_key','title','input_version','input_digest'])
          : await api(62,`state in ("${action === 'quote.amend' ? 'received' : 'pending'}") order by $id desc limit 100`,['record_key','rfq_key','line_key','product_name','product_model','source_input_version','source_input_digest','quote_version','buyer_label',...feedbackFields]);
        if (token !== requestNumber || root.isConnected === false || select.value !== action) return;
        const prefix = `rfqc:${kintone.app.getId()}:`;
        options = response.records.filter((record) => String(value(record,action === 'rfq.dispatch' ? 'record_key' : 'rfq_key')).startsWith(prefix) && (action === 'rfq.dispatch' || value(record,'buyer_label') === kintone.getLoginUser().code)); const placeholder = node('option', options.length ? '请选择业务项目' : '暂无可处理项目'); placeholder.value = ''; target.append(placeholder);
        options.forEach((record,index) => { const option = node('option', action === 'rfq.dispatch' ? `${value(record,'title')}（${key(record)}）` : `${value(record,'product_name')} / ${value(record,'product_model')}（${value(record,'line_key')}）`); option.value = String(index); target.append(option); });
        target.disabled = !options.length; status.textContent = '从最近100项待处理业务中显示本入口创建的项目。提交时执行器会再次核对身份、归属和版本。';
      } catch (_) { if (token === requestNumber) status.textContent = '读取业务项目失败，请刷新页面后重试。'; }
    }
    select.addEventListener('change', async () => { correctionToken++; const current = kintone.app.record.get(); clean(current.record,select.value); kintone.app.record.set(current); visibility(current.record,true); await targets(select.value); });
    target.addEventListener('change', () => {
      const current = kintone.app.record.get(), r = current.record;
      r.amendment_reason.value = '';
      if (select.value === 'quote.amend') for (const code of feedbackFields) r[code].value = r[code].type === 'DATE' ? null : '';
      for (const code of references) r[code].value = '';
      const record = options[Number(target.value)];
      if (target.value === '' || !record) { kintone.app.record.set(current); return; }
      if (select.value === 'rfq.dispatch') { r.rfq_key.value = key(record); r.input_version.value = value(record,'input_version'); r.input_digest.value = value(record,'input_digest'); }
      else { r.rfq_key.value = value(record,'rfq_key'); r.quote_key.value = key(record); r.input_version.value = value(record,'source_input_version'); r.input_digest.value = value(record,'source_input_digest'); r.quote_version.value = value(record,'quote_version'); }
      if (select.value === 'quote.amend') {
        for (const code of feedbackFields) r[code].value = value(record,code);
        status.textContent = `已载入当前报价第${value(record,'quote_version')}版。请修改报价并填写更正原因，核对后点击页面“保存”。旧报价和原因将保留；保存仅登记申请。`;
      }
      kintone.app.record.set(current);
    });
    const sourceId = String(kintone.app.getId()) === '99' ? new URLSearchParams(location.search || '').get('correction_of') : null;
    if (sourceId !== null) {
      const notice = node('p', '这是新申请。请保留原申请和新申请的编号，并将两个编号提供给管理员。');
      const load = node('button', '载入原申请'); load.type = 'button';
      const feedback = node('p'); feedback.setAttribute('role', 'status'); root.append(notice,load,feedback);
      const snapshot = (record) => JSON.stringify(Object.fromEntries(['action',...references,...allInputs,...results].map(code => [code, record[code]?.value])));
      load.addEventListener('click', async () => {
        const number = ++correctionToken;
        if (!/^[1-9][0-9]*$/.test(sourceId)) { feedback.textContent = '原申请编号无效，请返回原申请重试。'; return; }
        const start = kintone.app.record.get(), draft = snapshot(start.record);
        if (select.value !== 'rfq.create' || value(start.record,'action') !== 'rfq.create') { feedback.textContent = '请先选择新建询价，再载入原申请。'; return; }
        feedback.textContent = '正在读取原申请…';
        try {
          const response = await api(99, `$id = "${sourceId}" limit 2`, ['Created_by','$id','$revision',...results,'action','title','requested_date','lines']);
          const source = response.records?.length === 1 ? response.records[0] : null;
          const current = kintone.app.record.get();
          if (root.isConnected === false || number !== correctionToken || select.value !== 'rfq.create' || snapshot(current.record) !== draft || value(current.record,'action') !== 'rfq.create') { feedback.textContent = '表单已变化，未覆盖当前内容。请检查后重试。'; return; }
          if (!source || value(source,'$id') !== sourceId || source.Created_by?.value?.code !== kintone.getLoginUser().code || value(source,'action') !== 'rfq.create' || !refusal(source)) { feedback.textContent = '无法载入此原申请，请确认它属于您且已有可更正的拒绝结果。'; return; }
          const r = current.record; clean(r,'rfq.create');
          r.title.value = value(source,'title'); r.requested_date.value = value(source,'requested_date');
          r.lines.value = source.lines.value.map(row => ({value:Object.fromEntries(lineFields.map(code => [code,{type:'SINGLE_LINE_TEXT',value:row.value[code].value}]))}));
          for (const code of [...references,...results]) r[code].value = '';
          kintone.app.record.set(current); feedback.textContent = '已载入原申请。请检查并更正内容，然后点击页面保存；原申请不会改变。';
        } catch (_) { if (number === correctionToken) feedback.textContent = '读取原申请失败，请检查权限后重试。'; }
      });
    }
    void targets(selectedAction); return event;
  });
  kintone.events.on('app.record.create.submit', function(event) {
    const action = value(event.record,'action');
    if (!groups[action]) event.error = '请选择业务操作。';
    else if (action !== 'rfq.create' && !value(event.record,action === 'rfq.dispatch' ? 'rfq_key' : 'quote_key')) event.error = '请先选择要处理的业务项目。';
    if (action === 'quote.amend' && !/\S/.test(value(event.record,'amendment_reason') || '')) event.error = '请填写更正原因，然后点击保存提交新的更正申请。';
    return event;
  });
  kintone.events.on('app.record.detail.show', function(event) {
    visibility(event.record,false);
    if (refusal(event.record)) { kintone.app.record.setFieldShown('result_link',false); kintone.app.record.setFieldShown('result_operation_key',false); }
    const header = kintone.app.record.getHeaderMenuSpaceElement(); if (!header) return event;
    const old = document.getElementById('steward-rfq-entry'); if (old) old.remove();
    const root = node('section'); root.id = 'steward-rfq-entry';
    root.append(node('p', value(event.record,'result_status') ? `处理结果：${value(event.record,'result_status')}` : '申请已保存，等待管理员执行核对。请保留此申请编号，刷新后查看结果。如长时间无结果，请保留编号联系管理员核对，勿重复提交。'));
    if (refusal(event.record)) root.append(node('p', `原申请编号：${value(event.record,'$id')}`));
    if (refusal(event.record) && event.record.Created_by?.value?.code === kintone.getLoginUser().code) {
      const link = node('a','复制并更正'); link.href = `${location.origin}/k/99/edit?correction_of=${encodeURIComponent(value(event.record,'$id'))}`; root.append(link);
      root.append(node('p','请保留原申请和新申请的编号，并将两个编号提供给管理员。'));
    }
    const url = value(event.record,'result_link');
    if (url) { try { const parsed = new URL(url); if (parsed.origin === location.origin && /^\/k\/(61|62)\/$/.test(parsed.pathname)) { const link = node('a','查看业务结果'); link.href = parsed.href; root.append(link); } } catch (_) {} }
    if (value(event.record,'action') === 'quote.amend') root.append(node('p', `此次更正基于报价第${value(event.record,'quote_version')}版。更正原因：${value(event.record,'amendment_reason') || ''}。保存仅登记，处理结果以核对状态为准。`));
    if (value(event.record,'result_link') === 'rfq-amendment-refusal/0.3:stale-version') kintone.app.record.setFieldShown('result_link',false);
    header.append(root); return event;
  });
}());
