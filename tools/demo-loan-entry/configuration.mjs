import { freezeDeep } from '../source-business/pure.mjs';

export const equipment = freezeDeep({
  'SYN-NATIVE-DEMO-A': 'SYN-DEMO-SN-A01',
  'SYN-NATIVE-DEMO-B': 'SYN-DEMO-SN-B02',
});
const [a, b] = Object.values(equipment);
export const loans = freezeDeep({
  'SYN-NATIVE-LOAN-A': [a],
  'SYN-NATIVE-LOAN-PAIR': [a, b],
  'SYN-NATIVE-LOAN-B': [b],
  'SYN-NATIVE-LOAN-A-NEXT': [a],
});
export const target = freezeDeep({
  origin: 'https://ndxlpzp2vhiq.cybozu.com', environment_id: 'customer-source',
  system_id: 'serialized_demo_loan', space_id: '23', thread_id: '23',
  apps: [{ id: 'equipment', app_id: '80' }, { id: 'loan', app_id: '81' }, { id: 'operation_audit', app_id: '82' }],
});
export const pilotPolicy = freezeDeep({
  executor_code: 'moreish337@tutamail.com', issuing_code: 'steward_test_requester',
  returning_code: 'steward_test_operator', equipment, loans,
});
export const requesterCodes = Object.freeze([pilotPolicy.issuing_code, pilotPolicy.returning_code]);
export const requestFields = Object.freeze(['action', 'loan_id', 'loan_revision', 'equipment_basis', 'effective_date']);
export const resultFields = Object.freeze(['result_status', 'result_operation_key', 'result_loan_key', 'result_link']);
const single = (code, label, maxLength = '255') =>
  ({ type: 'SINGLE_LINE_TEXT', code, label, required: false, unique: false, maxLength });
const properties = {
  action: {
    type: 'DROP_DOWN', code: 'action', label: '样机操作', required: true,
    options: Object.fromEntries(['loan.issue', 'loan.return'].map((label, index) => [label, { label, index: String(index) }])),
  },
  loan_id: single('loan_id', '借单记录编号', '32'),
  loan_revision: single('loan_revision', '借单记录版本', '32'),
  equipment_basis: single('equipment_basis', '整单设备版本', '255'),
  effective_date: { type: 'DATE', code: 'effective_date', label: '实际借还日期', required: true },
  result_status: single('result_status', '处理结果'),
  result_operation_key: single('result_operation_key', '处理编号', '64'),
  result_loan_key: single('result_loan_key', '借单编号', '64'),
  result_link: single('result_link', '借单记录链接'),
};
export const configuration = freezeDeep({
  schema_version: '0.1', name: '样机借出与归还申请', properties,
  layout: Object.values(properties).map(({ code, type }) => ({ type: 'ROW', fields: [{ code, type }] })),
});

const everyone = { type: 'GROUP', code: 'everyone' };
const user = (code) => ({ type: 'USER', code });
const appRights = (entity, { view = false, add = false, edit = false, manage = false } = {}) => ({
  entity, appEditable: manage, recordViewable: view, recordAddable: add, recordEditable: edit,
  recordDeletable: false, recordImportable: false, recordExportable: false, includeSubs: false,
});
const recordRights = (entity, viewable, editable = false) => ({ entity, viewable, editable, deletable: false, includeSubs: false });
const fieldRights = (entity, accessibility) => ({ entity, accessibility, includeSubs: false });

export function expectedPermissions(creatorField) {
  const executor = user(pilotPolicy.executor_code), ordinary = requesterCodes.map(user);
  const admin = appRights(executor, { view: true, add: true, edit: true, manage: true });
  const business = () => ({ app: [admin, ...ordinary.map(entity => appRights(entity, { view: true })), appRights(everyone)], record: [], field: [] });
  return {
    equipment: business(),
    loan: business(),
    operation_audit: { app: [admin, appRights(everyone)], record: [], field: [] },
    inbox: {
      app: [admin, ...ordinary.map(entity => appRights(entity, { view: true, add: true })), appRights(everyone)],
      record: [{ filterCond: '', entities: [recordRights(executor, true, true), recordRights({ type: 'FIELD_ENTITY', code: creatorField }, true), recordRights(everyone, false)] }],
      field: resultFields.map(code => ({ code, entities: [fieldRights(executor, 'WRITE'), ...ordinary.map(entity => fieldRights(entity, 'READ')), fieldRights(everyone, 'NONE')] })),
    },
  };
}
