import { businessDate, canonical, decimal, digest, formatted, requireBusiness, uniqueValues } from '../source-business/pure.mjs';
import { readAudit } from '../source-business/runtime.mjs';
import { validateInput } from '../source-business/model.mjs';
import { commitRequest, decisionFor, responseMapping } from '../source-business/transaction.mjs';

export const protocol = 'formula-native-command/0.1';
export const requestFields = Object.freeze(['action', 'business_date', 'family', 'version', 'product', 'composition', 'draft_request_id', 'formula_id', 'formula_revision']);
export const lineFields = Object.freeze(['material', 'phase', 'role', 'dosage']);
export const resultFields = Object.freeze(['result_status', 'result_operation_key', 'result_formula_key', 'result_link']);

const same = (left, right) => canonical(left) === canonical(right);
const id = (value) => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const text = (value, length = 255) => typeof value === 'string' && [...value].length <= length && !/[\r\n]/.test(value);
const code = (value) => text(value) && /\S/.test(value);
const sha = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function members(value, keys, reason) {
  requireBusiness(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)), reason);
}

function nativeValue(field, type, reason = 'formula-command-field-invalid') {
  members(field, ['type', 'value'], reason);
  const value = field.value === null && ['DATE', 'DROP_DOWN'].includes(type) ? '' : field.value;
  requireBusiness(field.type === type && text(value), reason);
  return value;
}

export function operationKey(scope, appId, recordId) {
  requireBusiness(id(appId) && id(recordId), 'formula-command-identity-invalid');
  return digest({ protocol, scope_sha: digest(scope), command_app_id: appId, command_record_id: recordId });
}

export async function readCommand(client, entry, recordId) {
  const appId = entry.binding.inbox_app_id;
  const creatorField = entry.binding.creator_field;
  requireBusiness(id(recordId) && id(appId) && code(creatorField), 'formula-command-identity-invalid');
  const fields = [...requestFields, ...resultFields, creatorField, '$id', '$revision'];
  uniqueValues(fields, 'formula-command-field-collision');
  const response = await client('records', { app: appId, query: `$id = "${recordId}" limit 2`, fields, totalCount: true });
  members(response, ['records', 'totalCount'], 'formula-command-response-shape');
  requireBusiness(response.totalCount === '1' && Array.isArray(response.records) && response.records.length === 1, 'formula-command-not-found');
  const [raw] = response.records;
  members(raw, fields, 'formula-command-field-membership');
  requireBusiness(nativeValue(raw.$id, '__ID__') === recordId, 'formula-command-native-id');
  const revision = nativeValue(raw.$revision, '__REVISION__');
  requireBusiness(id(revision), 'formula-command-native-revision');
  const creator = raw[creatorField];
  members(creator, ['type', 'value'], 'formula-command-creator-shape');
  requireBusiness(creator.type === 'CREATOR' && creator.value && code(creator.value.code) &&
    Object.keys(creator.value).every((key) => key === 'name' || key === 'code'), 'formula-command-creator-invalid');
  const payload = {};
  for (const field of requestFields.filter((field) => field !== 'composition')) {
    const type = field === 'action' ? 'DROP_DOWN' : field === 'business_date' ? 'DATE' : 'SINGLE_LINE_TEXT';
    payload[field] = nativeValue(raw[field], type);
  }
  const table = raw.composition;
  members(table, ['type', 'value'], 'formula-command-table-shape');
  requireBusiness(table.type === 'SUBTABLE' && Array.isArray(table.value) && table.value.length <= 30, 'formula-command-table-invalid');
  payload.composition = table.value.map((row) => {
    members(row, ['id', 'value'], 'formula-command-row-shape');
    requireBusiness(id(row.id), 'formula-command-row-id');
    members(row.value, lineFields, 'formula-command-row-membership');
    return { row_id: row.id, ...Object.fromEntries(lineFields.map((field) => [field, nativeValue(row.value[field], 'SINGLE_LINE_TEXT')])) };
  });
  uniqueValues(payload.composition.map(({ row_id }) => row_id), 'formula-command-duplicate-row-id');
  const result = Object.fromEntries(resultFields.map((field) => [field, nativeValue(raw[field], 'SINGLE_LINE_TEXT')]));
  return { app_id: appId, record_id: recordId, revision, creator_code: creator.value.code, payload, result };
}

