import { businessDate, canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { validateInput } from '../source-business/model.mjs';
import { commitRequest, decisionFor, expectedReceipt, responseMapping } from '../source-business/transaction.mjs';

export const protocol = 'po-native-command/0.1';
export const requestFields = Object.freeze(['action', 'group_id', 'group_revision', 'fact_id', 'fact_revision', 'amount', 'settlement', 'business_date']);
export const resultFields = Object.freeze(['result_status', 'result_operation_key', 'result_po_key', 'result_link']);
const rules = Object.freeze({ 'po.reconcile': 'reconciler_code', 'fact.amend': 'amender_code' });
const bindingApps = [
  { id: 'po_group', app_id: '67' }, { id: 'amount_fact', app_id: '68' }, { id: 'operation_audit', app_id: '69' },
];
const pilotGroup = 'SYN-NATIVE-PO';
const pilotFacts = Object.freeze({
  [pilotGroup + '-ORDER']: 'order',
  [pilotGroup + '-BOOKING']: 'booking',
  [pilotGroup + '-RECEIVABLE']: 'receivable',
});
const same = (left, right) => canonical(left) === canonical(right);
const id = (value) => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const text = (value) => typeof value === 'string' && [...value].length <= 255 && !/[\r\n]/.test(value);
const code = (value) => text(value) && /\S/.test(value);
const sha = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function members(value, keys, reason) {
  requireBusiness(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)), reason);
}

function nativeValue(field, type) {
  members(field, ['type', 'value'], 'po-command-field-invalid');
  const value = field.value === null && ['DATE', 'DROP_DOWN'].includes(type) ? '' : field.value;
  requireBusiness(field.type === type && text(value), 'po-command-field-invalid');
  return value;
}

export function operationKey(scope, appId, recordId) {
  requireBusiness(id(appId) && id(recordId), 'po-command-identity-invalid');
  return digest({ protocol, scope_sha: digest(scope), command_app_id: appId, command_record_id: recordId });
}

export async function readCommand(client, entry, recordId) {
  const appId = entry.binding.inbox_app_id, creatorField = entry.binding.creator_field;
  requireBusiness(id(appId) && id(recordId) && creatorField === 'Created_by', 'po-command-identity-invalid');
  const fields = [...requestFields, ...resultFields, creatorField, '$id', '$revision'];
  const response = await client('records', { app: appId, query: `$id = "${recordId}" limit 2`, fields, totalCount: true });
  members(response, ['records', 'totalCount'], 'po-command-response-shape');
  requireBusiness(response.totalCount === '1' && Array.isArray(response.records) && response.records.length === 1, 'po-command-not-found');
  const [raw] = response.records;
  members(raw, fields, 'po-command-field-membership');
  requireBusiness(nativeValue(raw.$id, '__ID__') === recordId, 'po-command-native-id');
  const revision = nativeValue(raw.$revision, '__REVISION__');
  requireBusiness(id(revision), 'po-command-native-revision');
  const creator = raw[creatorField];
  members(creator, ['type', 'value'], 'po-command-creator-shape');
  requireBusiness(creator.type === 'CREATOR' && creator.value && code(creator.value.code) &&
    Object.keys(creator.value).every((key) => ['code', 'name'].includes(key)), 'po-command-creator-invalid');
  const payload = Object.fromEntries(requestFields.map((field) => [
    field, nativeValue(raw[field], field === 'action' ? 'DROP_DOWN' : field === 'business_date' ? 'DATE' : 'SINGLE_LINE_TEXT'),
  ]));
  const result = Object.fromEntries(resultFields.map((field) => [field, nativeValue(raw[field], 'SINGLE_LINE_TEXT')]));
  return { app_id: appId, record_id: recordId, revision, creator_code: creator.value.code, payload, result };
}

