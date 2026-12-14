import { freezeDeep } from '../source-business/pure.mjs';

export const target = freezeDeep({
  origin: 'https://ndxlpzp2vhiq.cybozu.com', environment_id: 'customer-source',
  system_id: 'po_commission_release', space_id: '19', thread_id: '19',
  apps: [{ id: 'po_group', app_id: '67' }, { id: 'amount_fact', app_id: '68' }, { id: 'operation_audit', app_id: '69' }],
});

export const pilotPolicy = freezeDeep({
  executor_code: 'moreish337@tutamail.com',
  reconciler_code: 'steward_test_requester', amender_code: 'steward_test_operator',
  pilot_group_key: 'SYN-NATIVE-PO', pilot_fact_keys: ['SYN-NATIVE-PO-ORDER', 'SYN-NATIVE-PO-BOOKING', 'SYN-NATIVE-PO-RECEIVABLE'],
});
export const requesterCodes = Object.freeze([pilotPolicy.reconciler_code, pilotPolicy.amender_code]);
export const resultFields = Object.freeze(['result_status', 'result_operation_key', 'result_po_key', 'result_link']);
const text = (code, label, maxLength = '255') => ({ type: 'SINGLE_LINE_TEXT', code, label, required: false, unique: false, maxLength });
const properties = {
  action: {
    type: 'DROP_DOWN', code: 'action', label: 'PO 操作', required: true,
    options: Object.fromEntries(['po.reconcile', 'fact.amend'].map((label, index) => [label, { label, index: String(index) }])),
  },
  group_id: text('group_id', '对账组记录编号', '32'),
  group_revision: text('group_revision', '对账组记录版本', '32'),
  fact_id: text('fact_id', '金额事实记录编号', '32'),
  fact_revision: text('fact_revision', '金额事实记录版本', '32'),
  amount: text('amount', '更正金额', '16'),
  settlement: text('settlement', '结清状态', '16'),
  business_date: { type: 'DATE', code: 'business_date', label: '判定日期', required: true },
  result_status: text('result_status', '处理结果'),
  result_operation_key: text('result_operation_key', '处理编号', '64'),
  result_po_key: text('result_po_key', 'PO 编号', '64'),
  result_link: text('result_link', 'PO 链接'),
};
const layout = Object.values(properties).map(({ code, type }) => ({ type: 'ROW', fields: [{ code, type }] }));
export const configuration = freezeDeep({ schema_version: '0.1', name: 'PO 三方对账与事实更正申请', properties, layout });

const everyone = { type: 'GROUP', code: 'everyone' };
const user = (code) => ({ type: 'USER', code });
const rights = (entity, { view = false, add = false, edit = false, manage = false } = {}) => ({
  entity, appEditable: manage, recordViewable: view, recordAddable: add, recordEditable: edit,
  recordDeletable: false, recordImportable: false, recordExportable: false, includeSubs: false,
});
const recordRights = (entity, viewable, editable = false) => ({ entity, viewable, editable, deletable: false, includeSubs: false });
const fieldRight = (entity, accessibility) => ({ entity, accessibility, includeSubs: false });

export function expectedPermissions(creatorField) {
  const executor = user(pilotPolicy.executor_code), ordinary = requesterCodes.map(user);
  const admin = rights(executor, { view: true, add: true, edit: true, manage: true });
  const business = () => ({ app: [admin, ...ordinary.map((entity) => rights(entity, { view: true })), rights(everyone)], record: [], field: [] });
  return {
    po_group: business(),
    amount_fact: business(),
    operation_audit: { app: [admin, rights(everyone)], record: [], field: [] },
    inbox: {
      app: [admin, ...ordinary.map((entity) => rights(entity, { view: true, add: true })), rights(everyone)],
      record: [{ filterCond: '', entities: [recordRights(executor, true, true), recordRights({ type: 'FIELD_ENTITY', code: creatorField }, true), recordRights(everyone, false)] }],
      field: resultFields.map((code) => ({ code, entities: [fieldRight(executor, 'WRITE'), ...ordinary.map((entity) => fieldRight(entity, 'READ')), fieldRight(everyone, 'NONE')] })),
    },
  };
}
