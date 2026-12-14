import { canonical, digest, requireBusiness, uniqueValues, freezeDeep } from './pure.mjs';
import { auditApp } from './model.mjs';
import { normalizeRecord, encodeRecord } from './native.mjs';
import { observationDigest } from './evidence.mjs';

const identity = (value) => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
const same = (a, b) => canonical(a) === canonical(b);
const appId = (scope, role) => scope.apps.find((app) => app.id === role)?.app_id;
const nextGeneration = (before) => { const next = BigInt(before.guard?.record.generation ?? '0') + 1n; requireBusiness(next <= 999999999999n, 'guard-generation-exhausted'); return String(next); };
const recordAt = (before, role, key) => before.roles[role]?.find((entity) => entity.record.record_key === key);
export function semanticIdentity(scope, input) {
  const scope_sha = digest(scope), semantic = { scope_sha, input: structuredClone(input) };
  const occurrence = input.kind === 'source-business-preparation' ? { kind: input.kind, fixture: input.fixture_id } : { kind: input.kind, contract: input.contract_version, action: input.action_id, source: input.source_key, occurrence: input.occurrence_key };
  return { scope_sha, semantic, semantic_sha: digest(semantic), operation_key: digest({ scope_sha, occurrence }) };
}
export function decisionFor(domain, input, before) {
  const prepared = input.kind === 'source-business-preparation';
  const result = prepared ? { kind: 'planned', changes: domain.prepare(structuredClone(input.payload)) } : domain.plan(freezeDeep(structuredClone(input)), freezeDeep(structuredClone(before.roles)));
  requireBusiness(result && ['planned', 'refused'].includes(result.kind) && Array.isArray(result.changes), 'invalid-domain-decision');
  if (result.kind === 'refused') { requireBusiness(result.changes.length === 0 && typeof result.code === 'string', 'invalid-refusal'); return result; }
  const action = domain.definition.actions.find((entry) => entry.id === input.action_id);
  requireBusiness(result.changes.length > 0 && result.changes.length <= (prepared ? 80 : action.maximum_changes), 'action-effect-limit');
  const normalized = result.changes.map((change) => {
    requireBusiness(change && ['create', 'update'].includes(change.kind) && typeof change.key === 'string', 'invalid-domain-change');
    const allowed = change.kind === 'create' ? ['kind', 'role', 'key', 'record'] : ['kind', 'role', 'key', 'record', 'id', 'revision'];
    requireBusiness(Object.keys(change).length === allowed.length && allowed.every((key) => Object.hasOwn(change, key)), 'invalid-change-membership');
    const app = domain.definition.apps.find((entry) => entry.id === change.role);
    requireBusiness(app && (prepared || action.write_roles.includes(change.role)), 'unowned-app-write');
    if (change.kind === 'create') {
      requireBusiness((prepared || action.create_roles.includes(change.role)) && !recordAt(before, change.role, change.key), 'existing-or-unowned-create');
      const record = normalizeRecord(app, change.record);
      requireBusiness(record.record_key === change.key, 'created-key-mismatch');
      requireBusiness(prepared || Object.keys(record).filter((field) => field !== 'record_key').every((field) => action.write_fields[change.role].includes(field)), 'unowned-field-write');
      return { kind: 'create', role: change.role, key: change.key, record };
    }
    requireBusiness(!prepared && identity(change.id) && identity(change.revision), 'invalid-update-identity');
    const prior = recordAt(before, change.role, change.key);
    requireBusiness(prior?.id === change.id && prior.revision === change.revision, 'update-precondition-mismatch');
    const record = normalizeRecord(app, change.record, { partial: true });
    requireBusiness(Object.keys(record).length > 0 && Object.keys(record).every((field) => action.write_fields[change.role].includes(field)), 'unowned-field-write');
    return { kind: 'update', role: change.role, key: change.key, id: change.id, revision: change.revision, record };
  });
  uniqueValues(normalized.map((change) => `${change.role}/${change.key}`), 'multiple-effects-on-record');
  return { kind: 'planned', changes: normalized };
}
export function guardRecord(scope, before) {
  if (before.guard) return { ...before.guard.record, generation: nextGeneration(before) };
  return normalizeRecord(auditApp(), { record_key: 'guard', entry_kind: 'guard', generation: nextGeneration(before), scope_json: canonical(scope) });
}
export function expectedReceipt(loaded, identityValue, before, plan, createdAt, actorCode, implementationSha) {
  return normalizeRecord(auditApp(), {
    record_key: identityValue.operation_key, entry_kind: 'operation', generation: nextGeneration(before), previous_generation: before.guard?.record.generation ?? '0',
    semantic_sha: identityValue.semantic_sha, blueprint_sha: loaded.sourceHashes[loaded.sourcePaths.blueprint], implementation_sha: implementationSha,
    prestate_sha: observationDigest(before), effects_sha: digest(plan.changes), actor_code: actorCode,
    semantic_json: canonical(identityValue.semantic), effects_json: canonical(plan.changes), scope_json: canonical(loaded.scope),
    occurred_at: createdAt.replace(/:[0-9]{2}(?:\.[0-9]{3})?Z$/, ':00Z'),
  });
}
export function commitRequest(scope, model, before, plan, receipt) {
  const requests = [];
  for (const app of model.apps) {
    const changes = plan.changes.filter((change) => change.role === app.id);
    const creates = changes.filter((change) => change.kind === 'create'), updates = changes.filter((change) => change.kind === 'update');
    if (creates.length) requests.push({ method: 'POST', api: '/k/v1/records.json', payload: { app: appId(scope, app.id), records: creates.map((change) => encodeRecord(app, change.record)) } });
    if (updates.length) requests.push({ method: 'PUT', api: '/k/v1/records.json', payload: { app: appId(scope, app.id), records: updates.map((change) => ({ id: change.id, revision: change.revision, record: encodeRecord(app, change.record, recordAt(before, app.id, change.key)) })) } });
  }
  const audit = auditApp(), guard = guardRecord(scope, before), auditId = appId(scope, audit.id);
  if (before.guard) {
    requests.push({ method: 'PUT', api: '/k/v1/records.json', payload: { app: auditId, records: [{ id: before.guard.id, revision: before.guard.revision, record: encodeRecord(audit, { generation: guard.generation }, before.guard) }] } });
    requests.push({ method: 'POST', api: '/k/v1/records.json', payload: { app: auditId, records: [encodeRecord(audit, receipt)] } });
  } else requests.push({ method: 'POST', api: '/k/v1/records.json', payload: { app: auditId, records: [encodeRecord(audit, guard), encodeRecord(audit, receipt)] } });
  requireBusiness(requests.length <= 20 && requests.every((request) => request.payload.records.length <= 100), 'atomic-request-limit');
  const result = { requests }; requireBusiness(Buffer.byteLength(canonical(result)) <= 1048576, 'atomic-payload-limit'); return result;
}
function members(value, fields, code) { requireBusiness(value && typeof value === 'object' && !Array.isArray(value) && same(Object.keys(value).sort(), [...fields].sort()), code); }
export function responseMapping(response, request, scope, before) {
  members(response, ['results'], 'invalid-bulk-response');
  requireBusiness(Array.isArray(response.results) && response.results.length === request.requests.length, 'invalid-bulk-result-count');
  const mapping = {};
  for (let index = 0; index < request.requests.length; index++) {
    const step = request.requests[index], result = response.results[index], role = scope.apps.find((app) => app.app_id === step.payload.app)?.id;
    requireBusiness(role, 'response-app-mismatch');
    mapping[role] ??= {};
    if (step.method === 'POST') {
      members(result, ['ids', 'revisions'], 'invalid-create-response');
      requireBusiness(Array.isArray(result.ids) && Array.isArray(result.revisions) && result.ids.length === step.payload.records.length && result.revisions.length === result.ids.length, 'invalid-create-result-count');
      uniqueValues(result.ids, 'duplicate-created-id');
      result.ids.forEach((id, position) => {
        requireBusiness(identity(id) && result.revisions[position] === '1' && !(before.roles[role] ?? []).some((entity) => entity.id === id) && !(role === 'operation_audit' && before.guard?.id === id), 'invalid-created-identity');
        const key = step.payload.records[position].record_key?.value; requireBusiness(key && !Object.hasOwn(mapping[role], key), 'duplicate-returned-key');
        mapping[role][key] = { id, revision: result.revisions[position] };
      });
    } else {
      members(result, ['records'], 'invalid-update-response');
      requireBusiness(Array.isArray(result.records) && result.records.length === step.payload.records.length, 'invalid-update-result-count');
      result.records.forEach((entry, position) => {
        members(entry, ['id', 'revision'], 'invalid-update-response-record');
        const wanted = step.payload.records[position];
        requireBusiness(entry.id === wanted.id && identity(entry.revision) && BigInt(entry.revision) === BigInt(wanted.revision) + 1n, 'updated-identity-or-revision-mismatch');
        const key = role === 'operation_audit' ? 'guard' : before.roles[role].find((entity) => entity.id === wanted.id)?.record.record_key;
        requireBusiness(key && !Object.hasOwn(mapping[role], key), 'duplicate-returned-key'); mapping[role][key] = { id: entry.id, revision: entry.revision };
      });
    }
  }
  return mapping;
}
function verifyTableIds(app, prior, actual, desired) {
  for (const field of app.fields.filter((entry) => entry.type === 'SUBTABLE')) {
    const oldIds = prior?.table_ids[field.code] ?? {}, newIds = actual.table_ids[field.code], rows = desired[field.code];
    requireBusiness(rows.every((row) => Object.hasOwn(newIds, row.line_key)), 'missing-observed-line');
    for (const row of rows) {
      if (Object.hasOwn(oldIds, row.line_key)) requireBusiness(newIds[row.line_key] === oldIds[row.line_key], 'retained-native-line-changed');
      else requireBusiness(!Object.values(oldIds).includes(newIds[row.line_key]), 'new-line-reused-old-identity');
    }
  }
}
export function verifyEffects(scope, model, before, after, plan, receipt, actualReceipt, returned = null) {
  const nativeReceipt = { ...receipt, occurred_at: receipt.occurred_at.replace(/:[0-9]{2}Z$/, ':00Z') };
  requireBusiness(after.guard && actualReceipt?.revision === '1' && same(actualReceipt.record, nativeReceipt), 'receipt-readback-mismatch');
  const guard = guardRecord(scope, before);
  requireBusiness(receipt.generation === guard.generation && receipt.previous_generation === (before.guard?.record.generation ?? '0'), 'receipt-generation-mismatch');
  requireBusiness(same(after.guard.record, guard) && (before.guard ? after.guard.id === before.guard.id && BigInt(after.guard.revision) === BigInt(before.guard.revision) + 1n : after.guard.revision === '1'), 'guard-readback-mismatch');
  if (returned) for (const [key, entity] of [['guard', after.guard], [receipt.record_key, actualReceipt]]) requireBusiness(same(returned.operation_audit?.[key], { id: entity.id, revision: entity.revision }), 'audit-response-readback-mismatch');
  for (const app of model.apps) {
    const expected = new Map(before.roles[app.id].map((entity) => [entity.record.record_key, { prior: entity, record: entity.record, changed: false }]));
    for (const change of plan.changes.filter((entry) => entry.role === app.id)) {
      if (change.kind === 'create') expected.set(change.key, { prior: null, record: change.record, changed: true });
      else { const prior = expected.get(change.key).prior; expected.set(change.key, { prior, record: { ...prior.record, ...change.record }, changed: true }); }
    }
    const observed = after.roles[app.id];
    requireBusiness(observed.length === expected.size, 'after-record-membership-mismatch');
    uniqueValues(observed.map((entity) => entity.record.record_key), 'after-record-membership-mismatch');
    uniqueValues(observed.map((entity) => entity.id), 'after-record-membership-mismatch');
    requireBusiness(same(observed.map((entity) => entity.record.record_key).sort(), [...expected.keys()].sort()), 'after-record-membership-mismatch');
    for (const actual of observed) {
      const wanted = expected.get(actual.record.record_key); requireBusiness(wanted && same(actual.record, wanted.record), 'after-record-value-mismatch');
      if (wanted.prior) requireBusiness(actual.id === wanted.prior.id && BigInt(actual.revision) === BigInt(wanted.prior.revision) + (wanted.changed ? 1n : 0n), 'after-record-revision-mismatch');
      else requireBusiness(actual.revision === '1', 'created-record-not-initial-revision');
      if (returned && wanted.changed) requireBusiness(same(returned[app.id]?.[actual.record.record_key], { id: actual.id, revision: actual.revision }), 'response-readback-mismatch');
      verifyTableIds(app, wanted.prior, actual, wanted.record);
    }
  }
  return true;
}
