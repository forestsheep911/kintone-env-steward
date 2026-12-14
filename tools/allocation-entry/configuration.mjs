import { freezeDeep } from '../source-business/pure.mjs';

export const month = '2026-11';
export const projects = freezeDeep({
  'SYN-NATIVE-ALLOC-ALPHA': { label: '合成项目甲', declaration: 'SYN-NATIVE-ALLOC-ALPHA-NOV26' },
  'SYN-NATIVE-ALLOC-BETA': { label: '合成项目乙', declaration: 'SYN-NATIVE-ALLOC-BETA-NOV26' },
});
export const employees = freezeDeep({
  'SYN-NATIVE-ALLOC-E1': '合成员工甲',
  'SYN-NATIVE-ALLOC-E2': '合成员工乙',
});
export const lines = Object.freeze(['L1', 'L2']);
export const target = freezeDeep({
  origin: 'https://ndxlpzp2vhiq.cybozu.com', environment_id: 'customer-source',
  system_id: 'project_month_allocation', space_id: '22', thread_id: '22',
  apps: [{ id: 'declaration', app_id: '76' }, { id: 'contribution', app_id: '77' },
    { id: 'employee_month', app_id: '78' }, { id: 'operation_audit', app_id: '79' }],
});
export const pilotPolicy = freezeDeep({
  executor_code: 'moreish337@tutamail.com',
  submitter_code: 'steward_test_requester',
  coordinator_code: 'steward_test_operator',
  month, projects, employees, lines,
});
export const requestFields = Object.freeze([
  'action', 'project_key', 'declaration_id', 'declaration_revision', 'effective_date', 'rows_json', 'summary_basis',
]);
export const resultFields = Object.freeze(['result_status', 'result_operation_key', 'result_declaration_key', 'result_link']);
export const requesterCodes = Object.freeze([pilotPolicy.submitter_code, pilotPolicy.coordinator_code]);
const actionCodes = ['allocation.submit', 'allocation.collect', 'allocation.replace'];
const single = (code, label, maxLength = '255') =>
  ({ type: 'SINGLE_LINE_TEXT', code, label, required: false, unique: false, maxLength });
const properties = {
  action: {
    type: 'DROP_DOWN', code: 'action', label: '人员分配操作', required: true,
    options: Object.fromEntries(actionCodes.map((label, index) => [label, { label, index: String(index) }])),
  },
  project_key: single('project_key', '项目编号', '64'),
  declaration_id: single('declaration_id', '申报记录编号', '32'),
  declaration_revision: single('declaration_revision', '申报记录版本', '32'),
  effective_date: { type: 'DATE', code: 'effective_date', label: '业务日期', required: true },
  rows_json: { type: 'MULTI_LINE_TEXT', code: 'rows_json', label: '分配行', required: false },
  summary_basis: single('summary_basis', '汇总版本', '128'),
  result_status: single('result_status', '处理结果'),
  result_operation_key: single('result_operation_key', '处理编号', '64'),
  result_declaration_key: single('result_declaration_key', '申报编号', '64'),
  result_link: single('result_link', '申报链接'),
};
export const configuration = freezeDeep({
  schema_version: '0.1', name: '项目月度人员分配申报与归集',
  properties, layout: Object.values(properties).map(({ code, type }) => ({ type: 'ROW', fields: [{ code, type }] })),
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
    declaration: business(),
    contribution: business(),
    employee_month: business(),
    operation_audit: { app: [admin, appRights(everyone)], record: [], field: [] },
    inbox: {
      app: [admin, ...ordinary.map(entity => appRights(entity, { view: true, add: true })), appRights(everyone)],
      record: [{ filterCond: '', entities: [recordRights(executor, true, true), recordRights({ type: 'FIELD_ENTITY', code: creatorField }, true), recordRights(everyone, false)] }],
      field: resultFields.map(code => ({ code, entities: [fieldRights(executor, 'WRITE'), ...ordinary.map(entity => fieldRights(entity, 'READ')), fieldRights(everyone, 'NONE')] })),
    },
  };
}