function actorAllowed(loaded, entry, command) {
  const policy = entry.policy;
  requireBusiness(loaded.authentication.username === policy.executor_code, 'formula-executor-mismatch');
  requireBusiness(Array.isArray(policy.requester_codes) && policy.requester_codes.includes(command.creator_code) && command.creator_code !== policy.executor_code, 'formula-requester-role-required');
  requireBusiness(command.app_id === entry.binding.inbox_app_id && id(command.record_id), 'formula-command-binding-mismatch');
}

function referencesFor(command) {
  const payload = command.payload;
  requireBusiness(payload.action === 'formula.freeze' && payload.family === '' && payload.version === '' && payload.product === '' &&
    payload.composition.length <= 1 && payload.composition.every((row) => lineFields.every((field) => row[field] === '')),
  'formula-freeze-extraneous-input');
  requireBusiness(id(payload.draft_request_id) && payload.draft_request_id !== command.record_id && id(payload.formula_id) &&
    id(payload.formula_revision), 'formula-freeze-reference-invalid');
  return { draft_request_id: payload.draft_request_id, formula_id: payload.formula_id, formula_revision: payload.formula_revision };
}

function preparationFor(loaded, command) {
  const { payload } = command;
  requireBusiness(payload.action === 'formula.prepare' && ['draft_request_id', 'formula_id', 'formula_revision'].every((field) => payload[field] === ''), 'formula-draft-extraneous-input');
  requireBusiness(payload.version === '1', 'formula-native-first-version-required');
  requireBusiness(code(payload.product), 'formula-draft-product-required');
  const components = payload.composition.map((row) => {
    requireBusiness(code(row.material), 'formula-draft-material-required');
    const entry = { line_key: `L${row.row_id}`, material: row.material, phase: row.phase, role: row.role };
    if (row.role === '平衡') {
      requireBusiness(row.dosage === '', 'formula-balancer-dosage-must-be-empty');
      return entry;
    }
    return { ...entry, dosage: formatted(decimal(row.dosage, 3), 3) };
  });
  return validateInput({
    schema_version: '0.1',
    kind: 'source-business-preparation',
    system_id: 'formula_balance',
    contract_version: '0.1',
    fixture_id: `formula:${command.app_id}:${command.record_id}`,
    business_date: payload.business_date,
    payload: { formulas: [{ family: payload.family, version: 1, product: payload.product, components }] },
  }, loaded.model);
}

function freezeInput(loaded, command, formulaKey, payload) {
  return validateInput({
    schema_version: '0.1',
    kind: 'source-business-command',
    system_id: 'formula_balance',
    contract_version: '0.1',
    action_id: 'formula.balance',
    source_key: formulaKey,
    occurrence_key: `formula:${command.app_id}:${command.record_id}`,
    business_date: command.payload.business_date,
    payload,
  }, loaded.model);
}

function identityFor(loaded, entry, command, input, ownership) {
  const scope_sha = digest(loaded.scope);
  const semantic = {
    protocol,
    scope_sha,
    input,
    authority: {
      initiator_code: command.creator_code,
      executor_code: entry.policy.executor_code,
      command: { app_id: command.app_id, record_id: command.record_id, submitted_revision: '1' },
      command_payload_sha: digest(command.payload),
      policy_sha: digest(entry.policy),
      ownership,
    },
  };
  return { scope_sha, semantic, semantic_sha: digest(semantic), operation_key: operationKey(loaded.scope, command.app_id, command.record_id) };
}

function draftOwnership(loaded, command, formulaKey) {
  return { formula_key: formulaKey, creator_code: command.creator_code, draft_operation_key: operationKey(loaded.scope, command.app_id, command.record_id) };
}

function expectedDraft(loaded, input) {
  return decisionFor(loaded.domain, input, { roles: { formulas: [] } }).changes[0];
}

function draftSource(change, id, revision) {
  return { roles: { formulas: [{ id, revision, record: change.record }] } };
}

function checkDraftBalance(loaded, command, input, draft) {
  const freeze = freezeInput(loaded, command, draft.key, input.payload.formulas[0]);
  const plan = decisionFor(loaded.domain, freeze, draftSource(draft, '1', '1'));
  requireBusiness(plan.kind === 'planned', plan.code ?? 'formula-draft-balance-refused');
}

