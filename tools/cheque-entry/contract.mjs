import { businessDate, canonical, digest, keySchema, requireBusiness } from '../source-business/pure.mjs';
import { validateInput } from '../source-business/model.mjs';
import { commitRequest, decisionFor, expectedReceipt, responseMapping } from '../source-business/transaction.mjs';

export const protocol = 'cheque-native-command/0.1';
export const requestFields = Object.freeze(['action', 'cheque_id', 'cheque_revision', 'contract_revision', 'business_date', 'void_reason']);
export const resultFields = Object.freeze(['result_status', 'result_operation_key', 'result_cheque_key', 'result_link']);
const rules = Object.freeze({
  'cheque.issue': { actor: 'issuer_code', date: 'issued_date' },
  'cheque.cash': { actor: 'settler_code', date: 'cashed_date' },
  'cheque.void': { actor: 'settler_code', date: 'void_date' },
});
const bindingApps = [
  { id: 'contract', app_id: '64' }, { id: 'cheque', app_id: '65' }, { id: 'operation_audit', app_id: '66' },
];
const same = (left, right) => canonical(left) === canonical(right);
const id = (value) => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const text = (value) => typeof value === 'string' && [...value].length <= 255 && !/[\r\n]/.test(value);
const code = (value) => text(value) && /\S/.test(value);
const sha = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const pilotKey = (value) => typeof value === 'string' && /^SYN(?:THETIC)?[-_:]/.test(value) && new RegExp(keySchema.pattern).test(value);

function members(value, keys, reason) {
  requireBusiness(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)), reason);
}

function nativeValue(field, type) {
  members(field, ['type', 'value'], 'cheque-command-field-invalid');
  const value = field.value === null && ['DATE', 'DROP_DOWN'].includes(type) ? '' : field.value;
  requireBusiness(field.type === type && text(value), 'cheque-command-field-invalid');
  return value;
}

export function operationKey(scope, appId, recordId) {
  requireBusiness(id(appId) && id(recordId), 'cheque-command-identity-invalid');
  return digest({ protocol, scope_sha: digest(scope), command_app_id: appId, command_record_id: recordId });
}

export async function readCommand(client, entry, recordId) {
  const appId = entry.binding.inbox_app_id, creatorField = entry.binding.creator_field;
  requireBusiness(id(appId) && id(recordId) && creatorField === 'Created_by', 'cheque-command-identity-invalid');
  const fields = [...requestFields, ...resultFields, creatorField, '$id', '$revision'];
  const response = await client('records', { app: appId, query: `$id = "${recordId}" limit 2`, fields, totalCount: true });
  members(response, ['records', 'totalCount'], 'cheque-command-response-shape');
  requireBusiness(response.totalCount === '1' && Array.isArray(response.records) && response.records.length === 1, 'cheque-command-not-found');
  const [raw] = response.records;
  members(raw, fields, 'cheque-command-field-membership');
  requireBusiness(nativeValue(raw.$id, '__ID__') === recordId, 'cheque-command-native-id');
  const revision = nativeValue(raw.$revision, '__REVISION__');
  requireBusiness(id(revision), 'cheque-command-native-revision');
  const creator = raw[creatorField];
  members(creator, ['type', 'value'], 'cheque-command-creator-shape');
  requireBusiness(creator.type === 'CREATOR' && creator.value && code(creator.value.code) &&
    Object.keys(creator.value).every((key) => ['code', 'name'].includes(key)), 'cheque-command-creator-invalid');
  const payload = Object.fromEntries(requestFields.map((field) => [
    field, nativeValue(raw[field], field === 'action' ? 'DROP_DOWN' : field === 'business_date' ? 'DATE' : 'SINGLE_LINE_TEXT'),
  ]));
  const result = Object.fromEntries(resultFields.map((field) => [field, nativeValue(raw[field], 'SINGLE_LINE_TEXT')]));
  return { app_id: appId, record_id: recordId, revision, creator_code: creator.value.code, payload, result };
}

