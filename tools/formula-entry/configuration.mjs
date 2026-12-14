import { freezeDeep } from '../source-business/pure.mjs';

export const target = freezeDeep({
  origin: 'https://ndxlpzp2vhiq.cybozu.com',
  environment_id: 'customer-source',
  system_id: 'formula_balance',
  space_id: '16',
  thread_id: '16',
  apps: [{ id: 'formulas', app_id: '59' }, { id: 'operation_audit', app_id: '60' }],
});

export const resultFields = Object.freeze(['result_status', 'result_operation_key', 'result_formula_key', 'result_link']);
const actionNames = ['formula.prepare', 'formula.freeze'];
const text = (code, label, maxLength = '255') => ({ type: 'SINGLE_LINE_TEXT', code, label, required: false, unique: false, maxLength });
const properties = {
  action: {
    type: 'DROP_DOWN', code: 'action', label: '配方操作', required: true,
    options: Object.fromEntries(actionNames.map((label, index) => [label, { label, index: String(index) }])),
  },
  business_date: { type: 'DATE', code: 'business_date', label: '业务日期', required: true },
  family: text('family', '配方族', '32'),
  version: text('version', '版本号', '6'),
  product: text('product', '产品名称', '128'),
  composition: {
    type: 'SUBTABLE', code: 'composition', label: '五阶段组分',
    fields: {
      material: text('material', '材料代号', '128'), phase: text('phase', '阶段', '16'),
      role: text('role', '组分角色', '8'), dosage: text('dosage', '比例（%）', '16'),
    },
  },
  draft_request_id: text('draft_request_id', '草稿申请编号', '32'),
  formula_id: text('formula_id', '配方记录编号', '32'),
  formula_revision: text('formula_revision', '配方记录版本', '32'),
  result_status: text('result_status', '处理结果'),
  result_operation_key: text('result_operation_key', '处理编号', '64'),
  result_formula_key: text('result_formula_key', '配方编号', '64'),
  result_link: text('result_link', '配方链接'),
};
const layout = Object.values(properties).map(({ type, code, fields }) => type === 'SUBTABLE'
  ? { type, code, fields: Object.values(fields).map(({ type, code }) => ({ type, code })) }
  : { type: 'ROW', fields: [{ code, type }] });
export const configuration = freezeDeep({ schema_version: '0.1', name: '配方草稿与冻结申请', properties, layout });

const everyone = { type: 'GROUP', code: 'everyone' };
const user = (code) => ({ type: 'USER', code });
const rights = (entity, { view = false, add = false, edit = false, manage = false } = {}) => ({
  entity, appEditable: manage, recordViewable: view, recordAddable: add, recordEditable: edit,
  recordDeletable: false, recordImportable: false, recordExportable: false, includeSubs: false,
});
const recordRights = (entity, viewable, editable = false) => ({ entity, viewable, editable, deletable: false, includeSubs: false });
const fieldRight = (entity, accessibility) => ({ entity, accessibility, includeSubs: false });

export function expectedPermissions(policy, creatorField) {
  const executor = user(policy.executor_code);
  const operators = policy.requester_codes.map(user);
  const admin = rights(executor, { view: true, add: true, edit: true, manage: true });
  return {
    formulas: { app: [admin, ...operators.map((actor) => rights(actor, { view: true })), rights(everyone)], record: [], field: [] },
    operation_audit: { app: [admin, rights(everyone)], record: [], field: [] },
    inbox: {
      app: [admin, ...operators.map((actor) => rights(actor, { view: true, add: true })), rights(everyone)],
      record: [{ filterCond: '', entities: [
        recordRights(executor, true, true),
        recordRights({ type: 'FIELD_ENTITY', code: creatorField }, true),
        recordRights(everyone, false),
      ] }],
      field: resultFields.map((code) => ({ code, entities: [
        fieldRight(executor, 'WRITE'), ...operators.map((actor) => fieldRight(actor, 'READ')), fieldRight(everyone, 'NONE'),
      ] })),
    },
  };
}
