import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { canonical, digest, requireBusiness, decimal, formatted, businessDate } from '../source-business/pure.mjs';
import { decisionFor, commitRequest, responseMapping } from '../source-business/transaction.mjs';
import { readAudit } from '../source-business/runtime.mjs';

const schema = JSON.parse(readFileSync(new URL('../../plugins/kintone-env-steward/skills/kintone-env-steward/references/rfq-entry-evidence.schema.json', import.meta.url)));
const validateSemantic = new Ajv2020({ strict: true, allErrors: true }).compile({ ...schema, oneOf: undefined, $ref: '#/$defs/semantic' });
export const protocol = 'rfq-native-command/0.2';
export const lineFields = ['product_name', 'product_model', 'product_line', 'requested_brand', 'unit', 'quantity'];
export const feedbackFields = ['feedback_date', 'material_code', 'supplier_name', 'contact_name', 'contact_phone', 'manufacturer_model', 'confirmed_brand', 'procurement_note', 'moq', 'lead_days', 'purchase_price', 'sales_price'];
export const requestFields = ['action', 'rfq_key', 'quote_key', 'input_version', 'input_digest', 'quote_version', 'title', 'requested_date', 'dispatch_date', ...feedbackFields, 'lines'];
export const resultFields = ['result_status', 'result_operation_key', 'result_rfq_key', 'result_quote_key', 'result_link'];
const same = (a, b) => canonical(a) === canonical(b);
const members = (value, keys, code) => requireBusiness(value && typeof value === 'object' && !Array.isArray(value) && same(Object.keys(value).sort(), [...keys].sort()), code);
const id = (value) => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
const text = (value) => typeof value === 'string' && /\S/.test(value) && value.length <= 255 && !/[\r\n]/.test(value);
const scalarTypes = (field) => field === 'action' ? ['DROP_DOWN'] : ['requested_date', 'dispatch_date', 'feedback_date'].includes(field) ? ['DATE'] : ['SINGLE_LINE_TEXT'];
function nativeValue(field, entry) {
  members(entry, ['type', 'value'], 'command-field-shape');
  requireBusiness(scalarTypes(field).includes(entry.type), 'command-field-type');
  const value = entry.value === null && ['DATE', 'DROP_DOWN'].includes(entry.type) ? '' : entry.value;
  requireBusiness(typeof value === 'string' && value.length <= 1024 && !/[\r\n]/.test(value), 'command-field-value');
  return value;
}
export function operationKey(scope, appId, recordId) {
  requireBusiness(id(appId) && id(recordId), 'command-identity-invalid');
  return digest({ protocol, scope_sha: digest(scope), command_app_id: appId, command_record_id: recordId });
}
export async function readCommand(client, entry, recordId) {
  requireBusiness(id(recordId), 'command-identity-invalid');
  const appId = entry.binding.inbox_app_id, creatorField = entry.binding.creator_field;
  const fields = [...requestFields, ...resultFields, creatorField, '$id', '$revision'];
  const response = await client('records', { app: appId, query: `$id = "${recordId}" limit 2`, fields, totalCount: true });
  members(response, ['records', 'totalCount'], 'command-response-shape');
  requireBusiness(response.totalCount === '1' && Array.isArray(response.records) && response.records.length === 1, 'command-not-found');
  const raw = response.records[0]; members(raw, fields, 'command-field-membership');
  requireBusiness(raw.$id?.type === '__ID__' && raw.$id.value === recordId && raw.$revision?.type === '__REVISION__' && id(raw.$revision.value), 'command-native-identity');
  const creator = raw[creatorField]; members(creator, ['type', 'value'], 'command-creator-shape');
  requireBusiness(creator.type === 'CREATOR' && creator.value && text(creator.value.code) && Object.keys(creator.value).every((key) => ['code', 'name'].includes(key)), 'command-creator-invalid');
  const payload = Object.fromEntries(requestFields.filter((f) => f !== 'lines').map((f) => [f, nativeValue(f, raw[f])]));
  const table = raw.lines; members(table, ['type', 'value'], 'command-lines-shape');
  requireBusiness(table.type === 'SUBTABLE' && Array.isArray(table.value) && table.value.length <= 10, 'command-lines-invalid');
  const rowIds = new Set();
  payload.lines = table.value.map((row) => {
    members(row, ['id', 'value'], 'command-row-shape'); members(row.value, lineFields, 'command-line-membership');
    requireBusiness(id(row.id) && !rowIds.has(row.id), 'command-row-identity'); rowIds.add(row.id);
    return Object.fromEntries(lineFields.map((f) => [f, nativeValue(f, row.value[f])]));
  });
  const result = Object.fromEntries(resultFields.map((f) => [f, nativeValue(f, raw[f])]));
  return { app_id: appId, record_id: recordId, revision: raw.$revision.value, creator_code: creator.value.code, payload, result };
}
function payloadFor(command, policy) {
  const p = command.payload, create = p.action === 'rfq.create', dispatch = p.action === 'rfq.dispatch';
  requireBusiness(['rfq.create', 'rfq.dispatch', 'quote.feedback'].includes(p.action), 'unsupported-native-command');
  const allowed = new Set(create ? ['action', 'title', 'requested_date', 'lines'] : dispatch ? ['action', 'rfq_key', 'input_version', 'input_digest', 'dispatch_date'] : ['action', 'rfq_key', 'quote_key', 'input_version', 'input_digest', 'quote_version', ...feedbackFields]);
  for (const field of requestFields) if (!allowed.has(field)) requireBusiness(field === 'lines' ? p.lines.every((row) => Object.values(row).every((v) => v === '')) : p[field] === '', 'extraneous-command-input');
  if (create) {
    requireBusiness(text(p.title) && p.lines.length > 0, 'rfq-create-required'); businessDate(p.requested_date);
    const items = p.lines.map((row, index) => {
      requireBusiness(lineFields.every((f) => text(row[f])), 'rfq-create-line-required');
      const quantity = decimal(row.quantity, 3); requireBusiness(quantity > 0n && quantity <= 999999999999n, 'rfq-positive-quantity-required');
      return { line_key: `L${index + 1}`, ...row, quantity: formatted(quantity, 3), buyer_label: policy.operator_code };
    });
    return { title: p.title, requested_date: p.requested_date, items };
  }
  requireBusiness(/^rfqc:[1-9][0-9]*:[1-9][0-9]*$/.test(p.rfq_key) && p.input_version === '1' && /^[a-f0-9]{64}$/.test(p.input_digest), 'command-rfq-reference-invalid');
  if (dispatch) { businessDate(p.dispatch_date); return { input_version: p.input_version, input_digest: p.input_digest, dispatch_date: p.dispatch_date }; }
  requireBusiness(/^[a-f0-9]{64}$/.test(p.quote_key) && p.quote_version === '1', 'command-quote-reference-invalid');
  const output = Object.fromEntries(feedbackFields.map((f) => [f, p[f]]));
  for (const f of feedbackFields) requireBusiness(text(p[f]), 'quote-feedback-required');
  businessDate(output.feedback_date);
  for (const [f, scale] of [['moq', 3], ['lead_days', 0], ['purchase_price', 2], ['sales_price', 2]]) output[f] = formatted(decimal(output[f], scale), scale);
  return { ...output, rfq_key: p.rfq_key, source_input_version: p.input_version, source_input_digest: p.input_digest, quote_version: p.quote_version };
}
function nativeIdentity(loaded, entry, command, input, ownership) {
  const scope_sha = digest(loaded.scope), commandRef = { app_id: command.app_id, record_id: command.record_id, submitted_revision: '1' };
  const authority = { protocol, initiator_code: command.creator_code, executor_code: loaded.authentication.username, command: commandRef, command_payload_sha: digest(command.payload), policy_sha: digest(entry.policy), policy_version: entry.policy.policy_version, ownership };
  const semantic = { protocol, scope_sha, input, authority };
  return { scope_sha, semantic, semantic_sha: digest(semantic), operation_key: operationKey(loaded.scope, command.app_id, command.record_id) };
}
export function validateReceipt(loaded, entry, receipt, command) {
  requireBusiness(receipt?.revision === '1' && receipt.record.entry_kind === 'operation', 'native-receipt-invalid');
  const r = receipt.record; let semantic, effects;
  try { semantic = JSON.parse(r.semantic_json); effects = JSON.parse(r.effects_json); } catch { requireBusiness(false, 'native-receipt-json-invalid'); }
  requireBusiness(validateSemantic(semantic) && r.semantic_json === canonical(semantic) && r.effects_json === canonical(effects), 'native-receipt-contract');
  members(semantic, ['protocol', 'scope_sha', 'input', 'authority'], 'native-semantic-shape');
  const a = semantic.authority;
  members(a, ['protocol', 'initiator_code', 'executor_code', 'command', 'command_payload_sha', 'policy_sha', 'policy_version', 'ownership'], 'native-authority-shape');
  members(a.command, ['app_id', 'record_id', 'submitted_revision'], 'native-command-reference-shape');
  members(a.ownership, ['rfq_key', 'requester_code', 'line_owners', 'creation_operation_key'], 'native-ownership-shape');
  members(semantic.input, ['action_id', 'source_key', 'payload'], 'native-input-shape');
  requireBusiness(semantic.protocol === protocol && a.protocol === protocol && semantic.scope_sha === digest(loaded.scope) && r.scope_json === canonical(loaded.scope) && r.blueprint_sha === loaded.sourceHashes[loaded.sourcePaths.blueprint] && r.semantic_sha === digest(semantic) && r.effects_sha === digest(effects) && Array.isArray(effects) && effects.length > 0, 'native-receipt-integrity');
  requireBusiness(/^[1-9][0-9]*$/.test(r.generation) && /^(0|[1-9][0-9]*)$/.test(r.previous_generation) && BigInt(r.generation) === BigInt(r.previous_generation) + 1n, 'native-receipt-generation');
  requireBusiness(r.record_key === operationKey(loaded.scope, a.command.app_id, a.command.record_id) && a.command.app_id === entry.binding.inbox_app_id && a.command.submitted_revision === '1' && r.actor_code === a.executor_code && a.executor_code === entry.policy.executor_code && a.policy_sha === digest(entry.policy) && a.policy_version === entry.policy.policy_version, 'native-receipt-authority');
  requireBusiness(Array.isArray(a.ownership.line_owners) && a.ownership.line_owners.length > 0 && a.ownership.line_owners.every((owner) => { members(owner, ['line_key', 'buyer_code'], 'native-line-owner-shape'); return text(owner.line_key) && owner.buyer_code === entry.policy.operator_code; }), 'native-line-owners-invalid');
  if (command) requireBusiness(a.command.app_id === command.app_id && a.command.record_id === command.record_id && a.initiator_code === command.creator_code && a.command_payload_sha === digest(command.payload) && semantic.input.action_id === command.payload.action, 'operation-semantic-conflict');
  return { semantic, effects };
}
async function ownershipFor(client, loaded, entry, command, before) {
  const key = command.payload.rfq_key, match = /^rfqc:([1-9][0-9]*):([1-9][0-9]*)$/.exec(key);
  requireBusiness(match && match[1] === entry.binding.inbox_app_id, 'unowned-rfq');
  const createKey = operationKey(loaded.scope, match[1], match[2]), receipt = await readAudit(client, loaded, createKey);
  requireBusiness(before.guard && receipt && BigInt(before.guard.record.generation) >= BigInt(receipt.record.generation), 'ownership-guard-mismatch');
  const originalCommand = await readCommand(client, entry, match[2]);
  const { semantic, effects } = validateReceipt(loaded, entry, receipt, originalCommand), authority = semantic.authority;
  const originalIdentity = { semantic, operation_key: createKey };
  verifyCommandResult(loaded, originalIdentity, { ...originalCommand, revision: '1' }, originalCommand);
  const originalPayload = payloadFor(originalCommand, entry.policy);
  requireBusiness(same(originalPayload, semantic.input.payload), 'rfq-creation-command-mismatch');
  requireBusiness(semantic.input.action_id === 'rfq.create' && semantic.input.source_key === key && authority.ownership.rfq_key === key && authority.ownership.creation_operation_key === createKey && authority.ownership.requester_code === authority.initiator_code && entry.policy.requester_codes.includes(authority.initiator_code), 'rfq-creation-authority-invalid');
  requireBusiness(effects.length === 1 && effects[0].kind === 'create' && effects[0].role === 'rfq' && effects[0].key === key, 'rfq-creation-effect-invalid');
  const createdPlan = decisionFor(loaded.domain, { kind: 'source-business-preparation', payload: { rfqs: [{ record_key: key, ...originalPayload }] } }, { roles: { rfq: [], quote: [] } });
  requireBusiness(same(createdPlan.changes, effects), 'rfq-creation-effect-mismatch');
  const original = effects[0].record, current = before.roles.rfq.find((r) => r.record.record_key === key)?.record;
  requireBusiness(current && ['record_key', 'title', 'requested_date', 'input_version', 'input_digest'].every((f) => current[f] === original[f]) && same(current.items.map((row) => Object.fromEntries(['line_key', ...lineFields, 'buyer_label'].map((f) => [f, row[f]]))), original.items.map((row) => Object.fromEntries(['line_key', ...lineFields, 'buyer_label'].map((f) => [f, row[f]])))), 'rfq-owned-input-drift');
  requireBusiness(same(authority.ownership.line_owners, original.items.map((row) => ({ line_key: row.line_key, buyer_code: row.buyer_label }))), 'rfq-owned-lines-drift');
  return authority.ownership;
}
export async function authorizeCommand(client, loaded, entry, command, before) {
  requireBusiness(command.revision === '1' && Object.values(command.result).every((v) => v === ''), 'command-not-pristine');
  const policy = entry.policy, payload = payloadFor(command, policy), action = command.payload.action, creator = command.creator_code;
  const users = await client('users', { codes: [...new Set([loaded.authentication.username, creator, policy.operator_code])] });
  const wanted = [...new Set([loaded.authentication.username, creator, policy.operator_code])].sort();
  requireBusiness(Array.isArray(users.users) && same(users.users.map((u) => u.code).sort(), wanted) && users.users.every((u) => u.valid === true), 'native-actor-inactive');
  requireBusiness(loaded.authentication.username === policy.executor_code, 'native-executor-mismatch');
  let ownership, input, plan;
  if (action === 'rfq.create') {
    requireBusiness(policy.requester_codes.includes(creator), 'requester-role-required');
    const key = `rfqc:${command.app_id}:${command.record_id}`; requireBusiness(key.length <= 64, 'rfq-key-too-long');
    ownership = { rfq_key: key, requester_code: creator, line_owners: payload.items.map((row) => ({ line_key: row.line_key, buyer_code: policy.operator_code })), creation_operation_key: operationKey(loaded.scope, command.app_id, command.record_id) };
    input = { action_id: action, source_key: key, payload };
    plan = decisionFor(loaded.domain, { kind: 'source-business-preparation', payload: { rfqs: [{ record_key: key, ...payload }] } }, before);
  } else {
    ownership = await ownershipFor(client, loaded, entry, command, before);
    if (action === 'rfq.dispatch') requireBusiness(policy.requester_codes.includes(creator) && ownership.requester_code === creator, 'rfq-owner-required');
    else {
      const quote = before.roles.quote.find((q) => q.record.record_key === command.payload.quote_key)?.record;
      requireBusiness(quote && quote.rfq_key === ownership.rfq_key, 'quote-owned-reference-invalid');
      const owner = ownership.line_owners.find((line) => line.line_key === quote.line_key);
      requireBusiness(creator === policy.operator_code && owner?.buyer_code === creator, 'assigned-operator-required');
      payload.line_key = quote.line_key;
    }
    input = { action_id: action, source_key: action === 'rfq.dispatch' ? command.payload.rfq_key : command.payload.quote_key, payload };
    plan = decisionFor(loaded.domain, { kind: 'source-business-command', ...input }, before);
  }
  requireBusiness(plan.kind === 'planned', plan.code ?? 'native-command-refused');
  return { identity: nativeIdentity(loaded, entry, command, input, ownership), plan };
}
export function commandResult(loaded, identity) {
  const input = identity.semantic.input, key = identity.semantic.authority.ownership.rfq_key;
  const quoteKey = input.action_id === 'quote.feedback' ? input.source_key : '';
  const app = loaded.scope.apps.find((a) => a.id === (quoteKey ? 'quote' : 'rfq')).app_id;
  const query = encodeURIComponent(`record_key = "${quoteKey || key}"`);
  return { result_status: '已完成', result_operation_key: identity.operation_key, result_rfq_key: key, result_quote_key: quoteKey, result_link: `${loaded.scope.origin}/k/${app}/?query=${query}` };
}
export function nativeCommitRequest(loaded, entry, before, plan, receipt, identity, command) {
  const request = commitRequest(loaded.scope, loaded.model, before, plan, receipt);
  request.requests.push({ method: 'PUT', api: '/k/v1/records.json', payload: { app: entry.binding.inbox_app_id, records: [{ id: command.record_id, revision: '1', record: Object.fromEntries(Object.entries(commandResult(loaded, identity)).map(([k, v]) => [k, { value: v }])) }] } });
  requireBusiness(request.requests.length <= 20 && Buffer.byteLength(canonical(request)) <= 1048576, 'atomic-request-limit');
  return request;
}
export function nativeResponseMapping(response, request, loaded, before, command) {
  requireBusiness(response && Array.isArray(response.results) && response.results.length === request.requests.length && same(Object.keys(response), ['results']), 'invalid-native-bulk-response');
  const last = response.results.at(-1); requireBusiness(same(last, { records: [{ id: command.record_id, revision: '2' }] }), 'command-response-mismatch');
  return responseMapping({ results: response.results.slice(0, -1) }, { requests: request.requests.slice(0, -1) }, loaded.scope, before);
}
export function verifyCommandResult(loaded, identity, before, after) {
  requireBusiness(after.revision === '2' && before.app_id === after.app_id && before.record_id === after.record_id && before.creator_code === after.creator_code && same(before.payload, after.payload) && same(after.result, commandResult(loaded, identity)), 'command-result-readback-mismatch');
  return true;
}