export function validateReceipt(loaded, entry, receipt, command) {
  const data = receipt?.record;
  requireBusiness(command && data && receipt.revision === '1' && data.entry_kind === 'operation', 'formula-receipt-invalid');
  actorAllowed(loaded, entry, command);
  let semantic;
  let effects;
  try {
    semantic = JSON.parse(data.semantic_json);
    effects = JSON.parse(data.effects_json);
  } catch {
    requireBusiness(false, 'formula-receipt-json-invalid');
  }
  members(semantic, ['protocol', 'scope_sha', 'input', 'authority'], 'formula-receipt-semantic-invalid');
  members(semantic.authority, ['initiator_code', 'executor_code', 'command', 'command_payload_sha', 'policy_sha', 'ownership'], 'formula-receipt-authority-invalid');
  const ownership = semantic.authority.ownership;
  let input;
  let plan;
  let expectedOwnership;
  if (command.payload.action === 'formula.prepare') {
    input = preparationFor(loaded, command);
    const draft = expectedDraft(loaded, input);
    checkDraftBalance(loaded, command, input, draft);
    plan = { kind: 'planned', changes: [draft] };
    expectedOwnership = draftOwnership(loaded, command, draft.key);
  } else {
    const refs = referencesFor(command);
    requireBusiness(ownership && code(ownership.formula_key) && refs.formula_revision === '1', 'formula-receipt-ownership-invalid');
    input = freezeInput(loaded, command, ownership.formula_key, semantic.input?.payload);
    const draft = expectedDraft(loaded, { kind: 'source-business-preparation', payload: { formulas: [input.payload] } });
    plan = decisionFor(loaded.domain, input, draftSource(draft, refs.formula_id, refs.formula_revision));
    requireBusiness(plan.kind === 'planned', plan.code ?? 'formula-receipt-freeze-refused');
    expectedOwnership = {
      formula_key: draft.key,
      creator_code: command.creator_code,
      draft_operation_key: operationKey(loaded.scope, command.app_id, refs.draft_request_id),
      ...refs,
    };
  }
  const identity = identityFor(loaded, entry, command, input, expectedOwnership);
  requireBusiness(data.record_key === identity.operation_key && data.actor_code === entry.policy.executor_code &&
    data.scope_json === canonical(loaded.scope) && data.blueprint_sha === loaded.sourceHashes[loaded.sourcePaths.blueprint] &&
    sha(data.implementation_sha) && sha(data.prestate_sha) && id(data.generation) &&
    (data.previous_generation === '0' || id(data.previous_generation)) &&
    BigInt(data.generation) === BigInt(data.previous_generation) + 1n &&
    data.semantic_sha === identity.semantic_sha && data.semantic_json === canonical(identity.semantic) &&
    data.effects_sha === digest(plan.changes) && data.effects_json === canonical(plan.changes),
  'formula-receipt-integrity');
  return { semantic, effects, identity };
}

export const refusalMessages = Object.freeze({
  'formula-family-already-exists': '未生成草稿：配方族已存在。请使用新的配方族编号。',
  'formula-draft-already-frozen': '未重新冻结：该草稿已经冻结。请返回草稿申请查看配方结果。',
});
const refusalPlan = (code) => ({ kind: 'request-refused', code, changes: [] });