function checkAuthority(loaded, entry, command) {
  const { policy } = entry, { scope } = loaded;
  requireBusiness(scope.system_id === 'payable_cheque' && scope.space_id === '18' && scope.thread_id === '18'
    && same(scope.apps, bindingApps) && loaded.domain.definition.id === 'payable_cheque' && loaded.model.id === 'payable_cheque', 'cheque-pilot-scope');
  members(policy, ['executor_code', 'issuer_code', 'settler_code', 'pilot_contract_key', 'pilot_cheque_keys'], 'cheque-policy-shape');
  const roles = [policy.executor_code, policy.issuer_code, policy.settler_code];
  requireBusiness(roles.every(code) && new Set(roles).size === 3 && loaded.authentication.username === policy.executor_code, 'cheque-executor-mismatch');
  const keys = policy.pilot_cheque_keys;
  requireBusiness(pilotKey(policy.pilot_contract_key) && Array.isArray(keys) && keys.length >= 1 && keys.length <= 20
    && keys.every(pilotKey) && !keys.includes(policy.pilot_contract_key) && new Set(keys).size === keys.length, 'cheque-pilot-policy-keys');
  requireBusiness(command.app_id === entry.binding.inbox_app_id && id(command.app_id) && id(command.record_id)
    && !bindingApps.some(({ app_id }) => app_id === command.app_id), 'cheque-command-binding-mismatch');
  members(command.payload, requestFields, 'cheque-command-payload-shape');
  members(command.result, resultFields, 'cheque-command-result-shape');
  const { action, cheque_id, cheque_revision, contract_revision, business_date, void_reason } = command.payload;
  requireBusiness(Object.hasOwn(rules, action), 'unsupported-cheque-action');
  requireBusiness(command.creator_code === policy[rules[action].actor], 'cheque-requester-role-required');
  requireBusiness(id(cheque_id) && id(cheque_revision) && id(contract_revision), 'cheque-command-target-reference');
  businessDate(business_date);
  requireBusiness(action === 'cheque.void' ? code(void_reason) : void_reason === '', 'cheque-command-void-reason');
}

export const refusalMessages = Object.freeze({
  'cheque-stale-target-revision': '未处理：支票或合同版本已更新，请重新读取后提交。',
  'cheque-insufficient-available': '未开具：合同可用金额不足，请重新核对余额。',
  'cheque-not-draft': '未开具：该支票已不处于草稿状态，请重新读取。',
  'cheque-not-issued': '未处理：该支票已不处于已开具状态，请重新读取。',
  'cheque-date-order': '未处理：业务日期早于开具日期，请更正后重新提交。',
  'cheque-positive-amount-required': '未开具：支票金额必须大于零，请核对草稿。',
});

