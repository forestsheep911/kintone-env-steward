import { freezeDeep } from '../source-business/pure.mjs';

export const target = freezeDeep({
  origin: 'https://ndxlpzp2vhiq.cybozu.com', environment_id: 'customer-source',
  system_id: 'payable_cheque', space_id: '18', thread_id: '18',
  apps: [{ id: 'contract', app_id: '64' }, { id: 'cheque', app_id: '65' }, { id: 'operation_audit', app_id: '66' }],
});

export const pilotPolicy = freezeDeep({
  executor_code: 'moreish337@tutamail.com',
  issuer_code: 'steward_test_requester', settler_code: 'steward_test_operator',
  pilot_contract_key: 'SYN-NATIVE-CHQ', pilot_cheque_keys: ['SYN-NATIVE-CHQ-1', 'SYN-NATIVE-CHQ-2'],
});
export const requesterCodes = Object.freeze([pilotPolicy.issuer_code, pilotPolicy.settler_code]);
export const resultFields = Object.freeze(['result_status', 'result_operation_key', 'result_cheque_key', 'result_link']);
const text = (code, label, maxLength = '255') => ({ type: 'SINGLE_LINE_TEXT', code, label, required: false, unique: false, maxLength });
const properties = {
  action: {
    type: 'DROP_DOWN', code: 'action', label: '支票操作', required: true,
    options: Object.fromEntries(['cheque.issue', 'cheque.cash', 'cheque.void'].map((label, index) => [label, { label, index: String(index) }])),
  },
  cheque_id: text('cheque_id', '目标票据编号', '32'),
  cheque_revision: text('cheque_revision', '票据记录版本', '32'),
  contract_revision: text('contract_revision', '合同记录版本', '32'),
  business_date: { type: 'DATE', code: 'business_date', label: '业务日期', required: true },
  void_reason: text('void_reason', '作废原因'),
  result_status: text('result_status', '处理结果'),
  result_operation_key: text('result_operation_key', '处理编号', '64'),
  result_cheque_key: text('result_cheque_key', '支票编号', '64'),
  result_link: text('result_link', '支票链接'),
};
const layout = Object.values(properties).map(({ code, type }) => ({ type: 'ROW', fields: [{ code, type }] }));
export const configuration = freezeDeep({ schema_version: '0.1', name: '支票样本操作申请', properties, layout });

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
    contract: business(),
    cheque: business(),
    operation_audit: { app: [admin, rights(everyone)], record: [], field: [] },
    inbox: {
      app: [admin, ...ordinary.map((entity) => rights(entity, { view: true, add: true })), rights(everyone)],
      record: [{ filterCond: '', entities: [recordRights(executor, true, true), recordRights({ type: 'FIELD_ENTITY', code: creatorField }, true), recordRights(everyone, false)] }],
      field: resultFields.map((code) => ({ code, entities: [fieldRight(executor, 'WRITE'), ...ordinary.map((entity) => fieldRight(entity, 'READ')), fieldRight(everyone, 'NONE')] })),
    },
  };
}
