import { businessDate, canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { validateInput } from '../source-business/model.mjs';
import { commitRequest, decisionFor, expectedReceipt, responseMapping } from '../source-business/transaction.mjs';
import { caseKeys, rounds, pilotPolicy, requestFields, resultFields, target } from './configuration.mjs';

import { parseStrictJson } from '../strict-json.mjs';

export const protocol = 'repair-warranty-native-command/0.1';
export { requestFields, resultFields };
const actions = Object.freeze({ 'repair.register': 'receiver_code', 'parts.prepare': 'preparer_code', 'parts.confirm': 'receiver_code' });
const id = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const sha = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const same = (left, right) => canonical(left) === canonical(right);
const closed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const readType = {
  action: 'DROP_DOWN', business_date: 'DATE', checked_lines_json: 'MULTI_LINE_TEXT',
  $id: '__ID__', $revision: '__REVISION__',
};

export const refusalMessages = Object.freeze({
  'repair-warranty-stale-target': '未处理：案件或配件轮次已有更新，请重新核对。',
  'repair-warranty-date': '未处理：日期必须在案件受理或上一操作之后，且不能晚于今天。',
  'already-registered': '未处理：此案件已登记，请查看保修依据。',
  'case-not-registered': '未处理：请先完成保修登记。',
  'already-prepared': '未处理：配件已准备，请查看该轮快照。',
  'round-not-prepared': '未处理：此轮尚未准备或已经确认。',
  'prepared-snapshot-mismatch': '未处理：实际代码或数量与准备快照不一致。',
  'invalid-parts-line': '未处理：实际配件数量必须大于零。',
});

function nativeValue(raw, field) {
  const native = raw[field], type = readType[field] ?? 'SINGLE_LINE_TEXT';
  requireBusiness(closed(native, ['type', 'value']) && native.type === type, 'repair-warranty-command-field-type');
  const value = native.value === null && ['DATE', 'DROP_DOWN'].includes(type) ? '' : native.value;
  requireBusiness(typeof value === 'string' && value.length <= 4096, 'repair-warranty-command-field-value');
  return value;
}

export function operationKey(scope, appId, recordId) {
  requireBusiness(id(appId) && id(recordId), 'repair-warranty-command-identity');
  return digest({ protocol, scope_sha: digest(scope), command_app_id: appId, command_record_id: recordId });
}

export async function readCommand(client, entry, recordId) {
  const app = entry.binding.inbox_app_id;
  requireBusiness(id(app) && id(recordId) && entry.binding.creator_field === 'Created_by', 'repair-warranty-command-identity');
  const fields = [...requestFields, ...resultFields, '$id', '$revision', 'Created_by'];
  const reply = await client('records', { app, query: `$id = "${recordId}" limit 2`, fields, totalCount: true });
  requireBusiness(closed(reply, ['records', 'totalCount']) && reply.totalCount === '1' &&
    Array.isArray(reply.records) && reply.records.length === 1, 'repair-warranty-command-not-found');
  const [raw] = reply.records;
  requireBusiness(closed(raw, fields) && nativeValue(raw, '$id') === recordId, 'repair-warranty-command-membership');
  const revision = nativeValue(raw, '$revision'), author = raw.Created_by;
  requireBusiness(id(revision) && closed(author, ['type', 'value']) && author.type === 'CREATOR' &&
    typeof author.value?.code === 'string' && author.value.code.length > 0 &&
    Object.keys(author.value).every(key => ['code', 'name'].includes(key)), 'repair-warranty-command-creator');
  const readFields = keys => Object.fromEntries(keys.map(key => [key, nativeValue(raw, key)]));
  return { app_id: app, record_id: recordId, revision, creator_code: author.value.code,
    payload: readFields(requestFields), result: readFields(resultFields) };
}

function checkAuthority(loaded, entry, command) {
  requireBusiness(same(loaded.scope, target) && loaded.model.id === target.system_id &&
    loaded.domain.definition.id === target.system_id && same(entry.policy, pilotPolicy) &&
    loaded.authentication.username === pilotPolicy.executor_code, 'repair-warranty-pilot-scope');
  requireBusiness(command.app_id === entry.binding.inbox_app_id && id(command.app_id) && id(command.record_id) &&
    !target.apps.some(({ app_id }) => app_id === command.app_id) &&
    closed(command.payload, requestFields) && closed(command.result, resultFields), 'repair-warranty-command-binding');
  const { action, repair_case_id, repair_case_revision, round_id, round_revision, business_date, checked_lines_json } = command.payload;
  requireBusiness(Object.hasOwn(actions, action) && command.creator_code === entry.policy[actions[action]], 'repair-warranty-requester-role');
  requireBusiness(id(repair_case_id) && id(repair_case_revision) &&
    (action === 'repair.register' ? round_id === '' && round_revision === '' : id(round_id) && id(round_revision)),
  'repair-warranty-target-reference');
  requireBusiness(typeof checked_lines_json === 'string' && checked_lines_json.length <= 4096 &&
    (action === 'parts.confirm' ? checked_lines_json.length > 0 : checked_lines_json === ''), 'repair-warranty-checked-shape');
  businessDate(business_date);
}

function pristine(command) {
  requireBusiness(command.revision === '1' && resultFields.every(field => command.result[field] === ''), 'repair-warranty-command-not-pristine');
}

function checkedLines(json, round) {
  const { value, errors } = parseStrictJson(json);
  const prior = round.part_lines;
  requireBusiness(errors.length === 0 && Array.isArray(value) && value.length === prior.length &&
    value.every(row => closed(row, ['line_key','part_code','quantity']) && typeof row.line_key === 'string' &&
      typeof row.part_code === 'string' && row.part_code.trim() && [...row.part_code].length <= 128 &&
      typeof row.quantity === 'string' && /^(0|[1-9][0-9]{0,8})(\.[0-9]{1,3})?$/.test(row.quantity)) &&
    new Set(value.map(row => row.line_key)).size === prior.length, 'repair-warranty-checked-lines');
  return prior.map(line => {
    const item = value.find(row => row.line_key === line.line_key);
    requireBusiness(item, 'repair-warranty-checked-line-key');
    return { ...item, part_model: line.part_model, part_name: line.part_name };
  });
}

function derive(loaded, entry, command, before, { allowRefusal = false } = {}) {
  const { action, repair_case_id, repair_case_revision, round_id, round_revision, business_date, checked_lines_json } = command.payload;
  requireBusiness(before.guard?.record?.scope_json === canonical(loaded.scope) &&
    id(before.guard.record.generation), 'repair-warranty-guard-missing');
  const cases = before.roles.repair_case.filter(row => row.id === repair_case_id);
  requireBusiness(cases.length === 1 && caseKeys.includes(cases[0].record.record_key) && id(cases[0].revision) &&
    BigInt(repair_case_revision) <= BigInt(cases[0].revision), 'repair-warranty-case-reference');
  const [repair] = cases, c = repair.record;
  const registering = action === 'repair.register';
  let entity;
  if (!registering) {
    const matches = before.roles.parts_round.filter(row => row.id === round_id);
    requireBusiness(matches.length === 1 && id(matches[0].revision) && BigInt(round_revision) <= BigInt(matches[0].revision), 'repair-warranty-round-reference');
    [entity] = matches;
    const declared = rounds[entity.record.record_key];
    requireBusiness(Object.hasOwn(rounds, entity.record.record_key) &&
      declared.case_key === c.record_key && entity.record.case_key === c.record_key &&
      declared.number === entity.record.round_number, 'repair-warranty-round-association');
  }
  const r = entity?.record;
  const stale = repair.revision !== repair_case_revision || entity && entity.revision !== round_revision;
  const currentDay = new Date(Date.parse(before.captured_at) + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const earliest = [c.accepted_date, c.registered_date, action === 'parts.confirm' ? r.prepared_date : ''].sort().at(-1);
  const dateInvalid = business_date > currentDay || business_date < earliest;
  const input = validateInput({
    schema_version:'0.1',kind:'source-business-command',system_id:target.system_id,contract_version:'0.1',
    action_id:action,source_key:r?.record_key ?? c.record_key,
    occurrence_key:`repair-warranty:${command.app_id}:${command.record_id}`,business_date,
    payload:registering ? {
      case_key:c.record_key,purchase_date:c.purchase_date,warranty_years:Number(c.warranty_years),accepted_date:c.accepted_date,
    } : {
      case_key:c.record_key,round_key:r.record_key,round_number:Number(r.round_number),demand_version:Number(r.demand_version),
      demand_digest:r.demand_digest,...(action === 'parts.confirm' ? { prepared_lines: checkedLines(checked_lines_json,r) } : {}),
    },
  }, loaded.model);
  let refusal = stale ? 'repair-warranty-stale-target' : dateInvalid ? 'repair-warranty-date' : '';
  let plan;
  if (!refusal) {
    const decision = decisionFor(loaded.domain,input,before);
    if (decision.kind === 'planned') {
      const expected = entity ?? repair, change = decision.changes[0], role = registering ? 'repair_case' : 'parts_round';
      requireBusiness(decision.changes.length === 1 && change.kind === 'update' && change.role === role &&
        change.id === expected.id && change.revision === expected.revision && change.key === expected.record.record_key,
      'repair-warranty-command-plan-scope');
      plan = decision;
    } else refusal=decision.code;
  }
  if (refusal) {
    requireBusiness(allowRefusal && Object.hasOwn(refusalMessages, refusal),refusal);
    plan={kind:'request-refused',code:refusal,changes:[]};
  }
  const scope_sha=digest(loaded.scope);
  const semantic={
    protocol,scope_sha,input,
    authority:{
      initiator_code:command.creator_code,executor_code:entry.policy.executor_code,
      command:{app_id:command.app_id,record_id:command.record_id,submitted_revision:'1'},
      command_payload_sha:digest(command.payload),policy_sha:digest(entry.policy),
      ownership:{repair_case_id,repair_case_revision,case_key:c.record_key,round_id,round_revision,round_key:r?.record_key??''},
    },
  };
  return {plan,identity:{scope_sha,semantic,semantic_sha:digest(semantic),
    operation_key:operationKey(loaded.scope,command.app_id,command.record_id)}};
}

export async function authorizeCommand(client, loaded, entry, command, before, options) {
  checkAuthority(loaded, entry, command);
  pristine(command);
  const codes = [entry.policy.executor_code, command.creator_code].sort();
  const reply = await client('users', { codes });
  requireBusiness(Array.isArray(reply?.users) && same(reply.users.map(user => user.code).sort(), codes) &&
    reply.users.every(user => user.valid === true), 'repair-warranty-command-inactive-actor');
  return derive(loaded, entry, command, before, options);
}

function assertReceipt(loaded, before, plan, identity, receipt) {
  requireBusiness(sha(receipt?.implementation_sha) && typeof receipt.occurred_at === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(receipt.occurred_at), 'repair-warranty-receipt-integrity');
  requireBusiness(same(receipt, expectedReceipt(loaded, identity, before, plan, receipt.occurred_at,
    loaded.authentication.username, receipt.implementation_sha)), 'repair-warranty-receipt-integrity');
}

export function commandResult(loaded, identity, refusal) {
  if (refusal !== undefined) {
    requireBusiness(Object.hasOwn(refusalMessages, refusal), 'repair-warranty-refusal-code');
    return { result_status: refusalMessages[refusal], result_operation_key: identity.operation_key,
      result_case_key: '', result_link: '' };
  }
  const { repair_case_id,case_key,round_id }=identity.semantic.authority.ownership;
  const action=identity.semantic.input.action_id;
  return {result_status:{'repair.register':'已登记','parts.prepare':'已准备','parts.confirm':'已确认'}[action],
    result_operation_key:identity.operation_key,result_case_key:case_key,
    result_link:`${loaded.scope.origin}/k/${round_id?'84':'83'}/show#record=${round_id||repair_case_id}`};
}

export function validateReceipt(loaded, entry, receipt, command, before) {
  checkAuthority(loaded, entry, command);
  requireBusiness(before && receipt?.revision === '1' && receipt.record?.entry_kind === 'operation', 'repair-warranty-receipt-invalid');
  const { identity, plan } = derive(loaded, entry, command, before);
  assertReceipt(loaded, before, plan, identity, receipt.record);
  requireBusiness(command.revision === '2' && same(command.result, commandResult(loaded, identity)), 'repair-warranty-receipt-result');
  return { identity, semantic: identity.semantic, effects: plan.changes };
}

export function nativeCommitRequest(loaded, entry, before, plan, receipt, identity, command) {
  checkAuthority(loaded, entry, command);
  pristine(command);
  const derived = derive(loaded, entry, command, before, { allowRefusal: true });
  requireBusiness(same(plan, derived.plan) && same(identity, derived.identity), 'repair-warranty-command-commit-drift');
  const refusing = plan.kind === 'request-refused';
  if (refusing) requireBusiness(receipt === null, 'repair-warranty-refusal-receipt');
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
    same(reply.results.at(-1), { records: [{ id: command.record_id, revision: '2' }] }), 'repair-warranty-command-bulk-response');
  return request.requests.length === 1 ? null : responseMapping(
    { results: reply.results.slice(0, -1) }, { requests: request.requests.slice(0, -1) }, loaded.scope, before,
  );
}

export function verifyCommandResult(loaded, identity, before, after, refusal) {
  requireBusiness(before.revision === '1' && after.revision === '2' && before.app_id === after.app_id &&
    before.record_id === after.record_id && before.creator_code === after.creator_code &&
    same(before.payload, after.payload) && same(after.result, commandResult(loaded, identity, refusal)), 'repair-warranty-command-result-readback');
  return true;
}