function deriveDecision(loaded, entry, command, before, { allowRefusal = false } = {}) {
  const { action, business_date, cheque_id, cheque_revision, contract_revision, void_reason } = command.payload;
  const cheques = before.roles.cheque.filter(({ id }) => id === cheque_id);
  requireBusiness(cheques.length === 1, 'cheque-target-not-found');
  const [cheque] = cheques;
  requireBusiness(entry.policy.pilot_cheque_keys.includes(cheque.record.record_key)
    && cheque.record.contract_key === entry.policy.pilot_contract_key, 'cheque-target-outside-pilot');
  const contracts = before.roles.contract.filter(({ record }) => record.record_key === cheque.record.contract_key);
  requireBusiness(contracts.length === 1, 'cheque-contract-not-found');
  const [contract] = contracts;
  requireBusiness(id(contract.id) && id(cheque.revision) && id(contract.revision), 'cheque-current-identity-invalid');
  const stale = cheque.revision !== cheque_revision || contract.revision !== contract_revision;
  requireBusiness(!stale || allowRefusal && BigInt(cheque_revision) <= BigInt(cheque.revision) &&
    BigInt(contract_revision) <= BigInt(contract.revision), 'cheque-stale-target-revision');
  const payload = {
    contract_key: contract.record.record_key,
    cheque_input_version: cheque.record.input_version,
    cheque_input_digest: cheque.record.input_digest,
    amount: cheque.record.amount,
    [rules[action].date]: business_date,
    ...(action === 'cheque.issue' ? {
      contract_input_version: contract.record.input_version,
      contract_input_digest: contract.record.input_digest,
    } : { issued_date: cheque.record.issued_date }),
    ...(action === 'cheque.void' ? { void_reason } : {}),
  };
  const input = validateInput({
    schema_version: '0.1', kind: 'source-business-command', system_id: 'payable_cheque', contract_version: '0.1',
    action_id: action, source_key: cheque.record.record_key, occurrence_key: `cheque:${command.app_id}:${command.record_id}`,
    business_date, payload,
  }, loaded.model);
  const decision = decisionFor(loaded.domain, input, before);
  requireBusiness(decision.kind === 'planned' || allowRefusal && Object.hasOwn(refusalMessages, decision.code),
    decision.code ?? 'cheque-command-refused');
  if (decision.code === 'cheque-date-order') {
    const corrected = validateInput({
      ...input, business_date: cheque.record.issued_date,
      payload: { ...input.payload, [rules[action].date]: cheque.record.issued_date },
    }, loaded.model);
    requireBusiness(decisionFor(loaded.domain, corrected, before).kind === 'planned', 'cheque-date-order');
  }
  if (decision.kind === 'planned') {
    requireBusiness(decision.changes.length === 2 && decision.changes.every(({ kind }) => kind === 'update') &&
      decision.changes.some((item) => item.role === 'contract' && item.key === contract.record.record_key
        && item.id === contract.id && item.revision === contract.revision) &&
      decision.changes.some((item) => item.role === 'cheque' && item.key === cheque.record.record_key
        && item.id === cheque_id && item.revision === cheque.revision), 'cheque-command-plan-scope');
  }
  const refusal = stale ? 'cheque-stale-target-revision' : decision.code;
  if (refusal) {
    requireBusiness(before.guard?.record?.scope_json === canonical(loaded.scope)
      && id(before.guard.record.generation), 'cheque-refusal-guard-missing');
  }
  const plan = refusal ? { kind: 'request-refused', code: refusal, changes: [] } : decision;
  const scope_sha = digest(loaded.scope);
  const semantic = {
    protocol, scope_sha, input,
    authority: {
      initiator_code: command.creator_code,
      executor_code: entry.policy.executor_code,
      command: { app_id: command.app_id, record_id: command.record_id, submitted_revision: '1' },
      command_payload_sha: digest(command.payload),
      policy_sha: digest(entry.policy),
      ownership: {
        cheque_id, cheque_revision, cheque_key: cheque.record.record_key,
        contract_id: contract.id, contract_revision, contract_key: contract.record.record_key,
      },
    },
  };
  const identity = { scope_sha, semantic, semantic_sha: digest(semantic), operation_key: operationKey(loaded.scope, command.app_id, command.record_id) };
  return { identity, plan };
}

export async function authorizeCommand(client, loaded, entry, command, before, options) {
  checkAuthority(loaded, entry, command);
  requireBusiness(command.revision === '1' && resultFields.every((field) => command.result[field] === ''), 'cheque-command-not-pristine');
  const wanted = [entry.policy.executor_code, command.creator_code].sort();
  const response = await client('users', { codes: wanted });
  requireBusiness(Array.isArray(response?.users) && response.users.length === wanted.length &&
    same(response.users.map((user) => user.code).sort(), wanted) && response.users.every((user) => user.valid === true), 'cheque-command-actor-inactive');
  return deriveDecision(loaded, entry, command, before, options);
}

