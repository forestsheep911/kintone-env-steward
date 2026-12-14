import { freezeDeep } from '../source-business/pure.mjs';

// This single fixed definition is deliberately independent of the old business model.
const labels = {
  action: '操作', rfq_key: '询价', quote_key: '报价任务', input_version: '询价版本', input_digest: '询价摘要', quote_version: '报价版本',
  title: '询价标题', requested_date: '询价日期', dispatch_date: '分派日期', feedback_date: '反馈日期', material_code: '物料编码', supplier_name: '供应商', contact_name: '联系人', contact_phone: '联系电话', manufacturer_model: '厂家型号', confirmed_brand: '确认品牌', procurement_note: '采购备注', moq: '最小订购量', lead_days: '交期（天）', purchase_price: '采购价', sales_price: '销售价',
  product_name: '产品名称', product_model: '产品型号', product_line: '产品线', requested_brand: '需求品牌', unit: '单位', quantity: '数量',
  result_status: '处理结果', result_operation_key: '处理编号', result_rfq_key: '询价编号', result_quote_key: '报价编号', result_link: '结果链接',
};
export const REQUEST_FIELDS = Object.freeze(['action', 'rfq_key', 'quote_key', 'input_version', 'input_digest', 'quote_version', 'title', 'requested_date', 'dispatch_date', 'feedback_date', 'material_code', 'supplier_name', 'contact_name', 'contact_phone', 'manufacturer_model', 'confirmed_brand', 'procurement_note', 'moq', 'lead_days', 'purchase_price', 'sales_price']);
export const LINE_FIELDS = Object.freeze(['product_name', 'product_model', 'product_line', 'requested_brand', 'unit', 'quantity']);
export const RESULT_FIELDS = Object.freeze(['result_status', 'result_operation_key', 'result_rfq_key', 'result_quote_key', 'result_link']);
const text = (code) => ({ type: 'SINGLE_LINE_TEXT', code, label: labels[code], required: false, unique: false, maxLength: '255' });
const date = (code) => ({ type: 'DATE', code, label: labels[code], required: false });
const fields = Object.fromEntries(REQUEST_FIELDS.map((code) => [code, code === 'action' ? { type: 'DROP_DOWN', code, label: labels[code], required: true, options: Object.fromEntries(['rfq.create', 'rfq.dispatch', 'quote.feedback'].map((label, index) => [label, { label, index: String(index) }])) } : code.endsWith('_date') ? date(code) : text(code)]));
fields.lines = { type: 'SUBTABLE', code: 'lines', label: '询价明细', fields: Object.fromEntries(LINE_FIELDS.map((code) => [code, text(code)])) };
for (const code of RESULT_FIELDS) fields[code] = text(code);
export const RFQ_ENTRY_CONFIGURATION = freezeDeep({
  name: '询价协作请求', properties: fields,
  layout: [...REQUEST_FIELDS.slice(0, 9).map((code) => ({ type: 'ROW', fields: [{ code, type: fields[code].type }] })),
    { type: 'SUBTABLE', code: 'lines', fields: LINE_FIELDS.map((code) => ({ code, type: 'SINGLE_LINE_TEXT' })) },
    ...REQUEST_FIELDS.slice(9).concat(RESULT_FIELDS).map((code) => ({ type: 'ROW', fields: [{ code, type: fields[code].type }] }))],
});

