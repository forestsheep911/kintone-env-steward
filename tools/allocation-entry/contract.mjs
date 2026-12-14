import { businessDate, canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { validateInput } from '../source-business/model.mjs';
import { commitRequest, decisionFor, expectedReceipt, responseMapping } from '../source-business/transaction.mjs';
import { employees, month, pilotPolicy, projects, requestFields, resultFields, target } from './configuration.mjs';

import { currentBasis, parseBasis, parseRows } from './inputs.mjs';

export const protocol = 'allocation-native-command/0.1';
export { requestFields, resultFields };
const actions = Object.freeze({ 'allocation.submit': 'submitter_code', 'allocation.collect': 'coordinator_code', 'allocation.replace': 'coordinator_code' });
const id = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const sha = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const same = (left, right) => canonical(left) === canonical(right);
const closed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const readType = {
  action: 'DROP_DOWN', effective_date: 'DATE', rows_json: 'MULTI_LINE_TEXT',
  $id: '__ID__', $revision: '__REVISION__',
};

export const refusalMessages = Object.freeze({
  'allocation-entry-stale-target': '未处理：申报版本已更新，请重新读取。',
  'allocation-entry-stale-summary': '未处理：员工月汇总已经变化，请重新核对影响。',
  'allocation-entry-duplicate-draft': '未处理：这个项目月已有申报，请查看原记录。',
  'allocation-entry-date': '未处理：归集日期超出有效范围，请重新选择。',
  'allocation-already-collected': '未处理：这份申报已归集，请查看当前汇总。',
  'allocation-not-collected': '未处理：请先归集这份申报。',
  'allocation-no-change': '未处理：分配行没有变化。',
});

function nativeValue(raw, field) {
  const native = raw[field], type = readType[field] ?? 'SINGLE_LINE_TEXT';
  requireBusiness(closed(native, ['type', 'value']) && native.type === type, 'allocation-entry-command-field-type');
  const value = native.value === null && ['DATE', 'DROP_DOWN'].includes(type) ? '' : native.value;
  requireBusiness(typeof value === 'string' && value.length <= 4096, 'allocation-entry-command-field-value');
  return value;
}

export function operationKey(scope, appId, recordId) {
  requireBusiness(id(appId) && id(recordId), 'allocation-entry-command-identity');
  return digest({ protocol, scope_sha: digest(scope), command_app_id: appId, command_record_id: recordId });
}

export async function readCommand(client, entry, recordId) {
  const app = entry.binding.inbox_app_id;
  requireBusiness(id(app) && id(recordId) && entry.binding.creator_field === 'Created_by', 'allocation-entry-command-identity');
  const fields = [...requestFields, ...resultFields, '$id', '$revision', 'Created_by'];
  const reply = await client('records', { app, query: `$id = "${recordId}" limit 2`, fields, totalCount: true });
  requireBusiness(closed(reply, ['records', 'totalCount']) && reply.totalCount === '1' &&
    Array.isArray(reply.records) && reply.records.length === 1, 'allocation-entry-command-not-found');
  const [raw] = reply.records;
  requireBusiness(closed(raw, fields) && nativeValue(raw, '$id') === recordId, 'allocation-entry-command-membership');
  const revision = nativeValue(raw, '$revision'), author = raw.Created_by;
  requireBusiness(id(revision) && closed(author, ['type', 'value']) && author.type === 'CREATOR' &&
    typeof author.value?.code === 'string' && author.value.code.length > 0 &&
    Object.keys(author.value).every(key => ['code', 'name'].includes(key)), 'allocation-entry-command-creator');
  const readFields = keys => Object.fromEntries(keys.map(key => [key, nativeValue(raw, key)]));
  return { app_id: app, record_id: recordId, revision, creator_code: author.value.code,
    payload: readFields(requestFields), result: readFields(resultFields) };
}

function checkAuthority(loaded, entry, command) {
  requireBusiness(same(loaded.scope, target) && loaded.model.id === target.system_id &&
    loaded.domain.definition.id === target.system_id && same(entry.policy, pilotPolicy) &&
    loaded.authentication.username === pilotPolicy.executor_code, 'allocation-entry-pilot-scope');
  requireBusiness(command.app_id === entry.binding.inbox_app_id && id(command.app_id) && id(command.record_id) &&
    !target.apps.some(({ app_id }) => app_id === command.app_id) &&
    closed(command.payload, requestFields) && closed(command.result, resultFields), 'allocation-entry-command-binding');
  const { action, project_key, declaration_id, declaration_revision, effective_date, rows_json, summary_basis } = command.payload;
  requireBusiness(Object.hasOwn(actions, action) && command.creator_code === entry.policy[actions[action]], 'allocation-entry-requester-role');
  requireBusiness(typeof project_key === 'string' && Object.hasOwn(projects, project_key), 'allocation-entry-project');
  businessDate(effective_date);
  requireBusiness(typeof rows_json === 'string' && rows_json.length <= 1024 && typeof summary_basis === 'string' &&
    summary_basis.length <= 128, 'allocation-entry-payload-length');
  if (action === 'allocation.submit') {
    requireBusiness(declaration_id === '' && declaration_revision === '' && summary_basis === '', 'allocation-entry-submission-shape');
  } else {
    requireBusiness(id(declaration_id) && id(declaration_revision) && (action !== 'allocation.collect' || rows_json === ''),
      'allocation-entry-existing-shape');
  }
}

function pristine(command) {
  requireBusiness(command.revision === '1' && resultFields.every(field => command.result[field] === ''), 'allocation-entry-command-not-pristine');
}

function checkEffects(decision, declaration) {
  requireBusiness(decision.changes.filter(({ role }) => role === 'declaration').length === 1 &&
    decision.changes.every(({ role, key, record }) => {
      if (role === 'declaration') return key === declaration;
      if (role === 'contribution') return record.declaration_key === declaration && record.month === month &&
        Object.hasOwn(employees, record.employee_key);
      return role === 'employee_month' && record.month === month && Object.hasOwn(employees, record.employee_key);
    }), 'allocation-entry-plan-scope');
}

function derive(loaded, entry, command, before, { allowRefusal = false } = {}) {
  const { action, project_key, declaration_id, declaration_revision, effective_date, rows_json, summary_basis } = command.payload;
  requireBusiness(before.guard?.record?.scope_json === canonical(loaded.scope) &&
    id(before.guard.record.generation), 'allocation-entry-guard-missing');
  const project = projects[project_key], entries = before.roles.declaration.filter(row => row.record.record_key === project.declaration);
  requireBusiness(entries.length <= 1, 'allocation-entry-ambiguous-declaration');
  const [source] = entries;
  if (source) requireBusiness(source.record.project_key === project_key && source.record.project_label === project.label &&
    source.record.month === month && source.record.items.every(row => Object.hasOwn(employees,row.employee_key) &&
      row.employee_label === employees[row.employee_key] && entry.policy.lines.includes(row.line_key)), 'allocation-entry-declaration-drift');
  const observed = new Date(Date.parse(before.captured_at) + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const dateInvalid = effective_date < month + '-01' || effective_date > observed;
  const base = { schema_version: '0.1', system_id: target.system_id, contract_version: '0.1', business_date: effective_date };
  const occurrence = `allocation:${command.app_id}:${command.record_id}`;
  const submitting = action === 'allocation.submit', replacing = action === 'allocation.replace';
  let input, refusal;
  if (submitting) {
    input = validateInput({
      ...base, kind: 'source-business-preparation', fixture_id: occurrence, payload: { declarations: [{
        record_key: project.declaration, project_key, project_label: project.label, month, items: parseRows(rows_json, false),
      }] },
    }, loaded.model);
    if (source) refusal = 'allocation-entry-duplicate-draft';
    else if (dateInvalid) refusal = 'allocation-entry-date';
  } else {
    requireBusiness(source && source.id === declaration_id && id(source.revision) &&
      BigInt(declaration_revision) <= BigInt(source.revision), 'allocation-entry-declaration-reference');
    const current = source.record, basis = parseBasis(summary_basis);
    input = validateInput({
      ...base, kind: 'source-business-command', source_key: project.declaration, action_id: action, occurrence_key: occurrence,
      payload: replacing ? {
        expected_input_version: current.input_version, expected_input_digest: current.input_digest,
        collected_date: effective_date, replacement_rows: parseRows(rows_json, true),
      } : { input_version: current.input_version, input_digest: current.input_digest, collected_date: effective_date },
    }, loaded.model);
    if (source.revision !== declaration_revision) refusal = 'allocation-entry-stale-target';
    else if (!same(basis, currentBasis(before))) refusal = 'allocation-entry-stale-summary';
    else if (dateInvalid || replacing && effective_date < current.collected_date) refusal = 'allocation-entry-date';
  }
  let plan;
  if (!refusal) {
    const decision = decisionFor(loaded.domain, input, before);
    if (decision.kind === 'planned') {
      checkEffects(decision, project.declaration);
      if (submitting) requireBusiness(decision.changes.length === 1 && decision.changes[0].kind === 'create',
        'allocation-entry-prepare-scope');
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
      ownership: { project_key, declaration_key: project.declaration, declaration_id, declaration_revision },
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
    reply.users.every(user => user.valid === true), 'allocation-entry-command-inactive-actor');
  return derive(loaded, entry, command, before, options);
}

function assertReceipt(loaded, before, plan, identity, receipt) {
  requireBusiness(sha(receipt?.implementation_sha) && typeof receipt.occurred_at === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(receipt.occurred_at), 'allocation-entry-receipt-integrity');
  requireBusiness(same(receipt, expectedReceipt(loaded, identity, before, plan, receipt.occurred_at,
    loaded.authentication.username, receipt.implementation_sha)), 'allocation-entry-receipt-integrity');
}

export function commandResult(loaded, identity, refusal) {
  if (refusal !== undefined) {
    requireBusiness(Object.hasOwn(refusalMessages, refusal), 'allocation-entry-refusal-code');
    return { result_status: refusalMessages[refusal], result_operation_key: identity.operation_key,
      result_declaration_key: '', result_link: '' };
  }
  const { declaration_id, declaration_key } = identity.semantic.authority.ownership;
  const action = identity.semantic.input.action_id;
  const status = action === 'allocation.replace' ? '调整完成' : action === 'allocation.collect' ? '归集完成' : '草案已登记';
  return { result_status: status, result_operation_key: identity.operation_key, result_declaration_key: declaration_key,
    result_link: declaration_id ? `${loaded.scope.origin}/k/76/show#record=${declaration_id}` : '' };
}

export function validateReceipt(loaded, entry, receipt, command, before) {
  checkAuthority(loaded, entry, command);
  requireBusiness(before && receipt?.revision === '1' && receipt.record?.entry_kind === 'operation', 'allocation-entry-receipt-invalid');
  const { identity, plan } = derive(loaded, entry, command, before);
  assertReceipt(loaded, before, plan, identity, receipt.record);
  requireBusiness(command.revision === '2' && same(command.result, commandResult(loaded, identity)), 'allocation-entry-receipt-result');
  return { identity, semantic: identity.semantic, effects: plan.changes };
}

export function nativeCommitRequest(loaded, entry, before, plan, receipt, identity, command) {
  checkAuthority(loaded, entry, command);
  pristine(command);
  const derived = derive(loaded, entry, command, before, { allowRefusal: true });
  requireBusiness(same(plan, derived.plan) && same(identity, derived.identity), 'allocation-entry-command-commit-drift');
  const refusing = plan.kind === 'request-refused';
  if (refusing) requireBusiness(receipt === null, 'allocation-entry-refusal-receipt');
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
    same(reply.results.at(-1), { records: [{ id: command.record_id, revision: '2' }] }), 'allocation-entry-command-bulk-response');
  return request.requests.length === 1 ? null : responseMapping(
    { results: reply.results.slice(0, -1) }, { requests: request.requests.slice(0, -1) }, loaded.scope, before,
  );
}

export function verifyCommandResult(loaded, identity, before, after, refusal) {
  requireBusiness(before.revision === '1' && after.revision === '2' && before.app_id === after.app_id &&
    before.record_id === after.record_id && before.creator_code === after.creator_code &&
    same(before.payload, after.payload) && same(after.result, commandResult(loaded, identity, refusal)), 'allocation-entry-command-result-readback');
  return true;
}
