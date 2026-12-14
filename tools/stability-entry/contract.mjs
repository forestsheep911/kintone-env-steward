import { canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { validateInput } from '../source-business/model.mjs';
import { observationKey } from '../source-business/domains/stability-followup.mjs';
import { commitRequest, decisionFor, expectedReceipt, responseMapping } from '../source-business/transaction.mjs';
import { pilotPolicy, requestFields, resultFields, target } from './configuration.mjs';
import { parseObservationInput, periods, tracks } from './readings.mjs';

export const protocol = 'stability-native-command/0.1';
export { requestFields, resultFields };
const actions = Object.freeze({ 'observation.record': 'recorder_code', 'observation.revise': 'reviser_code' });
const id = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const sha = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const same = (left, right) => canonical(left) === canonical(right);
const closed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const readType = {
  action: 'DROP_DOWN', measured_date: 'DATE', readings_json: 'MULTI_LINE_TEXT',
  $id: '__ID__', $revision: '__REVISION__',
};

export const refusalMessages = Object.freeze({
  'stability-stale-target': '未处理：批次或观测版本已更新，请重新读取后提交。',
  'observation-not-empty': '未处理：这个期次已有读数，请查看已登记的观测。',
  'revision-limit-or-reason': '未处理：这个期次已达到修订次数上限。',
});

function nativeValue(raw, field) {
  const native = raw[field], type = readType[field] ?? 'SINGLE_LINE_TEXT';
  requireBusiness(closed(native, ['type', 'value']) && native.type === type, 'stability-command-field-type');
  const value = native.value === null && ['DATE', 'DROP_DOWN'].includes(type) ? '' : native.value;
  requireBusiness(typeof value === 'string' && value.length <= 4096, 'stability-command-field-value');
  return value;
}

export function operationKey(scope, appId, recordId) {
  requireBusiness(id(appId) && id(recordId), 'stability-command-identity');
  return digest({ protocol, scope_sha: digest(scope), command_app_id: appId, command_record_id: recordId });
}

export async function readCommand(client, entry, recordId) {
  const app = entry.binding.inbox_app_id;
  requireBusiness(id(app) && id(recordId) && entry.binding.creator_field === 'Created_by', 'stability-command-identity');
  const fields = [...requestFields, ...resultFields, '$id', '$revision', 'Created_by'];
  const reply = await client('records', { app, query: `$id = "${recordId}" limit 2`, fields, totalCount: true });
  requireBusiness(closed(reply, ['records', 'totalCount']) && reply.totalCount === '1' &&
    Array.isArray(reply.records) && reply.records.length === 1, 'stability-command-not-found');
  const [raw] = reply.records;
  requireBusiness(closed(raw, fields) && nativeValue(raw, '$id') === recordId, 'stability-command-membership');
  const revision = nativeValue(raw, '$revision'), author = raw.Created_by;
  requireBusiness(id(revision) && closed(author, ['type', 'value']) && author.type === 'CREATOR' &&
    typeof author.value?.code === 'string' && author.value.code.length > 0 &&
    Object.keys(author.value).every(key => ['code', 'name'].includes(key)), 'stability-command-creator');
  const readFields = keys => Object.fromEntries(keys.map(key => [key, nativeValue(raw, key)]));
  return { app_id: app, record_id: recordId, revision, creator_code: author.value.code,
    payload: readFields(requestFields), result: readFields(resultFields) };
}

function checkAuthority(loaded, entry, command) {
  requireBusiness(same(loaded.scope, target) && loaded.model.id === target.system_id &&
    loaded.domain.definition.id === target.system_id && same(entry.policy, pilotPolicy) &&
    loaded.authentication.username === pilotPolicy.executor_code, 'stability-pilot-scope');
  requireBusiness(command.app_id === entry.binding.inbox_app_id && id(command.app_id) && id(command.record_id) &&
    !target.apps.some(({ app_id }) => app_id === command.app_id) &&
    closed(command.payload, requestFields) && closed(command.result, resultFields), 'stability-command-binding');
  const { action, batch_id, batch_revision, observation_id, observation_revision } = command.payload;
  requireBusiness(Object.hasOwn(actions, action) && command.creator_code === entry.policy[actions[action]], 'stability-requester-role');
  requireBusiness([batch_id, batch_revision, observation_id, observation_revision].every(id), 'stability-target-reference');
}

function pristine(command) {
  requireBusiness(command.revision === '1' && resultFields.every(field => command.result[field] === ''), 'stability-command-not-pristine');
}

function derive(loaded, entry, command, before, { allowRefusal = false } = {}) {
  const { action, batch_id, batch_revision, observation_id, observation_revision } = command.payload;
  requireBusiness(before.guard?.record?.scope_json === canonical(loaded.scope) &&
    id(before.guard.record.generation), 'stability-guard-missing');
  const groups = before.roles.batch.filter(row => row.id === batch_id);
  const candidates = before.roles.observation.filter(row => row.id === observation_id);
  requireBusiness(groups.length === 1 && candidates.length === 1, 'stability-target-outside-pilot');
  const [batch] = groups, [observation] = candidates;
  const { record: batchRecord } = batch, { record } = observation;
  const key = entry.policy.batch_record_key, period = Number(record.period_months);
  requireBusiness(batchRecord.record_key === key && batchRecord.state === 'initialized' &&
    record.batch_record_key === key && tracks.includes(record.track) && periods.includes(period) &&
    observationKey(key, record.track, period) === record.record_key && id(batch.revision) &&
    id(observation.revision), 'stability-target-outside-pilot');
  const stale = batch.revision !== batch_revision || observation.revision !== observation_revision;
  requireBusiness(!stale || allowRefusal && BigInt(batch_revision) <= BigInt(batch.revision) &&
    BigInt(observation_revision) <= BigInt(observation.revision), 'stability-stale-target');
  const readings = parseObservationInput(command.payload);
  const revise = action === 'observation.revise';
  const revision = Number(record.reading_revision);
  requireBusiness(!revise || revision > 0, 'stability-observation-empty');
  const input = validateInput({
    schema_version: '0.1', kind: 'source-business-command', system_id: target.system_id, contract_version: '0.1',
    action_id: action, source_key: record.record_key,
    occurrence_key: `stability:${command.app_id}:${command.record_id}`, business_date: readings.measured_date,
    payload: {
      ...readings, batch_record_key: key, observation_key: record.record_key,
      plan_version: Number(batchRecord.plan_version), track: record.track, period_months: period,
      ...(revise ? { expected_reading_revision: revision, expected_current_digest: record.current_digest } : {}),
    },
  }, loaded.model);
  const decision = decisionFor(loaded.domain, input, before);
  requireBusiness(decision.kind === 'planned' ||
    allowRefusal && Object.hasOwn(refusalMessages, decision.code), decision.code ?? 'stability-command-refused');
  if (decision.kind === 'planned') {
    const [change] = decision.changes;
    requireBusiness(decision.changes.length === 1 && change.kind === 'update' && change.role === 'observation' &&
      change.key === record.record_key && change.id === observation.id &&
      change.revision === observation.revision, 'stability-command-plan-scope');
  }
  const refusal = stale ? 'stability-stale-target' : decision.code;
  const plan = refusal ? { kind: 'request-refused', code: refusal, changes: [] } : decision;
  const scope_sha = digest(loaded.scope);
  const semantic = {
    protocol, scope_sha, input,
    authority: {
      initiator_code: command.creator_code, executor_code: entry.policy.executor_code,
      command: { app_id: command.app_id, record_id: command.record_id, submitted_revision: '1' },
      command_payload_sha: digest(command.payload), policy_sha: digest(entry.policy),
      ownership: {
        batch_id, batch_revision, batch_key: key, observation_id, observation_revision, observation_key: record.record_key,
      },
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
    reply.users.every(user => user.valid === true), 'stability-command-inactive-actor');
  return derive(loaded, entry, command, before, options);
}

function assertReceipt(loaded, before, plan, identity, receipt) {
  requireBusiness(sha(receipt?.implementation_sha) && typeof receipt.occurred_at === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(receipt.occurred_at), 'stability-receipt-integrity');
  requireBusiness(same(receipt, expectedReceipt(loaded, identity, before, plan, receipt.occurred_at,
    loaded.authentication.username, receipt.implementation_sha)), 'stability-receipt-integrity');
}

export function commandResult(loaded, identity, refusal) {
  if (refusal !== undefined) {
    requireBusiness(Object.hasOwn(refusalMessages, refusal), 'stability-refusal-code');
    return { result_status: refusalMessages[refusal], result_operation_key: identity.operation_key,
      result_observation_key: '', result_link: '' };
  }
  const { observation_id, observation_key } = identity.semantic.authority.ownership;
  return { result_status: '已完成', result_operation_key: identity.operation_key, result_observation_key: observation_key,
    result_link: `${loaded.scope.origin}/k/71/show#record=${observation_id}` };
}

export function validateReceipt(loaded, entry, receipt, command, before) {
  checkAuthority(loaded, entry, command);
  requireBusiness(before && receipt?.revision === '1' && receipt.record?.entry_kind === 'operation', 'stability-receipt-invalid');
  const { identity, plan } = derive(loaded, entry, command, before);
  assertReceipt(loaded, before, plan, identity, receipt.record);
  requireBusiness(command.revision === '2' && same(command.result, commandResult(loaded, identity)), 'stability-receipt-result');
  return { identity, semantic: identity.semantic, effects: plan.changes };
}

export function nativeCommitRequest(loaded, entry, before, plan, receipt, identity, command) {
  checkAuthority(loaded, entry, command);
  pristine(command);
  const derived = derive(loaded, entry, command, before, { allowRefusal: true });
  requireBusiness(same(plan, derived.plan) && same(identity, derived.identity), 'stability-command-commit-drift');
  const refusing = plan.kind === 'request-refused';
  if (refusing) requireBusiness(receipt === null, 'stability-refusal-receipt');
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
    same(reply.results.at(-1), { records: [{ id: command.record_id, revision: '2' }] }), 'stability-command-bulk-response');
  return request.requests.length === 1 ? null : responseMapping(
    { results: reply.results.slice(0, -1) }, { requests: request.requests.slice(0, -1) }, loaded.scope, before,
  );
}

export function verifyCommandResult(loaded, identity, before, after, refusal) {
  requireBusiness(before.revision === '1' && after.revision === '2' && before.app_id === after.app_id &&
    before.record_id === after.record_id && before.creator_code === after.creator_code &&
    same(before.payload, after.payload) && same(after.result, commandResult(loaded, identity, refusal)), 'stability-command-result-readback');
  return true;
}