function checkAuthority(loaded, entry, command) {
  const { policy } = entry, { scope } = loaded;
  requireBusiness(scope.system_id === 'po_commission_release' && scope.space_id === '19' && scope.thread_id === '19'
    && same(scope.apps, bindingApps) && loaded.domain.definition.id === scope.system_id
    && loaded.model.id === scope.system_id, 'po-pilot-scope');
  members(policy, ['executor_code', 'reconciler_code', 'amender_code', 'pilot_group_key', 'pilot_fact_keys'], 'po-policy-shape');
  const roles = [policy.executor_code, policy.reconciler_code, policy.amender_code];
  requireBusiness(roles.every(code) && new Set(roles).size === 3
    && loaded.authentication.username === policy.executor_code, 'po-executor-mismatch');
  requireBusiness(policy.pilot_group_key === pilotGroup && Array.isArray(policy.pilot_fact_keys)
    && same([...policy.pilot_fact_keys].sort(), Object.keys(pilotFacts).sort()), 'po-pilot-policy-keys');
  requireBusiness(command.app_id === entry.binding.inbox_app_id && id(command.app_id) && id(command.record_id)
    && !bindingApps.some(({ app_id }) => app_id === command.app_id), 'po-command-binding-mismatch');
  members(command.payload, requestFields, 'po-command-payload-shape');
  members(command.result, resultFields, 'po-command-result-shape');
  const { action, group_id, group_revision, fact_id, fact_revision, amount, settlement, business_date } = command.payload;
  requireBusiness(Object.hasOwn(rules, action), 'unsupported-po-action');
  requireBusiness(command.creator_code === policy[rules[action]], 'po-requester-role-required');
  requireBusiness(id(group_id) && id(group_revision), 'po-command-group-reference');
  businessDate(business_date);
  if (action === 'po.reconcile') {
    requireBusiness([fact_id, fact_revision, amount, settlement].every(value => value === ''), 'po-command-extraneous-input');
  } else {
    requireBusiness(id(fact_id) && id(fact_revision), 'po-command-fact-reference');
    requireBusiness(typeof amount === 'string' && /^(0|[1-9][0-9]{0,8})\.[0-9]{2}$/.test(amount), 'po-command-amount');
  }
}

export const refusalMessages = Object.freeze({
  'po-stale-target-revision': '未处理：PO 或金额事实版本已更新，请重新读取后提交。',
  'po-date-order': '未处理：判定日期早于最近一次判定，请更正后重新提交。',
  'po-already-assessed': '未重复判定：当前事实已完成资格判定，请查看 PO 对账结果。',
  'po-no-change': '未更正：新金额和结清状态与当前事实相同。',
});

function checkPlan(decision, group, facts, target) {
  const expected = [
    ['po_group', group],
    ...facts.filter(row => row === target || row.record.kind === 'receivable').map(row => ['amount_fact', row]),
  ];
  requireBusiness(decision.changes.length === expected.length && expected.every(([role, row], i) => {
    const change = decision.changes[i];
    return change.role === role && change.id === row.id && change.revision === row.revision
      && change.key === row.record.record_key && change.kind === 'update';
  }), 'po-command-plan-scope');
}

function deriveDecision(loaded, entry, command, before, { allowRefusal = false } = {}) {
  const { action, business_date, group_id, group_revision, fact_id, fact_revision, amount, settlement } = command.payload;
  requireBusiness(before.guard?.record?.scope_json === canonical(loaded.scope)
    && id(before.guard.record.generation), 'po-guard-missing');
  const groups = before.roles.po_group.filter(({ id }) => id === group_id);
  requireBusiness(groups.length === 1 && groups[0].record.record_key === pilotGroup, 'po-group-outside-pilot');
  const [group] = groups;
  requireBusiness(id(group.revision), 'po-current-identity-invalid');
  const facts = before.roles.amount_fact.filter(({ record }) => record.po_key === pilotGroup);
  requireBusiness(facts.length === Object.keys(pilotFacts).length && facts.every(({ id: factId, revision, record }) =>
    id(factId) && id(revision) && Object.hasOwn(pilotFacts, record.record_key) && pilotFacts[record.record_key] === record.kind)
    && new Set(facts.map(({ id }) => id)).size === facts.length
    && new Set(facts.map(({ record }) => record.record_key)).size === facts.length, 'po-pilot-fact-membership');
  let target = null;
  if (action === 'fact.amend') {
    target = facts.find(({ id }) => id === fact_id);
    requireBusiness(target, 'po-fact-outside-pilot');
    requireBusiness(target.record.kind === 'receivable' ? ['settled', 'unsettled'].includes(settlement) : settlement === '', 'po-command-settlement');
  }

  const stale = group.revision !== group_revision || !!target && target.revision !== fact_revision;
  requireBusiness(!stale || allowRefusal && BigInt(group_revision) <= BigInt(group.revision)
    && (!target || BigInt(fact_revision) <= BigInt(target.revision)), 'po-stale-target-revision');
  const current = group.record;
  const payload = target ? {
    po_key: pilotGroup,
    expected_facts_version: current.facts_version, expected_facts_digest: current.facts_digest,
    fact_input_version: target.record.input_version, amount, settlement: settlement || 'not_applicable',
    decision_date: business_date,
  } : { facts_version: current.facts_version, facts_digest: current.facts_digest, decision_date: business_date };
  const input = validateInput({
    schema_version: '0.1', kind: 'source-business-command', system_id: 'po_commission_release', contract_version: '0.1',
    action_id: action, source_key: target?.record.record_key ?? pilotGroup,
    occurrence_key: `po:${command.app_id}:${command.record_id}`, business_date, payload,
  }, loaded.model);
  const decision = decisionFor(loaded.domain, input, before);
  requireBusiness(decision.kind === 'planned' || allowRefusal && Object.hasOwn(refusalMessages, decision.code),
    decision.code ?? 'po-command-refused');
  if (decision.kind === 'planned') checkPlan(decision, group, facts, target);
  const refusal = stale ? 'po-stale-target-revision' : decision.code;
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
      ownership: { group_id, group_revision, group_key: pilotGroup, fact_id, fact_revision, fact_key: target?.record.record_key ?? '' },
    },
  };
  const identity = { scope_sha, semantic, semantic_sha: digest(semantic), operation_key: operationKey(loaded.scope, command.app_id, command.record_id) };
  return { identity, plan };
}