const user = (code) => ({ type: 'USER', code });
const appRights = (code, { view = true, add = false, edit = false, remove = false, manage = false } = {}) => ({ entity: user(code), appEditable: manage, recordViewable: view, recordAddable: add, recordEditable: edit, recordDeletable: remove, recordImportable: false, recordExportable: false, includeSubs: false });
/** Desired settings are fixed for this pilot; session tests must prove effective behavior. */
export function desiredPermissions(creatorField) {
  if (typeof creatorField !== 'string' || !creatorField || Object.hasOwn(fields, creatorField)) throw new Error('invalid-creator-field');
  const executor = 'moreish337@tutamail.com', requester = 'steward_test_requester', operator = 'steward_test_operator', reviewer = 'steward_test_reviewer';
  const everyone = { type: 'GROUP', code: 'everyone' };
  return {
    app: [appRights(executor, { add: true, edit: true, remove: true, manage: true }), appRights(requester, { add: true }), appRights(operator, { add: true }), appRights(reviewer), { entity: everyone, appEditable: false, recordViewable: false, recordAddable: false, recordEditable: false, recordDeletable: false, recordImportable: false, recordExportable: false, includeSubs: false }],
    record: [{ filterCond: '', entities: [
      { entity: user(executor), viewable: true, editable: true, deletable: true, includeSubs: false },
      { entity: user(reviewer), viewable: true, editable: false, deletable: false, includeSubs: false },
      { entity: { type: 'FIELD_ENTITY', code: creatorField }, viewable: true, editable: false, deletable: false, includeSubs: false },
      { entity: everyone, viewable: false, editable: false, deletable: false, includeSubs: false },
    ] }],
    field: RESULT_FIELDS.map((code) => ({ code, entities: [
      { entity: user(executor), accessibility: 'WRITE', includeSubs: false },
      { entity: user(requester), accessibility: 'READ', includeSubs: false },
      { entity: user(operator), accessibility: 'READ', includeSubs: false },
      { entity: user(reviewer), accessibility: 'READ', includeSubs: false },
      { entity: everyone, accessibility: 'NONE', includeSubs: false },
    ] })),
  };
}

/** Fail closed on field, layout, metadata, permission, and deployment drift. */
export async function checkConfiguration(readback, { appId, spaceId, threadId, creatorField }) {
  const { compareSubsystemFields, normalizeSubsystemLayout, demand, same } = await import('../subsystem-configuration.mjs');
  const initial = readback.initial;
  demand(initial?.fields?.properties && initial?.layout?.layout, 'missing-initial-native');
  const system = initial.fields.properties;
  const types = ['RECORD_NUMBER', 'CREATOR', 'CREATED_TIME', 'MODIFIER', 'UPDATED_TIME', 'STATUS', 'STATUS_ASSIGNEE', 'CATEGORY'];
  demand(same(Object.values(system).map((f) => f.type).sort(), types.sort()), 'unexpected-initial-fields');
  for (const [code, field] of Object.entries(system)) {
    demand(field.code === code && !Object.hasOwn(RFQ_ENTRY_CONFIGURATION.properties, code) && Object.keys(field).every((key) => ['type', 'code', 'label', 'noLabel', 'enabled'].includes(key)), 'unexpected-initial-field');
    if (['STATUS', 'CATEGORY', 'STATUS_ASSIGNEE'].includes(field.type)) demand(field.enabled === false || (field.type === 'STATUS_ASSIGNEE' && field.enabled === undefined), 'unexpected-system-feature');
  }
  demand(system[creatorField]?.type === 'CREATOR' && Object.values(system).filter((field) => field.type === 'CREATOR').length === 1, 'creator-field-mismatch');
  const originalLayout = normalizeSubsystemLayout(initial.layout.layout);
  demand(originalLayout.every((row) => row.type === 'ROW' && row.fields.every((f) => system[f.code]?.type === f.type)), 'initial-layout-mismatch');
  const properties = readback.fields?.properties;
  demand(properties && same(Object.fromEntries(Object.entries(properties).filter(([code]) => Object.hasOwn(system, code))), system), 'system-fields-changed');
  compareSubsystemFields(Object.fromEntries(Object.entries(properties).filter(([code]) => !Object.hasOwn(system, code))), RFQ_ENTRY_CONFIGURATION.properties);
  demand(same(normalizeSubsystemLayout(readback.layout?.layout), [...RFQ_ENTRY_CONFIGURATION.layout, ...originalLayout]), 'layout-mismatch');
  demand(readback.fields.revision === readback.layout.revision, 'configuration-revision-mismatch');
  const m = readback.metadata;
  demand(m?.appId === appId && m.name === RFQ_ENTRY_CONFIGURATION.name && m.spaceId === spaceId && m.threadId === threadId, 'metadata-mismatch');
  const wanted = desiredPermissions(creatorField);
  for (const [key, name] of [['appPermissions', 'app'], ['recordPermissions', 'record'], ['fieldPermissions', 'field']]) demand(same(readback[key]?.rights, wanted[name]) && readback[key]?.revision === readback.fields.revision, `permission-${name}-mismatch`);
  demand(readback.status?.apps?.length === 1 && readback.status.apps[0].app === appId && readback.status.apps[0].status === 'SUCCESS', 'deployment-not-successful');
  return true;
}
