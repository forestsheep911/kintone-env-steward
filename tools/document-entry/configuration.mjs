import { digest, freezeDeep } from '../source-business/pure.mjs';
import { familyKey } from '../source-business/domains/controlled-document-release.mjs';

export const documentNumber = 'SYN-NATIVE-ENG-DOC';
export const documentType = 'SOP';
export const candidates = freezeDeep({
  'SYN-NATIVE-ENG-DOC-FIRST': { name: '初版候选', digest: digest('synthetic engineering document first candidate') },
  'SYN-NATIVE-ENG-DOC-NEXT': { name: '修订候选', digest: digest('synthetic engineering document revision candidate') },
});

export const target = freezeDeep({
  origin: 'https://ndxlpzp2vhiq.cybozu.com', environment_id: 'customer-source',
  system_id: 'controlled_document_release', space_id: '21', thread_id: '21',
  apps: [{ id: 'family', app_id: '73' }, { id: 'version', app_id: '74' }, { id: 'operation_audit', app_id: '75' }],
});
export const pilotPolicy = freezeDeep({
  executor_code: 'moreish337@tutamail.com',
  publisher_code: 'steward_test_requester',
  obsoleting_code: 'steward_test_operator',
  family_key: familyKey(documentNumber, documentType),
});
export const requestFields = Object.freeze([
  'action', 'family_id', 'family_revision', 'version_id', 'version_revision', 'content_digest', 'business_date', 'reason',
]);
export const resultFields = Object.freeze(['result_status', 'result_operation_key', 'result_version_key', 'result_link']);
export const requesterCodes = Object.freeze([pilotPolicy.publisher_code, pilotPolicy.obsoleting_code]);
const singleLine = (code, label, maxLength = '255') =>
  ({ type: 'SINGLE_LINE_TEXT', code, label, required: false, unique: false, maxLength });
const properties = {
  action: {
    type: 'DROP_DOWN', code: 'action', label: '版本操作', required: true,
    options: Object.fromEntries(['document.release', 'document.obsolete'].map((label, index) => [label, { label, index: String(index) }])),
  },
  family_id: singleLine('family_id', '文档家族记录编号', '32'),
  family_revision: singleLine('family_revision', '家族记录版本', '32'),
  version_id: singleLine('version_id', '文档版本记录编号', '32'),
  version_revision: singleLine('version_revision', '文档记录版本', '32'),
  content_digest: singleLine('content_digest', '内容摘要', '64'),
  business_date: { type: 'DATE', code: 'business_date', label: '业务日期', required: true },
  reason: singleLine('reason', '作废原因', '128'),
  result_status: singleLine('result_status', '处理结果'),
  result_operation_key: singleLine('result_operation_key', '处理编号', '64'),
  result_version_key: singleLine('result_version_key', '处理的版本编号', '64'),
  result_link: singleLine('result_link', '版本记录链接'),
};
export const configuration = freezeDeep({
  schema_version: '0.1', name: '工程文档发布与作废申请',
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
    family: business(),
    version: business(),
    operation_audit: { app: [admin, appRights(everyone)], record: [], field: [] },
    inbox: {
      app: [admin, ...ordinary.map(entity => appRights(entity, { view: true, add: true })), appRights(everyone)],
      record: [{ filterCond: '', entities: [recordRights(executor, true, true), recordRights({ type: 'FIELD_ENTITY', code: creatorField }, true), recordRights(everyone, false)] }],
      field: resultFields.map(code => ({ code, entities: [fieldRights(executor, 'WRITE'), ...ordinary.map(entity => fieldRights(entity, 'READ')), fieldRights(everyone, 'NONE')] })),
    },
  };
}
