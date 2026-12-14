import { closedObject, keySchema, keyField, textField, numberField, choiceField, requireBusiness, decide, digest, facts, uniqueFact, uniqueValues, create, update, businessDate } from '../pure.mjs';

const text = { type: 'string', minLength: 1, maxLength: 128 }, hash = { type: 'string', pattern: '^[a-f0-9]{64}$' }, optionalKey = { anyOf: [keySchema, { const: '' }] };
const familyInput = closedObject({ document_number: text, document_type: text, title: text });
const draftInput = closedObject({ record_key: keySchema, family_key: keySchema, version_name: text, content_digest: hash });
const dateField = (code) => ({ code, label: code, type: 'DATE' });
export const familyKey = (number, type) => digest({ document_number: number.trim(), document_type: type.trim() });
const label = (index) => index === 0 ? '-' : String.fromCharCode(64 + index);
const fields = (codes) => codes.map((code) => textField(code, code, { maxLength: 128 }));
export const definition = {
  schema_version: '0.1', id: 'controlled_document_release', name: '工程文档家族与受控版本发布', purpose: '单操作者文档元数据发布和作废，保留内容身份及版本链；不实现附件流转或审批。',
  apps: [
    { id: 'family', name: '文档家族', description: '文件号和类型唯一家族及活动版指针。', fields: [keyField(), ...['document_number', 'document_type', 'title'].map((code) => textField(code, code, { required: true, maxLength: 128 })), ...fields(['active_version_key', 'last_released_version_key']), numberField('last_release_index', '最近发布序号', 0, { required: true, minValue: '-1', maxValue: '26' }), choiceField('state', '状态', ['never_released', 'active', 'no_active']), dateField('last_change_date')], acceptance: ['同家族最多一个活动版本。'] },
    { id: 'version', name: '文档版本', description: '不可复用的草稿候选、发布及作废事实。', fields: [keyField(), textField('family_key', '文档家族', { required: true, maxLength: 64 }), textField('version_name', '版本名称', { required: true, maxLength: 128 }), textField('content_digest', '内容摘要', { required: true, maxLength: 64 }), choiceField('state', '状态', ['draft', 'released', 'obsolete']), numberField('release_index', '发布序号', 0, { minValue: '0', maxValue: '26' }), ...fields(['version_label', 'control_number', 'obsolete_reason', 'predecessor_version_key']), dateField('released_date'), dateField('obsolete_date')], acceptance: ['先作废，再发布下一版本。', '内容摘要在发布和作废期间不变。'] },
  ],
  initial_schema: closedObject({ families: { type: 'array', maxItems: 5, items: familyInput }, draft_versions: { type: 'array', maxItems: 20, items: draftInput } }),
  rules: [
    { id: 'D01', classification: 'source-observed', statement: '同文件号和类型最多一个活动版本，后续发布前必须作废。' },
    { id: 'D02', classification: 'source-observed', statement: '首次标签为横杠，后续依次A至Z。' },
    { id: 'D03', classification: 'new-design', statement: '规范家族身份、内容摘要及连续历史一致，失联或多义即拒绝。' },
    { id: 'D04', classification: 'new-design', statement: 'Z之后明确拒绝；作废日期不早于发布；操作者由中央审计记载。' },
  ],
  actions: [
    { id: 'document.release', payload_schema: closedObject({ family_key: keySchema, version_key: keySchema, document_number: text, document_type: text, version_name: text, content_digest: hash, expected_predecessor_key: optionalKey }), write_roles: ['family', 'version'], create_roles: [], write_fields: { family: ['active_version_key', 'last_released_version_key', 'last_release_index', 'state', 'last_change_date'], version: ['state', 'release_index', 'version_label', 'control_number', 'released_date', 'predecessor_version_key'] }, maximum_changes: 2, rule_ids: ['D01', 'D02', 'D03', 'D04'] },
    { id: 'document.obsolete', payload_schema: closedObject({ family_key: keySchema, version_key: keySchema, content_digest: hash, release_index: { type: 'integer', minimum: 0, maximum: 26 }, reason: text }), write_roles: ['family', 'version'], create_roles: [], write_fields: { family: ['active_version_key', 'state', 'last_change_date'], version: ['state', 'obsolete_date', 'obsolete_reason'] }, maximum_changes: 2, rule_ids: ['D01', 'D03', 'D04'] },
  ],
};
export function prepare(payload) {
  const families = payload.families.map((value) => {
    const number = value.document_number.trim(), type = value.document_type.trim(); requireBusiness(number && type && value.title.trim(), 'empty-document-metadata');
    return create('family', { record_key: familyKey(number, type), document_number: number, document_type: type, title: value.title, active_version_key: '', last_released_version_key: '', last_release_index: '-1', state: 'never_released', last_change_date: '' });
  });
  uniqueValues(families.map((entry) => entry.key)); uniqueValues(payload.draft_versions.map((entry) => entry.record_key));
  return [...families, ...payload.draft_versions.map((value) => { requireBusiness(value.version_name.trim(), 'empty-document-metadata'); return create('version', { ...value, state: 'draft', release_index: '', version_label: '', control_number: '', released_date: '', obsolete_date: '', obsolete_reason: '', predecessor_version_key: '' }); })];
}
function integrity(context) {
  const families = facts(context, 'family'), versions = facts(context, 'version');
  uniqueValues(families.map((entry) => entry.record.record_key)); uniqueValues(versions.map((entry) => entry.record.record_key));
  for (const { record: version } of versions) { uniqueFact(context, 'family', version.family_key); requireBusiness(/^[a-f0-9]{64}$/.test(version.content_digest), 'invalid-content-digest'); }
  for (const { record: family } of families) {
    requireBusiness(family.record_key === familyKey(family.document_number, family.document_type) && family.document_number === family.document_number.trim() && family.document_type === family.document_type.trim(), 'family-identity-mismatch');
    const own = versions.map((entry) => entry.record).filter((entry) => entry.family_key === family.record_key), released = own.filter((entry) => entry.state !== 'draft').sort((a, b) => Number(a.release_index) - Number(b.release_index)), active = own.filter((entry) => entry.state === 'released');
    requireBusiness(active.length <= 1 && (active[0]?.record_key ?? '') === family.active_version_key, 'active-version-inconsistent');
    requireBusiness(released.length === Number(family.last_release_index) + 1 && (released.at(-1)?.record_key ?? '') === family.last_released_version_key, 'version-history-inconsistent');
    requireBusiness(family.state === (active.length ? 'active' : released.length ? 'no_active' : 'never_released'), 'family-state-inconsistent');
    released.forEach((version, index) => {
      requireBusiness(version.release_index === String(index) && version.version_label === label(index) && version.control_number === `${family.record_key}#${label(index)}` && version.predecessor_version_key === (released[index - 1]?.record_key ?? ''), 'version-history-inconsistent');
      businessDate(version.released_date); if (version.state === 'obsolete') requireBusiness(businessDate(version.obsolete_date) >= version.released_date && version.obsolete_reason.trim(), 'obsolete-history-inconsistent');
      if (index < released.length - 1) requireBusiness(version.state === 'obsolete', 'predecessor-not-obsolete');
    });
  }
}
export function plan(command, context) {
  return decide(() => {
    integrity(context); businessDate(command.business_date);
    const p = command.payload, family = uniqueFact(context, 'family', p.family_key), version = uniqueFact(context, 'version', p.version_key), f = family.record, v = version.record;
    requireBusiness(command.source_key === p.version_key && v.family_key === p.family_key, 'document-association-mismatch');
    requireBusiness(v.content_digest === p.content_digest, 'document-content-drift');
    if (command.action_id === 'document.release') {
      requireBusiness(v.state === 'draft', 'version-not-draft'); requireBusiness(!f.active_version_key, 'active-version-exists');
      requireBusiness(f.document_number === p.document_number && f.document_type === p.document_type && v.version_name === p.version_name, 'document-input-drift');
      requireBusiness(p.expected_predecessor_key === f.last_released_version_key, 'predecessor-mismatch');
      const next = Number(f.last_release_index) + 1; requireBusiness(next <= 26, 'version-exhausted');
      if (p.expected_predecessor_key) requireBusiness(uniqueFact(context, 'version', p.expected_predecessor_key).record.state === 'obsolete', 'predecessor-not-obsolete');
      return [update('version', version, { state: 'released', release_index: String(next), version_label: label(next), control_number: `${f.record_key}#${label(next)}`, released_date: command.business_date, predecessor_version_key: p.expected_predecessor_key }), update('family', family, { active_version_key: v.record_key, last_released_version_key: v.record_key, last_release_index: String(next), state: 'active', last_change_date: command.business_date })];
    }
    requireBusiness(command.action_id === 'document.obsolete', 'unsupported-document-action');
    requireBusiness(v.state === 'released' && f.active_version_key === v.record_key && v.release_index === String(p.release_index), 'version-not-active');
    requireBusiness(p.reason.trim() && command.business_date >= v.released_date, 'invalid-obsolete-date-or-reason');
    return [update('version', version, { state: 'obsolete', obsolete_date: command.business_date, obsolete_reason: p.reason }), update('family', family, { active_version_key: '', state: 'no_active', last_change_date: command.business_date })];
  });
}
