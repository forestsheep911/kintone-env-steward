(function (global) {
  'use strict';
  const LIMIT = 999999999999n;
  const identityFields = { products: 'product_id', purchase_orders: 'po_id', receipts: 'document_id', issues: 'document_id' };
  const stateFields = { purchase_orders: 'po_state', receipts: 'business_state', issues: 'business_state' };
  const value = (record, code) => record[code] && record[code].value;
  const set = (record, code, next) => { if (record[code]) record[code].value = next; };
  function quantity(input, allowZero) {
    if (typeof input !== 'string' || !/^(0|[1-9]\d{0,8})(\.\d{1,3})?$/.test(input)) throw new Error('数量须为最多三位小数的非负数字。');
    const [whole, fraction = ''] = input.split('.');
    const scaled = BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, '0'));
    if ((!allowZero && scaled === 0n) || scaled > LIMIT) throw new Error('数量须大于零，且不超过 999999999.999。');
    return scaled;
  }
  function decimal(scaled) {
    const fraction = String(scaled % 1000n).padStart(3, '0').replace(/0+$/, '');
    return String(scaled / 1000n) + (fraction ? '.' + fraction : '');
  }
  function sumQuantities(values) {
    let total = 0n;
    for (const item of values) {
      total += quantity(item, true);
      if (total > LIMIT) throw new Error('合计数量超过允许上限。');
    }
    return decimal(total);
  }
  function assertDraft(role, record) {
    if (role === 'lot_balances' || role === 'inventory_postings') throw new Error('余额与流水由入账服务维护，此页面仅供查看。');
    if (stateFields[role] && value(record, stateFields[role]) !== 'draft') throw new Error('当前单据已离开草稿状态，请通过业务操作处理。');
  }
  function initialize(role, record, options) {
    const definition = options.profile[role];
    const fresh = options.fresh;
    const idField = identityFields[role];
    if (idField && (fresh || !value(record, idField))) set(record, idField, options.uuid());
    if (fresh && role === 'products') set(record, 'product_state', 'active');
    if (fresh && stateFields[role]) {
      for (const [code, spec] of Object.entries(definition.root)) {
        if (spec.ownership === 'system' || spec.ownership === 'derived') set(record, code, spec.type === 'user' ? [] : '');
      }
      set(record, stateFields[role], 'draft');
      set(record, 'maker', [{ code: options.actor.code, name: options.actor.name }]);
      set(record, role === 'purchase_orders' ? 'order_date' : 'business_date', options.today);
      const numberField = role === 'purchase_orders' ? 'po_no' : 'document_no';
      set(record, numberField, 'D-' + value(record, idField));
    }
    for (const [table, spec] of Object.entries(definition.tables)) {
      for (const row of value(record, table) || []) {
        if (fresh || !value(row.value, spec.identity)) set(row.value, spec.identity, options.uuid());
        if (role === 'purchase_orders' && fresh) {
          set(row.value, 'net_received_qty', '0');
          set(row.value, 'remaining_qty', value(row.value, 'ordered_qty') || '0');
        }
        if (fresh && role !== 'purchase_orders') set(row.value, 'lot_key', '');
      }
    }
    return record;
  }
  function validate(role, record, profile) {
    assertDraft(role, record);
    const definition = profile[role];
    for (const [code, spec] of Object.entries(definition.root)) {
      const input = value(record, code);
      if (spec.max_length && typeof input === 'string' && Array.from(input).length > spec.max_length) throw new Error('编号或编码最多允许 ' + spec.max_length + ' 个字符。');
    }
    const id = value(record, identityFields[role]);
    if (id && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new Error('单据身份格式无效。');
    for (const [table, spec] of Object.entries(definition.tables)) {
      const rows = value(record, table) || [];
      if (rows.length < 1 || rows.length > 20) throw new Error('明细需要 1 至 20 行。');
      const ids = new Set();
      const quantities = [];
      for (const row of rows) {
        const fields = row.value;
        const rowId = value(fields, spec.identity);
        if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(rowId || '') || ids.has(rowId)) throw new Error('明细行身份缺失或重复。');
        ids.add(rowId);
        const qty = value(fields, role === 'purchase_orders' ? 'ordered_qty' : 'qty');
        if (qty !== '' && qty != null) { quantity(qty, false); quantities.push(qty); }
        if (role === 'purchase_orders') {
          const received = value(fields, 'net_received_qty');
          if (received !== '' && received != null && quantity(received, true) !== 0n) throw new Error('草稿存在非零已收数量，请先核查。');
          set(fields, 'net_received_qty', '0');
          set(fields, 'remaining_qty', qty || '0');
        }
        const lot = value(fields, 'lot_code');
        if (lot && !/^[A-Z0-9_-]{1,40}$/.test(lot)) throw new Error('批次号需要 1 至 40 位大写字母、数字、短横线或下划线。');
      }
      sumQuantities(quantities);
    }
    return record;
  }
  function applyProduct(role, fields, product) {
    if (!['purchase_orders', 'issues'].includes(role)) throw new Error('此单据不支持直接选择商品。');
    if (value(product, 'product_state') !== 'active') throw new Error('商品已停用，请选择启用商品。');
    for (const code of ['product_id', 'product_code', 'product_name', 'base_unit']) if (!value(product, code)) throw new Error('商品信息不完整。');
    set(fields, 'product_id', value(product, 'product_id'));
    set(fields, 'product_code_snap', value(product, 'product_code'));
    set(fields, 'product_name_snap', value(product, 'product_name'));
    set(fields, 'unit_snap', value(product, 'base_unit'));
    set(fields, 'lot_key', '');
    return fields;
  }
  function logicalRecord(role, nativeRecord, codes, profile) {
    const mapping = codes && codes[role];
    const definition = profile && profile[role];
    if (!mapping || !definition || !mapping.root || !mapping.tables) throw new Error('字段映射缺失，已停止表单处理。');
    function fields(native, names, expected) {
      if (!native || !names || Object.keys(names).length !== Object.keys(expected).length) throw new Error('字段映射不完整，已停止表单处理。');
      const seen = new Set();
      return Object.fromEntries(Object.keys(expected).map(logical => {
        const physical = names[logical];
        if (typeof physical !== 'string' || !physical || seen.has(physical) || !Object.hasOwn(native, physical) || !native[physical] || !Object.hasOwn(native[physical], 'value')) throw new Error('字段映射与表单不一致，已停止表单处理。');
        seen.add(physical);
        return [logical, native[physical]];
      }));
    }
    const result = fields(nativeRecord, mapping.root, definition.root);
    if (Object.keys(mapping.tables).length !== Object.keys(definition.tables).length) throw new Error('子表映射不完整，已停止表单处理。');
    for (const [logical, spec] of Object.entries(definition.tables)) {
      const table = mapping.tables[logical];
      const native = table && nativeRecord[table.code];
      if (!table || !native || !Array.isArray(native.value)) throw new Error('子表映射与表单不一致，已停止表单处理。');
      result[logical] = { ...native, value: native.value.map(row => ({ ...row, value: fields(row.value, table.fields, spec.fields) })) };
    }
    return result;
  }
  const core = { quantity, decimal, sumQuantities, initialize, validate, assertDraft, applyProduct, logicalRecord };
  global.StewardInventoryCore = core;
  if (typeof module !== 'undefined') module.exports = core;
  const config = global.StewardInventoryConfig;
  const k = global.kintone;
  if (!config || !k || global.location.origin !== config.origin) return;
  const role = Object.keys(config.apps).find(name => String(config.apps[name]) === String(k.app.getId()));
  if (!role || !config.profile[role]) return;
  const adapt = (native, appRole = role) => logicalRecord(appRole, native, config.fieldCodes, config.profile);
  function withRecord(handler) {
    return function (event) {
      try {
        const logical = event.record ? { ...event, record: adapt(event.record) } : { ...event };
        handler(logical);
        if (logical.error) event.error = logical.error;
      } catch (error) { event.error = error.message || '字段映射校验失败。'; }
      return event;
    };
  }
  const descriptions = {
    products: '维护商品编码、名称与计量单位，为采购和领用提供一致的商品资料。',
    purchase_orders: '从商品资料建立采购草稿，逐行核对数量与预计到货日期。',
    receipts: '按采购单与行身份准备收货草稿。采购关联和正式入账将在业务服务接入后开放。',
    issues: '按商品和批次准备领用草稿，正式出库将在业务服务接入后开放。',
    lot_balances: '按商品与批次查看库存。余额由入账服务生成，不在此处手工录入。',
    inventory_postings: '保存每次入账和冲销的历史事实。流水由入账服务生成，不在此处手工录入。',
  };
  const stateNames = { draft: '草稿', pending: '待确认', open: '执行中', received: '已收齐', closed: '已关闭', posted: '已入账', reversed: '已冲销', cancelled: '已取消', active: '启用', inactive: '停用' };
  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function today() {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const get = type => parts.find(part => part.type === type).value;
    return get('year') + '-' + get('month') + '-' + get('day');
  }
  function options(fresh) {
    return { profile: config.profile, fresh, actor: k.getLoginUser(), uuid: () => global.crypto.randomUUID(), today: today() };
  }
  let panelGeneration = 0;
  function header(event) {
    panelGeneration += 1;
    const old = document.getElementById('steward-inventory');
    if (old) old.remove();
    const host = event.type === 'app.record.index.show' ? k.app.getHeaderSpaceElement() : k.app.record.getHeaderMenuSpaceElement();
    if (!host) return;
    const shell = element('section', 'st-inv-shell');
    shell.id = 'steward-inventory';
    shell.setAttribute('aria-label', '库存工作台');
    const heading = element('div', 'st-inv-heading');
    const identity = element('div');
    identity.append(element('div', 'st-inv-eyebrow', 'STEWARD / INVENTORY'));
    identity.append(element('h2', 'st-inv-title', config.names[role]));
    identity.append(element('p', 'st-inv-description', descriptions[role]));
    const stamp = element('span', 'st-inv-stamp', '开发样板 · 草稿准备');
    heading.append(identity, stamp);
    shell.append(heading);
    const nav = element('nav', 'st-inv-nav');
    nav.setAttribute('aria-label', '库存应用导航');
    Object.entries(config.apps).forEach(([name, id]) => {
      const link = element('a', 'st-inv-nav-item' + (name === role ? ' st-inv-current' : ''), config.names[name]);
      link.href = config.origin + '/k/' + id + '/';
      if (name === role) link.setAttribute('aria-current', 'page');
      nav.append(link);
    });
    shell.append(nav);
    const lower = element('div', 'st-inv-context');
    const state = event.record && value(event.record, stateFields[role] || 'product_state');
    lower.append(element('span', 'st-inv-status', stateNames[state] || (role === 'lot_balances' || role === 'inventory_postings' ? '只读查看' : '资料维护')));
    lower.append(element('span', 'st-inv-help', '准备草稿 → 业务确认 → 库存入账 → 对账追溯'));
    shell.append(lower);
    if (['purchase_orders', 'issues'].includes(role) && /app\.record\.(?:create|edit)\.(?:show|change\.)/.test(event.type)) productPanel(shell, event.record);
    if (['receipts', 'issues', 'purchase_orders'].includes(role)) shell.append(element('p', 'st-inv-note', '当前可保存草稿。提交、确认、入账与冲销暂未开放；页面校验不能替代服务端权限。'));
    host.append(shell);
  }
  function productPanel(shell, record) {
    const panel = element('div', 'st-inv-product-panel');
    const rowLabel = element('label', 'st-inv-control-label', '明细行');
    const rows = element('select', 'st-inv-select');
    rows.setAttribute('aria-label', '选择明细行');
    const table = role === 'purchase_orders' ? 'po_lines' : 'lines';
    function refreshRows(nextRecord) {
      const selected = rows.value;
      rows.replaceChildren();
      for (const [index, row] of (value(nextRecord, table) || []).entries()) {
        const option = element('option', '', '第 ' + (index + 1) + ' 行 · ' + (value(row.value, 'product_name_snap') || '未选商品'));
        option.value = value(row.value, 'line_id');
        rows.append(option);
      }
      if (Array.from(rows.options).some(option => option.value === selected)) rows.value = selected;
    }
    refreshRows(record);
    rows.addEventListener('focus', () => {
      try { refreshRows(adapt(k.app.record.get().record)); }
      catch (error) { rows.replaceChildren(); }
    });
    rowLabel.append(rows);
    const codeLabel = element('label', 'st-inv-control-label', '商品编码');
    const input = element('input', 'st-inv-input');
    input.placeholder = '输入准确商品编码';
    input.maxLength = 64;
    codeLabel.append(input);
    const button = element('button', 'st-inv-button', '带入商品');
    button.type = 'button';
    const message = element('p', 'st-inv-panel-message', '按商品编码读取商品，并带入所选明细行。');
    message.setAttribute('aria-live', 'polite');
    button.addEventListener('click', async function () {
      button.disabled = true;
      try {
        const code = input.value.trim();
        if (!code) throw new Error('请输入商品编码。');
        const selectedLine = rows.value;
        const generation = panelGeneration;
        const productCode = config.fieldCodes && config.fieldCodes.products && config.fieldCodes.products.root.product_code;
        if (!productCode || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(productCode)) throw new Error('商品编码字段映射无效。');
        const query = productCode + ' = ' + JSON.stringify(code) + ' limit 2';
        const response = await k.api(k.api.url('/k/v1/records.json', true), 'GET', { app: config.apps.products, query });
        if (response.records.length !== 1) throw new Error('未找到唯一匹配商品，请核对编码。');
        if (generation !== panelGeneration || input.value.trim() !== code || rows.value !== selectedLine) throw new Error('选择已变化，请重新带入商品。');
        const latest = k.app.record.get();
        const logical = adapt(latest.record);
        assertDraft(role, logical);
        const row = (value(logical, table) || []).find(item => value(item.value, 'line_id') === selectedLine);
        if (!row) throw new Error('所选明细行已经变化，请重新选择。');
        const product = adapt(response.records[0], 'products');
        applyProduct(role, row.value, product);
        k.app.record.set(latest);
        message.textContent = '已带入 ' + value(product, 'product_name') + '。请核对数量。';
      } catch (error) { message.textContent = error.message || '商品读取失败，请稍后重试。'; }
      finally { button.disabled = false; }
    });
    panel.append(rowLabel, codeLabel, button, message);
    shell.append(panel);
  }
  function lockFields(event) {
    const definition = config.profile[role];
    const isCreate = event.type.includes('.create.');
    const blocked = role === 'lot_balances' || role === 'inventory_postings' || (stateFields[role] && value(event.record, stateFields[role]) !== 'draft');
    const lock = (fields, specs) => Object.entries(specs).forEach(([code, spec]) => {
      if (!fields[code]) return;
      const identity = code.endsWith('_id') && spec.format === 'uuid';
      fields[code].disabled = blocked || spec.ownership === 'system' || spec.ownership === 'derived' || (spec.ownership === 'fixed' && (!isCreate || identity));
    });
    lock(event.record, definition.root);
    for (const [table, spec] of Object.entries(definition.tables)) for (const row of value(event.record, table) || []) lock(row.value, spec.fields);
    return event;
  }
  const shows = ['app.record.create.show', 'app.record.edit.show'];
  k.events.on(shows, withRecord(function (event) {
    if (!['lot_balances', 'inventory_postings'].includes(role)) {
      try {
        if (event.type === 'app.record.create.show') initialize(role, event.record, options(true));
        else assertDraft(role, event.record);
      } catch (error) { event.error = error.message; }
    } else event.error = '此应用仅供查看，数据由入账服务生成。';
    lockFields(event);
    header(event);
    return event;
  }));
  const table = role === 'purchase_orders' ? 'po_lines' : (role === 'receipts' || role === 'issues' ? 'lines' : null);
  const tableCode = table && config.fieldCodes && config.fieldCodes[role] && config.fieldCodes[role].tables && config.fieldCodes[role].tables[table] && config.fieldCodes[role].tables[table].code;
  if (tableCode) k.events.on(['app.record.create.change.' + tableCode, 'app.record.edit.change.' + tableCode], withRecord(function (event) {
    initialize(role, event.record, options(false));
    lockFields(event);
    header(event);
    return event;
  }));
  k.events.on(['app.record.create.submit', 'app.record.edit.submit'], withRecord(function (event) {
    try {
      initialize(role, event.record, options(false));
      validate(role, event.record, config.profile);
    } catch (error) { event.error = error.message || '草稿校验失败。'; }
    return event;
  }));
  k.events.on(['app.record.index.edit.show', 'app.record.index.edit.submit'], function (event) {
    event.error = '请打开记录详情后编辑，确保完成草稿校验。';
    return event;
  });
  k.events.on(['app.record.detail.delete.submit', 'app.record.index.delete.submit'], function (event) {
    event.error = '为保留身份与历史，此样板暂不开放删除。';
    return event;
  });
  k.events.on(['app.record.index.show', 'app.record.detail.show'], withRecord(function (event) { header(event); return event; }));
}(typeof window === 'undefined' ? globalThis : window));
