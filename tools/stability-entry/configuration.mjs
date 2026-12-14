import { freezeDeep } from '../source-business/pure.mjs';

export const target = freezeDeep({
  origin: 'https://ndxlpzp2vhiq.cybozu.com', environment_id: 'customer-source',
  system_id: 'stability_followup', space_id: '20', thread_id: '20',
  apps: [{ id: 'batch', app_id: '70' }, { id: 'observation', app_id: '71' }, { id: 'operation_audit', app_id: '72' }],
});
export const pilotPolicy = freezeDeep({
  executor_code: 'moreish337@tutamail.com',
  recorder_code: 'steward_test_requester',
  reviser_code: 'steward_test_operator',
  batch_record_key: 'SYN-NATIVE-STABILITY',
});
export const requestFields = Object.freeze([
  'action', 'batch_id', 'batch_revision', 'observation_id', 'observation_revision', 'measured_date', 'readings_json', 'reason',
]);
export const resultFields = Object.freeze(['result_status', 'result_operation_key', 'result_observation_key', 'result_link']);
export const requesterCodes = Object.freeze([pilotPolicy.recorder_code, pilotPolicy.reviser_code]);
const singleLine = (code, label, maxLength = '255') =>
  ({ type: 'SINGLE_LINE_TEXT', code, label, required: false, unique: false, maxLength });
const properties = {
  action: {
    type: 'DROP_DOWN', code: 'action', label: '观测操作', required: true,
    options: Object.fromEntries(['observation.record', 'observation.revise'].map((label, index) => [label, { label, index: String(index) }])),
  },
  batch_id: singleLine('batch_id', '批次记录编号', '32'),
  batch_revision: singleLine('batch_revision', '批次记录版本', '32'),
  observation_id: singleLine('observation_id', '观测记录编号', '32'),
  observation_revision: singleLine('observation_revision', '观测记录版本', '32'),
  measured_date: { type: 'DATE', code: 'measured_date', label: '实际观测日', required: true },
  readings_json: { type: 'MULTI_LINE_TEXT', code: 'readings_json', label: '八项读数', required: true },
  reason: singleLine('reason', '修订原因', '128'),
  result_status: singleLine('result_status', '处理结果'),
  result_operation_key: singleLine('result_operation_key', '处理编号', '64'),
  result_observation_key: singleLine('result_observation_key', '观测编号', '64'),
  result_link: singleLine('result_link', '观测结果链接'),
};
export const configuration = freezeDeep({
  schema_version: '0.1', name: '稳定性观测登记与修订',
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
    batch: business(),
    observation: business(),
    operation_audit: { app: [admin, appRights(everyone)], record: [], field: [] },
    inbox: {
      app: [admin, ...ordinary.map(entity => appRights(entity, { view: true, add: true })), appRights(everyone)],
      record: [{ filterCond: '', entities: [recordRights(executor, true, true), recordRights({ type: 'FIELD_ENTITY', code: creatorField }, true), recordRights(everyone, false)] }],
      field: resultFields.map(code => ({ code, entities: [fieldRights(executor, 'WRITE'), ...ordinary.map(entity => fieldRights(entity, 'READ')), fieldRights(everyone, 'NONE')] })),
    },
  };
}
