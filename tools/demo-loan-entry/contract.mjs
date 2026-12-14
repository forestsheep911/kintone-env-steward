import { businessDate, canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { validateInput } from '../source-business/model.mjs';
import { commitRequest, decisionFor, expectedReceipt, responseMapping } from '../source-business/transaction.mjs';
import { equipment, loans, pilotPolicy, requestFields, resultFields, target } from './configuration.mjs';

import { parseStrictJson } from '../strict-json.mjs';

export const protocol = 'demo-loan-native-command/0.1';
export { requestFields, resultFields };
const actions = Object.freeze({ 'loan.issue': 'issuing_code', 'loan.return': 'returning_code' });
const id = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const sha = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const same = (left, right) => canonical(left) === canonical(right);
const closed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const readType = {
  action: 'DROP_DOWN', effective_date: 'DATE',
  $id: '__ID__', $revision: '__REVISION__',
};

export const refusalMessages = Object.freeze({
  'demo-loan-stale-target': '未处理：借单或设备已有更新，请重新读取整单。',
  'demo-loan-date': '未处理：借还日期超出有效范围，请重新核对。',
  'loan-not-draft': '未处理：该借单已办理，请查看当前状态。',
  'loan-not-issued': '未处理：该借单没有待归还的设备。',
  'equipment-unavailable': '未处理：整单中已有设备被占用，请查看活动借单。',
  'loan-date-order': '未处理：日期早于该设备最近借还日期。',
});

function nativeValue(raw, field) {
  const native = raw[field], type = readType[field] ?? 'SINGLE_LINE_TEXT';
  requireBusiness(closed(native, ['type', 'value']) && native.type === type, 'demo-loan-command-field-type');
  const value = native.value === null && ['DATE', 'DROP_DOWN'].includes(type) ? '' : native.value;
  requireBusiness(typeof value === 'string' && value.length <= 4096, 'demo-loan-command-field-value');
  return value;
}

export function operationKey(scope, appId, recordId) {
  requireBusiness(id(appId) && id(recordId), 'demo-loan-command-identity');
  return digest({ protocol, scope_sha: digest(scope), command_app_id: appId, command_record_id: recordId });
}

export async function readCommand(client, entry, recordId) {
  const app = entry.binding.inbox_app_id;
  requireBusiness(id(app) && id(recordId) && entry.binding.creator_field === 'Created_by', 'demo-loan-command-identity');
  const fields = [...requestFields, ...resultFields, '$id', '$revision', 'Created_by'];
  const reply = await client('records', { app, query: `$id = "${recordId}" limit 2`, fields, totalCount: true });
  requireBusiness(closed(reply, ['records', 'totalCount']) && reply.totalCount === '1' &&
    Array.isArray(reply.records) && reply.records.length === 1, 'demo-loan-command-not-found');
  const [raw] = reply.records;
  requireBusiness(closed(raw, fields) && nativeValue(raw, '$id') === recordId, 'demo-loan-command-membership');
  const revision = nativeValue(raw, '$revision'), author = raw.Created_by;
  requireBusiness(id(revision) && closed(author, ['type', 'value']) && author.type === 'CREATOR' &&
    typeof author.value?.code === 'string' && author.value.code.length > 0 &&
    Object.keys(author.value).every(key => ['code', 'name'].includes(key)), 'demo-loan-command-creator');
  const readFields = keys => Object.fromEntries(keys.map(key => [key, nativeValue(raw, key)]));
  return { app_id: app, record_id: recordId, revision, creator_code: author.value.code,
    payload: readFields(requestFields), result: readFields(resultFields) };
}

function checkAuthority(loaded, entry, command) {
  requireBusiness(same(loaded.scope, target) && loaded.model.id === target.system_id &&
    loaded.domain.definition.id === target.system_id && same(entry.policy, pilotPolicy) &&
    loaded.authentication.username === pilotPolicy.executor_code, 'demo-loan-pilot-scope');
  requireBusiness(command.app_id === entry.binding.inbox_app_id && id(command.app_id) && id(command.record_id) &&
    !target.apps.some(({ app_id }) => app_id === command.app_id) &&
    closed(command.payload, requestFields) && closed(command.result, resultFields), 'demo-loan-command-binding');
  const { action, loan_id, loan_revision, effective_date, equipment_basis } = command.payload;
  requireBusiness(Object.hasOwn(actions, action) && command.creator_code === entry.policy[actions[action]], 'demo-loan-requester-role');
  requireBusiness(id(loan_id) && id(loan_revision) && typeof equipment_basis === 'string' && equipment_basis.length <= 255, 'demo-loan-target-reference');
  businessDate(effective_date);
}

function pristine(command) {
  requireBusiness(command.revision === '1' && resultFields.every(field => command.result[field] === ''), 'demo-loan-command-not-pristine');
}

function derive(loaded, entry, command, before, { allowRefusal = false } = {}) {
  const { action, loan_id, loan_revision, equipment_basis, effective_date } = command.payload;
  requireBusiness(before.guard?.record?.scope_json === canonical(loaded.scope) &&
    id(before.guard.record.generation), 'demo-loan-guard-missing');
  const matching = before.roles.loan.filter(row => row.id === loan_id);
  requireBusiness(matching.length === 1 && id(matching[0].revision), 'demo-loan-target-outside-pilot');
  const [loan] = matching;
  const record = loan.record, known = loans[record.record_key];
  requireBusiness(Object.hasOwn(loans, record.record_key) &&
    same([...record.items.map(item => item.serial_number)].sort(), [...known].sort()), 'demo-loan-target-outside-pilot');
  const devices = [...known].sort().map(serial => {
    const matches = before.roles.equipment.filter(row => row.record.serial_number === serial);
    requireBusiness(matches.length === 1 && id(matches[0].id) && id(matches[0].revision) &&
      Object.hasOwn(equipment, matches[0].record.record_key) && equipment[matches[0].record.record_key] === serial,
    'demo-loan-equipment-reference');
    return matches[0];
  });
  const { value: basis, errors } = parseStrictJson(equipment_basis);
  requireBusiness(errors.length === 0 && Array.isArray(basis) && basis.length === devices.length &&
    BigInt(loan_revision) <= BigInt(loan.revision) &&
    basis.every((pair, index) => Array.isArray(pair) && pair.length === 2 && pair[0] === devices[index].id &&
      id(pair[1]) && BigInt(pair[1]) <= BigInt(devices[index].revision)), 'demo-loan-equipment-basis');
  const stale = loan.revision !== loan_revision || basis.some((pair, index) => pair[1] !== devices[index].revision);
  const issuing = action === 'loan.issue';
  requireBusiness(issuing || record.state !== 'draft' && record.issued_date &&
    record.items.every(item => item.equipment_key === devices.find(device => device.record.serial_number === item.serial_number).record.record_key),
  'demo-loan-return-reference');
  const payload = { loan_input_version: record.input_version, loan_input_digest: record.input_digest };
  let refusal = stale ? 'demo-loan-stale-target' : '';
  const currentDay = new Date(Date.parse(before.captured_at) + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (!refusal && effective_date > currentDay) refusal = 'demo-loan-date';
  if (!refusal && !issuing && record.state !== 'issued') refusal = 'loan-not-issued';
  const input = validateInput({
    schema_version: '0.1', kind: 'source-business-command', system_id: target.system_id, contract_version: '0.1',
    action_id: action, source_key: record.record_key, occurrence_key: `demo-loan:${command.app_id}:${command.record_id}`,
    business_date: effective_date,
    payload: issuing ? {
      ...payload, lending_type: record.lending_type, issue_location: record.issue_location, issued_date: effective_date,
      devices: record.items.map(({ line_key, serial_number }) => ({ line_key, serial_number })),
    } : {
      ...payload, issued_date: record.issued_date, returned_date: effective_date, devices: record.items,
    },
  }, loaded.model);
  let plan;
  if (!refusal) {
    const decision = decisionFor(loaded.domain, input, before);
    if (decision.kind === 'planned') {
      requireBusiness(decision.changes.length === devices.length + 1 &&
        decision.changes.every(change => change.kind === 'update' &&
          (change.role === 'loan' ? change.id === loan.id && change.revision === loan.revision && change.key === record.record_key :
            change.role === 'equipment' && devices.some(device => change.id === device.id && change.revision === device.revision &&
              change.key === device.record.record_key))), 'demo-loan-command-plan-scope');
      plan = decision;
    } else refusal = decision.code;
  }
  if (refusal) {
    requireBusiness(allowRefusal && Object.hasOwn(refusalMessages, refusal), refusal);
    plan = { kind: 'request-refused', code: refusal, changes: [] };
  }
  const scope_sha = digest(loaded.scope);
  const semantic = {
    protocol, scope_sha, input,
    authority: {
      initiator_code: command.creator_code, executor_code: entry.policy.executor_code,
      command: { app_id: command.app_id, record_id: command.record_id, submitted_revision: '1' },
      command_payload_sha: digest(command.payload), policy_sha: digest(entry.policy),
      ownership: { loan_id, loan_revision, loan_key: record.record_key, equipment_basis },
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
    reply.users.every(user => user.valid === true), 'demo-loan-command-inactive-actor');
  return derive(loaded, entry, command, before, options);
}

function assertReceipt(loaded, before, plan, identity, receipt) {
  requireBusiness(sha(receipt?.implementation_sha) && typeof receipt.occurred_at === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(receipt.occurred_at), 'demo-loan-receipt-integrity');
  requireBusiness(same(receipt, expectedReceipt(loaded, identity, before, plan, receipt.occurred_at,
    loaded.authentication.username, receipt.implementation_sha)), 'demo-loan-receipt-integrity');
}

export function commandResult(loaded, identity, refusal) {
  if (refusal !== undefined) {
    requireBusiness(Object.hasOwn(refusalMessages, refusal), 'demo-loan-refusal-code');
    return { result_status: refusalMessages[refusal], result_operation_key: identity.operation_key,
      result_loan_key: '', result_link: '' };
  }
  const { loan_id, loan_key } = identity.semantic.authority.ownership;
  return { result_status: identity.semantic.input.action_id === 'loan.issue' ? '已借出' : '已归还',
    result_operation_key: identity.operation_key, result_loan_key: loan_key,
    result_link: `${loaded.scope.origin}/k/81/show#record=${loan_id}` };
}

export function validateReceipt(loaded, entry, receipt, command, before) {
  checkAuthority(loaded, entry, command);
  requireBusiness(before && receipt?.revision === '1' && receipt.record?.entry_kind === 'operation', 'demo-loan-receipt-invalid');
  const { identity, plan } = derive(loaded, entry, command, before);
  assertReceipt(loaded, before, plan, identity, receipt.record);
  requireBusiness(command.revision === '2' && same(command.result, commandResult(loaded, identity)), 'demo-loan-receipt-result');
  return { identity, semantic: identity.semantic, effects: plan.changes };
}

export function nativeCommitRequest(loaded, entry, before, plan, receipt, identity, command) {
  checkAuthority(loaded, entry, command);
  pristine(command);
  const derived = derive(loaded, entry, command, before, { allowRefusal: true });
  requireBusiness(same(plan, derived.plan) && same(identity, derived.identity), 'demo-loan-command-commit-drift');
  const refusing = plan.kind === 'request-refused';
  if (refusing) requireBusiness(receipt === null, 'demo-loan-refusal-receipt');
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
    same(reply.results.at(-1), { records: [{ id: command.record_id, revision: '2' }] }), 'demo-loan-command-bulk-response');
  return request.requests.length === 1 ? null : responseMapping(
    { results: reply.results.slice(0, -1) }, { requests: request.requests.slice(0, -1) }, loaded.scope, before,
  );
}

export function verifyCommandResult(loaded, identity, before, after, refusal) {
  requireBusiness(before.revision === '1' && after.revision === '2' && before.app_id === after.app_id &&
    before.record_id === after.record_id && before.creator_code === after.creator_code &&
    same(before.payload, after.payload) && same(after.result, commandResult(loaded, identity, refusal)), 'demo-loan-command-result-readback');
  return true;
}