export async function authorizeCommand(client, loaded, entry, command, before, { allowRefusal = false } = {}) {
  actorAllowed(loaded, entry, command);
  requireBusiness(command.revision === '1' && resultFields.every((field) => command.result[field] === ''), 'formula-command-not-pristine');
  const wanted = [entry.policy.executor_code, command.creator_code].sort();
  const users = await client('users', { codes: wanted });
  requireBusiness(Array.isArray(users?.users) && users.users.length === wanted.length &&
    same(users.users.map((user) => user.code).sort(), wanted) && users.users.every((user) => user.valid === true),
  'formula-command-actor-inactive');
  businessDate(command.payload.business_date);
  let input;
  let ownership;
  if (command.payload.action === 'formula.prepare') {
    input = preparationFor(loaded, command);
    const [formula] = input.payload.formulas;
    const draft = expectedDraft(loaded, input);
    checkDraftBalance(loaded, command, input, draft);
    ownership = draftOwnership(loaded, command, draft.key);
    if (before.roles.formulas.some(({ record }) => record.family === formula.family)) {
      requireBusiness(allowRefusal, 'formula-family-already-exists');
      return { identity: identityFor(loaded, entry, command, input, ownership), plan: refusalPlan('formula-family-already-exists') };
    }
  } else {
    const refs = referencesFor(command);
    const original = await readCommand(client, entry, refs.draft_request_id);
    requireBusiness(original.creator_code === command.creator_code && original.payload.action === 'formula.prepare' && original.revision === '2', 'formula-draft-owner-required');
    const key = operationKey(loaded.scope, original.app_id, original.record_id);
    const receipt = await readAudit(client, loaded, key);
    const proof = validateReceipt(loaded, entry, receipt, original);
    requireBusiness(before.guard && BigInt(before.guard.record.generation) >= BigInt(receipt.record.generation), 'formula-draft-guard-mismatch');
    requireBusiness(same(original.result, commandResult(loaded, proof.identity)), 'formula-draft-result-mismatch');
    const originalDraft = proof.effects[0];
    const current = before.roles.formulas.find(({ record }) => record.record_key === originalDraft.key);
    requireBusiness(refs.formula_revision === '1' && current?.id === refs.formula_id, 'formula-stale-or-changed-draft');
    input = freezeInput(loaded, command, originalDraft.key, proof.semantic.input.payload.formulas[0]);
    ownership = { ...proof.semantic.authority.ownership, ...refs };
    if (allowRefusal && current.revision === '2' && current.record.state === '已冻结') {
      return { identity: identityFor(loaded, entry, command, input, ownership), plan: refusalPlan('formula-draft-already-frozen') };
    }
    requireBusiness(current.revision === refs.formula_revision && same(current.record, originalDraft.record), 'formula-stale-or-changed-draft');
  }
  const plan = decisionFor(loaded.domain, input, before);
  requireBusiness(plan.kind === 'planned', plan.code ?? 'formula-command-refused');
  return { identity: identityFor(loaded, entry, command, input, ownership), plan };
}

export function commandResult(loaded, identity, refusalCode) {
  if (refusalCode !== undefined) {
    requireBusiness(Object.hasOwn(refusalMessages, refusalCode), 'formula-refusal-code');
    return { result_status: refusalMessages[refusalCode], result_operation_key: identity.operation_key, result_formula_key: '', result_link: '' };
  }
  const { input, authority } = identity.semantic;
  const { formula_key: key, formula_id: formulaId } = authority.ownership;
  const app = loaded.scope.apps.find(({ id }) => id === 'formulas').app_id;
  const base = `${loaded.scope.origin}/k/${app}/`;
  const link = input.kind === 'source-business-preparation'
    ? `${base}?query=${encodeURIComponent(`record_key = "${key}"`)}`
    : `${base}show#record=${formulaId}`;
  return { result_status: '已完成', result_operation_key: identity.operation_key, result_formula_key: key, result_link: link };
}

export function nativeCommitRequest(loaded, entry, before, plan, receipt, identity, command) {
  requireBusiness(command.app_id === entry.binding.inbox_app_id && command.revision === '1', 'formula-command-binding-mismatch');
  const refusing = plan.kind === 'request-refused';
  requireBusiness(refusing ? receipt === null && same(plan.changes, []) : plan.kind === 'planned' && !!receipt, 'formula-commit-plan');
  const request = refusing ? { requests: [] } : commitRequest(loaded.scope, loaded.model, before, plan, receipt);
  const record = Object.fromEntries(Object.entries(commandResult(loaded, identity, plan.code)).map(([key, value]) => [key, { value }]));
  request.requests.push({
    method: 'PUT',
    api: '/k/v1/records.json',
    payload: { app: command.app_id, records: [{ id: command.record_id, revision: '1', record }] },
  });
  requireBusiness(request.requests.length <= 20 && Buffer.byteLength(canonical(request)) <= 1048576, 'atomic-request-limit');
  return request;
}

export function nativeResponseMapping(response, request, loaded, before, command) {
  members(response, ['results'], 'formula-command-bulk-response');
  requireBusiness(Array.isArray(response.results) && response.results.length === request.requests.length, 'formula-command-bulk-response');
  requireBusiness(same(response.results.at(-1), { records: [{ id: command.record_id, revision: '2' }] }), 'formula-command-bulk-result');
  if (request.requests.length === 1) return null;
  return responseMapping({ results: response.results.slice(0, -1) }, { requests: request.requests.slice(0, -1) }, loaded.scope, before);
}

export function verifyCommandResult(loaded, identity, before, after, refusalCode) {
  requireBusiness(before.revision === '1' && after.revision === '2' && before.app_id === after.app_id &&
    before.record_id === after.record_id && before.creator_code === after.creator_code &&
    same(before.payload, after.payload) && same(after.result, commandResult(loaded, identity, refusalCode)), 'formula-command-result-readback');
  return true;
}