export async function authorizeCommand(client, loaded, entry, command, before, options) {
  checkAuthority(loaded, entry, command);
  requireBusiness(command.revision === '1' && resultFields.every((field) => command.result[field] === ''), 'po-command-not-pristine');
  const wanted = [entry.policy.executor_code, command.creator_code].sort();
  const response = await client('users', { codes: wanted });
  requireBusiness(Array.isArray(response?.users) && response.users.length === wanted.length &&
    same(response.users.map((user) => user.code).sort(), wanted) && response.users.every((user) => user.valid === true), 'po-command-actor-inactive');
  return deriveDecision(loaded, entry, command, before, options);
}

export function validateReceipt(loaded, entry, receipt, command, before) {
  checkAuthority(loaded, entry, command);
  requireBusiness(before && receipt?.revision === '1' && receipt.record?.entry_kind === 'operation', 'po-receipt-invalid');
  const { identity, plan } = deriveDecision(loaded, entry, command, before);
  assertExactReceipt(loaded, before, plan, identity, receipt.record);
  requireBusiness(command.revision === '2' && same(command.result, commandResult(loaded, identity)), 'po-receipt-result-mismatch');
  return { semantic: identity.semantic, effects: plan.changes, identity };
}

function assertExactReceipt(loaded, before, plan, identity, receipt) {
  requireBusiness(sha(receipt?.implementation_sha) && typeof receipt.occurred_at === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(receipt.occurred_at), 'po-receipt-integrity');
  const expected = expectedReceipt(loaded, identity, before, plan, receipt.occurred_at,
    loaded.authentication.username, receipt.implementation_sha);
  requireBusiness(same(receipt, expected), 'po-receipt-integrity');
}

export function commandResult(loaded, identity, refusal) {
  if (refusal !== undefined) {
    requireBusiness(Object.hasOwn(refusalMessages, refusal), 'po-refusal-code');
    return { result_status: refusalMessages[refusal], result_operation_key: identity.operation_key, result_po_key: '', result_link: '' };
  }
  const { group_id, group_key } = identity.semantic.authority.ownership;
  return {
    result_status: '已完成', result_operation_key: identity.operation_key, result_po_key: group_key,
    result_link: `${loaded.scope.origin}/k/67/show#record=${group_id}`,
  };
}

export function nativeCommitRequest(loaded, entry, before, plan, receipt, identity, command) {
  checkAuthority(loaded, entry, command);
  requireBusiness(command.revision === '1' && resultFields.every((field) => command.result[field] === ''), 'po-command-not-pristine');
  const decision = deriveDecision(loaded, entry, command, before, { allowRefusal: true });
  requireBusiness(same(plan, decision.plan) && same(identity, decision.identity), 'po-command-commit-drift');
  const refusing = plan.kind === 'request-refused';
  if (refusing) requireBusiness(receipt === null, 'po-refusal-receipt');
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
  members(response, ['results'], 'po-command-bulk-response');
  requireBusiness(Array.isArray(response.results) && response.results.length === request.requests.length, 'po-command-bulk-response');
  requireBusiness(same(response.results.at(-1), { records: [{ id: command.record_id, revision: '2' }] }), 'po-command-bulk-result');
  if (request.requests.length === 1) return null;
  return responseMapping({ results: response.results.slice(0, -1) }, { requests: request.requests.slice(0, -1) }, loaded.scope, before);
}

export function verifyCommandResult(loaded, identity, before, after, refusal) {
  requireBusiness(before.revision === '1' && after.revision === '2' && before.app_id === after.app_id &&
    before.record_id === after.record_id && before.creator_code === after.creator_code &&
    same(before.payload, after.payload) && same(after.result, commandResult(loaded, identity, refusal)), 'po-command-result-readback');
  return true;
}