export function validateReceipt(loaded, entry, receipt, command, before) {
  checkAuthority(loaded, entry, command);
  requireBusiness(before && receipt?.revision === '1' && receipt.record?.entry_kind === 'operation', 'cheque-receipt-invalid');
  const { identity, plan } = deriveDecision(loaded, entry, command, before);
  assertExactReceipt(loaded, before, plan, identity, receipt.record);
  requireBusiness(command.revision === '2' && same(command.result, commandResult(loaded, identity)), 'cheque-receipt-result-mismatch');
  return { semantic: identity.semantic, effects: plan.changes, identity };
}

function assertExactReceipt(loaded, before, plan, identity, receipt) {
  requireBusiness(sha(receipt?.implementation_sha) && typeof receipt.occurred_at === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(receipt.occurred_at), 'cheque-receipt-integrity');
  const expected = expectedReceipt(loaded, identity, before, plan, receipt.occurred_at,
    loaded.authentication.username, receipt.implementation_sha);
  requireBusiness(same(receipt, expected), 'cheque-receipt-integrity');
}

export function commandResult(loaded, identity, refusal) {
  if (refusal !== undefined) {
    requireBusiness(Object.hasOwn(refusalMessages, refusal), 'cheque-refusal-code');
    return {
      result_status: refusalMessages[refusal], result_operation_key: identity.operation_key,
      result_cheque_key: '', result_link: '',
    };
  }
  const { cheque_id, cheque_key } = identity.semantic.authority.ownership;
  const app = loaded.scope.apps.find(({ id }) => id === 'cheque').app_id;
  return {
    result_status: '已完成', result_operation_key: identity.operation_key, result_cheque_key: cheque_key,
    result_link: `${loaded.scope.origin}/k/${app}/show#record=${cheque_id}`,
  };
}

export function nativeCommitRequest(loaded, entry, before, plan, receipt, identity, command) {
  checkAuthority(loaded, entry, command);
  requireBusiness(command.revision === '1' && resultFields.every((field) => command.result[field] === ''), 'cheque-command-not-pristine');
  const decision = deriveDecision(loaded, entry, command, before, { allowRefusal: true });
  requireBusiness(same(plan, decision.plan) && same(identity, decision.identity), 'cheque-command-commit-drift');
  const refusing = plan.kind === 'request-refused';
  if (refusing) requireBusiness(receipt === null, 'cheque-refusal-receipt');
  else assertExactReceipt(loaded, before, plan, identity, receipt);
  const request = refusing ? { requests: [] } : commitRequest(loaded.scope, loaded.model, before, plan, receipt);
  const record = Object.fromEntries(Object.entries(commandResult(loaded, identity, plan.code)).map(([key, value]) => [key, { value }]));
  request.requests.push({ method: 'PUT', api: '/k/v1/records.json', payload: {
    app: command.app_id, records: [{ id: command.record_id, revision: '1', record }],
  } });
  requireBusiness(request.requests.length <= 20 && Buffer.byteLength(canonical(request)) <= 1048576, 'atomic-request-limit');
  return request;
}

export function nativeResponseMapping(response, request, loaded, before, command) {
  members(response, ['results'], 'cheque-command-bulk-response');
  requireBusiness(Array.isArray(response.results) && response.results.length === request.requests.length, 'cheque-command-bulk-response');
  requireBusiness(same(response.results.at(-1), { records: [{ id: command.record_id, revision: '2' }] }), 'cheque-command-bulk-result');
  if (request.requests.length === 1) return null;
  return responseMapping({ results: response.results.slice(0, -1) }, { requests: request.requests.slice(0, -1) }, loaded.scope, before);
}

export function verifyCommandResult(loaded, identity, before, after, refusal) {
  requireBusiness(before.revision === '1' && after.revision === '2' && before.app_id === after.app_id &&
    before.record_id === after.record_id && before.creator_code === after.creator_code &&
    same(before.payload, after.payload) && same(after.result, commandResult(loaded, identity, refusal)), 'cheque-command-result-readback');
  return true;
}
