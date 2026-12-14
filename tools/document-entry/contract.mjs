import { businessDate, canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { validateInput } from '../source-business/model.mjs';
import { commitRequest, decisionFor, expectedReceipt, responseMapping } from '../source-business/transaction.mjs';
import { candidates, documentNumber, documentType, pilotPolicy, requestFields, resultFields, target } from './configuration.mjs';

export const protocol = 'document-native-command/0.1';
export { requestFields, resultFields };
const actions = Object.freeze({ 'document.release': 'publisher_code', 'document.obsolete': 'obsoleting_code' });
const id = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const sha = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const same = (left, right) => canonical(left) === canonical(right);
const closed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const readType = {
  action: 'DROP_DOWN', business_date: 'DATE',
  $id: '__ID__', $revision: '__REVISION__',
};

export const refusalMessages = Object.freeze({
  'document-stale-target': '未处理：文档家族或版本已经更新，请重新读取后提交。',
  'document-date-order': '未处理：业务日期早于最近一次版本操作，请检查日期后重试。',
  'version-not-draft': '未处理：该候选已处理，请查看当前有效版和发布历史。',
  'active-version-exists': '未处理：当前仍有有效版本，请由维护人先处理作废。',
  'version-not-active': '未处理：此版本已不是当前有效版本，请查看文档状态。',
});

function nativeValue(raw, field) {
  const native = raw[field], type = readType[field] ?? 'SINGLE_LINE_TEXT';
  requireBusiness(closed(native, ['type', 'value']) && native.type === type, 'document-command-field-type');
  const value = native.value === null && ['DATE', 'DROP_DOWN'].includes(type) ? '' : native.value;
  requireBusiness(typeof value === 'string' && value.length <= 4096, 'document-command-field-value');
  return value;
}

export function operationKey(scope, appId, recordId) {
  requireBusiness(id(appId) && id(recordId), 'document-command-identity');
  return digest({ protocol, scope_sha: digest(scope), command_app_id: appId, command_record_id: recordId });
}

export async function readCommand(client, entry, recordId) {
  const app = entry.binding.inbox_app_id;
  requireBusiness(id(app) && id(recordId) && entry.binding.creator_field === 'Created_by', 'document-command-identity');
  const fields = [...requestFields, ...resultFields, '$id', '$revision', 'Created_by'];
  const reply = await client('records', { app, query: `$id = "${recordId}" limit 2`, fields, totalCount: true });
  requireBusiness(closed(reply, ['records', 'totalCount']) && reply.totalCount === '1' &&
    Array.isArray(reply.records) && reply.records.length === 1, 'document-command-not-found');
  const [raw] = reply.records;
  requireBusiness(closed(raw, fields) && nativeValue(raw, '$id') === recordId, 'document-command-membership');
  const revision = nativeValue(raw, '$revision'), author = raw.Created_by;
  requireBusiness(id(revision) && closed(author, ['type', 'value']) && author.type === 'CREATOR' &&
    typeof author.value?.code === 'string' && author.value.code.length > 0 &&
    Object.keys(author.value).every(key => ['code', 'name'].includes(key)), 'document-command-creator');
  const readFields = keys => Object.fromEntries(keys.map(key => [key, nativeValue(raw, key)]));
  return { app_id: app, record_id: recordId, revision, creator_code: author.value.code,
    payload: readFields(requestFields), result: readFields(resultFields) };
}

function checkAuthority(loaded, entry, command) {
  requireBusiness(same(loaded.scope, target) && loaded.model.id === target.system_id &&
    loaded.domain.definition.id === target.system_id && same(entry.policy, pilotPolicy) &&
    loaded.authentication.username === pilotPolicy.executor_code, 'document-pilot-scope');
  requireBusiness(command.app_id === entry.binding.inbox_app_id && id(command.app_id) && id(command.record_id) &&
    !target.apps.some(({ app_id }) => app_id === command.app_id) &&
    closed(command.payload, requestFields) && closed(command.result, resultFields), 'document-command-binding');
  const { action, family_id, family_revision, version_id, version_revision, content_digest, business_date, reason } = command.payload;
  requireBusiness(Object.hasOwn(actions, action) && command.creator_code === entry.policy[actions[action]], 'document-requester-role');
  requireBusiness([family_id, family_revision, version_id, version_revision].every(id) && sha(content_digest), 'document-target-reference');
  businessDate(business_date);
  requireBusiness(typeof reason === 'string' && [...reason].length <= 128 && (action === 'document.release'
    ? reason === '' : reason.trim() === reason && reason.length > 0), 'document-obsolete-reason');
}

function pristine(command) {
  requireBusiness(command.revision === '1' && resultFields.every(field => command.result[field] === ''), 'document-command-not-pristine');
}

function derive(loaded, entry, command, before, { allowRefusal = false } = {}) {
  const { action, family_id, family_revision, version_id, version_revision, content_digest, business_date, reason } = command.payload;
  requireBusiness(before.guard?.record?.scope_json === canonical(loaded.scope) &&
    id(before.guard.record.generation), 'document-guard-missing');
  const families = before.roles.family.filter(row => row.id === family_id);
  const versions = before.roles.version.filter(row => row.id === version_id);
  requireBusiness(families.length === 1 && versions.length === 1, 'document-target-outside-pilot');
  const [family] = families, [version] = versions;
  const f = family.record, v = version.record, candidate = candidates[v.record_key];
  requireBusiness(f.record_key === entry.policy.family_key && f.document_number === documentNumber &&
    f.document_type === documentType && v.family_key === f.record_key && Object.hasOwn(candidates, v.record_key) &&
    candidate.digest === v.content_digest && candidate.name === v.version_name && content_digest === v.content_digest &&
    id(family.revision) && id(version.revision), 'document-target-outside-pilot');
  const stale = family.revision !== family_revision || version.revision !== version_revision;
  requireBusiness(!stale || allowRefusal && BigInt(family_revision) <= BigInt(family.revision) &&
    BigInt(version_revision) <= BigInt(version.revision), 'document-stale-target');

  const release = action === 'document.release';
  const common = { family_key: f.record_key, version_key: v.record_key, content_digest };
  const input = validateInput({
    schema_version: '0.1', kind: 'source-business-command', system_id: target.system_id, contract_version: '0.1',
    action_id: action, source_key: v.record_key, occurrence_key: `document:${command.app_id}:${command.record_id}`,
    business_date, payload: release ? {
      ...common, document_number: f.document_number, document_type: f.document_type,
      version_name: v.version_name, expected_predecessor_key: f.last_released_version_key,
    } : { ...common, release_index: Number(v.release_index), reason },
  }, loaded.model);
  const decision = decisionFor(loaded.domain, input, before);
  requireBusiness(decision.kind === 'planned' || allowRefusal &&
    (Object.hasOwn(refusalMessages, decision.code) || decision.code === 'invalid-obsolete-date-or-reason'),
  decision.code ?? 'document-command-refused');
  if (decision.kind === 'planned') {
    const planned = [version, family];
    requireBusiness(decision.changes.length === 2 && decision.changes.every((change, index) =>
      change.kind === 'update' && change.role === ['version', 'family'][index] && change.id === planned[index].id &&
      change.revision === planned[index].revision && change.key === planned[index].record.record_key), 'document-command-plan-scope');
  }
  const dateOutOfOrder = !!f.last_change_date && business_date < f.last_change_date;
  const refusal = stale ? 'document-stale-target' : dateOutOfOrder ? 'document-date-order' : decision.code;
  requireBusiness(!refusal || allowRefusal && Object.hasOwn(refusalMessages, refusal), refusal ?? 'document-command-refused');
  const plan = refusal ? { kind: 'request-refused', code: refusal, changes: [] } : decision;
  const scope_sha = digest(loaded.scope);
  const semantic = {
    protocol, scope_sha, input,
    authority: {
      initiator_code: command.creator_code, executor_code: entry.policy.executor_code,
      command: { app_id: command.app_id, record_id: command.record_id, submitted_revision: '1' },
      command_payload_sha: digest(command.payload), policy_sha: digest(entry.policy),
      ownership: { family_id, family_revision, family_key: f.record_key, version_id, version_revision, version_key: v.record_key },
    },
  };
  return { plan, identity: { scope_sha, semantic, semantic_sha: digest(semantic),
    operation_key: operationKey(loaded.scope, command.app_id, command.record_id) } };
}

export async function authorizeCommand(client, loaded, entry, command, before, options) {
  checkAuthority(loaded, entry, command);
  pristine(command);
  const codes = [entry.policy.executor_code, command.creator_code].sort();
  const reply = await client('users', { codes });
  requireBusiness(Array.isArray(reply?.users) && same(reply.users.map(user => user.code).sort(), codes) &&
    reply.users.every(user => user.valid === true), 'document-command-inactive-actor');
  return derive(loaded, entry, command, before, options);
}

function assertReceipt(loaded, before, plan, identity, receipt) {
  requireBusiness(sha(receipt?.implementation_sha) && typeof receipt.occurred_at === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(receipt.occurred_at), 'document-receipt-integrity');
  requireBusiness(same(receipt, expectedReceipt(loaded, identity, before, plan, receipt.occurred_at,
    loaded.authentication.username, receipt.implementation_sha)), 'document-receipt-integrity');
}

export function commandResult(loaded, identity, refusal) {
  if (refusal !== undefined) {
    requireBusiness(Object.hasOwn(refusalMessages, refusal), 'document-refusal-code');
    return { result_status: refusalMessages[refusal], result_operation_key: identity.operation_key,
      result_version_key: '', result_link: '' };
  }
  const { version_id, version_key } = identity.semantic.authority.ownership;
  return { result_status: identity.semantic.input.action_id === 'document.release' ? '已发布' : '已作废',
    result_operation_key: identity.operation_key, result_version_key: version_key,
    result_link: `${loaded.scope.origin}/k/74/show#record=${version_id}` };
}

export function validateReceipt(loaded, entry, receipt, command, before) {
  checkAuthority(loaded, entry, command);
  requireBusiness(before && receipt?.revision === '1' && receipt.record?.entry_kind === 'operation', 'document-receipt-invalid');
  const { identity, plan } = derive(loaded, entry, command, before);
  assertReceipt(loaded, before, plan, identity, receipt.record);
  requireBusiness(command.revision === '2' && same(command.result, commandResult(loaded, identity)), 'document-receipt-result');
  return { identity, semantic: identity.semantic, effects: plan.changes };
}

export function nativeCommitRequest(loaded, entry, before, plan, receipt, identity, command) {
  checkAuthority(loaded, entry, command);
  pristine(command);
  const derived = derive(loaded, entry, command, before, { allowRefusal: true });
  requireBusiness(same(plan, derived.plan) && same(identity, derived.identity), 'document-command-commit-drift');
  const refusing = plan.kind === 'request-refused';
  if (refusing) requireBusiness(receipt === null, 'document-refusal-receipt');
  else assertReceipt(loaded, before, plan, identity, receipt);
  const request = refusing ? { requests: [] } : commitRequest(loaded.scope, loaded.model, before, plan, receipt);
  const record = Object.fromEntries(Object.entries(commandResult(loaded, identity, plan.code)).map(([key, value]) => [key, { value }]));
  request.requests.push({ method: 'PUT', api: '/k/v1/records.json', payload: {
    app: command.app_id, records: [{ id: command.record_id, revision: '1', record }],
  } });
  requireBusiness(request.requests.length <= 20 && Buffer.byteLength(canonical(request)) <= 1048576, 'atomic-request-limit');
  return request;
}

export function nativeResponseMapping(reply, request, loaded, before, command) {
  requireBusiness(closed(reply, ['results']) && Array.isArray(reply.results) && reply.results.length === request.requests.length &&
    same(reply.results.at(-1), { records: [{ id: command.record_id, revision: '2' }] }), 'document-command-bulk-response');
  return request.requests.length === 1 ? null : responseMapping(
    { results: reply.results.slice(0, -1) }, { requests: request.requests.slice(0, -1) }, loaded.scope, before,
  );
}

export function verifyCommandResult(loaded, identity, before, after, refusal) {
  requireBusiness(before.revision === '1' && after.revision === '2' && before.app_id === after.app_id &&
    before.record_id === after.record_id && before.creator_code === after.creator_code &&
    same(before.payload, after.payload) && same(after.result, commandResult(loaded, identity, refusal)), 'document-command-result-readback');
  return true;
}
