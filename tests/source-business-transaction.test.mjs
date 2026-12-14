import test from 'node:test';
import assert from 'node:assert/strict';
import * as formula from '../tools/source-business/domains/formula-balance.mjs';
import { auditApp, validateDefinition } from '../tools/source-business/model.mjs';
import { normalizeRecord } from '../tools/source-business/native.mjs';
import { canonical, digest } from '../tools/source-business/pure.mjs';
import { observationDigest } from '../tools/source-business/evidence.mjs';
import { semanticIdentity, decisionFor, guardRecord, expectedReceipt, commitRequest, responseMapping, verifyEffects } from '../tools/source-business/transaction.mjs';

const scope = { origin: 'https://synthetic.cybozu.com', system_id: 'formula_balance', space_id: '77', apps: [{ id: 'formulas', app_id: '101' }, { id: 'operation_audit', app_id: '102' }] };
const payload = () => ({ family: 'SYNTHETIC', version: 1, product: 'Synthetic product', components: [
  { line_key: 'balance', material: 'Water', phase: 'A', role: '平衡' },
  { line_key: 'powder', material: 'Powder', phase: 'B', role: '普通', dosage: '20.000' },
  { line_key: 'resin', material: 'Resin', phase: 'Pre-mix', role: '普通', dosage: '30.000' },
  { line_key: 'additive', material: 'Additive', phase: 'Kneader', role: '普通', dosage: '10.000' },
] });
const command = () => ({ schema_version: '0.1', kind: 'source-business-command', system_id: 'formula_balance', contract_version: '0.1', action_id: 'formula.balance', source_key: 'SYNTHETIC#1', occurrence_key: 'balance-once', business_date: '2026-11-15', payload: payload() });
const preparation = () => ({ schema_version: '0.1', kind: 'source-business-preparation', system_id: 'formula_balance', contract_version: '0.1', fixture_id: 'synthetic-inputs', business_date: '2026-11-15', payload: { formulas: [payload()] } });
function draft(key = 'SYNTHETIC#1', id = '10') {
  return { id, revision: '7', table_ids: { composition: { balance: '201', powder: '202', resin: '203', additive: '204' } }, record: {
    record_key: key, family: key.split('#')[0], version: '1', product: 'Synthetic product', total_percent: '100.000', state: '草稿', composition: [
      { line_key: 'balance', material: 'Water', phase: 'A', role: '平衡', dosage: '0.000' },
      { line_key: 'powder', material: 'Powder', phase: 'B', role: '普通', dosage: '20.000' },
      { line_key: 'resin', material: 'Resin', phase: 'Pre-mix', role: '普通', dosage: '30.000' },
      { line_key: 'additive', material: 'Additive', phase: 'Kneader', role: '普通', dosage: '10.000' },
    ],
  } };
}
function observation(withGuard = true) {
  return { guard: withGuard ? { id: '90', revision: '3', table_ids: {}, record: normalizeRecord(auditApp(), { record_key: 'guard', entry_kind: 'guard', generation: '4', scope_json: canonical(scope) }) } : null,
    roles: { formulas: withGuard ? [draft(), draft('UNTOUCHED#1', '11')] : [] }, manifests: [{ role: 'formulas', complete: true, total_count: withGuard ? 2 : 0 }] };
}
function fixture(prepared = false) {
  const before = observation(!prepared), input = prepared ? preparation() : command();
  const identity = semanticIdentity(scope, input), plan = decisionFor(formula, input, before);
  const loaded = { scope, sourcePaths: { blueprint: 'blueprint.json' }, sourceHashes: { 'blueprint.json': 'b'.repeat(64) } };
  const receipt = expectedReceipt(loaded, identity, before, plan, '2026-11-15T00:00:00.000Z', 'synthetic-operator', 'c'.repeat(64));
  return { before, input, identity, plan, receipt, request: commitRequest(scope, formula.definition, before, plan, receipt) };
}
function committed(f) {
  const selected = draft(); selected.revision = '8'; selected.record.state = '已冻结'; selected.record.composition[0].dosage = '40.000';
  const guard = structuredClone(f.before.guard); guard.revision = '4'; guard.record.generation = '5';
  return { after: { ...structuredClone(f.before), guard, roles: { formulas: [selected, draft('UNTOUCHED#1', '11')] } },
    actualReceipt: { id: '91', revision: '1', table_ids: {}, record: structuredClone(f.receipt) },
    returned: { formulas: { 'SYNTHETIC#1': { id: '10', revision: '8' } }, operation_audit: { guard: { id: '90', revision: '4' }, [f.receipt.record_key]: { id: '91', revision: '1' } } } };
}
const verify = (f, value) => verifyEffects(scope, formula.definition, f.before, value.after, f.plan, f.receipt, value.actualReceipt, value.returned);
function injected(changes, definition = formula.definition) { return { definition, prepare: () => changes, plan: () => ({ kind: 'planned', changes }) }; }
const patch = (record = { state: '已冻结' }, key = 'SYNTHETIC#1', id = '10') => ({ kind: 'update', role: 'formulas', key, id, revision: '7', record });

test('semantic intent survives future revisions, generations and derived formula results', () => {
  const input = command(), original = structuredClone(input), identity = semanticIdentity(scope, input), before = observation();
  decisionFor(formula, input, before);
  const future = committed(fixture()).after;
  assert.equal(decisionFor(formula, input, future).code, 'formula-version-frozen');
  assert.deepEqual(input, original);
  assert.deepEqual(semanticIdentity(scope, input), identity);
  assert.equal(identity.operation_key.length, 64);
  assert.deepEqual(identity.semantic, { scope_sha: digest(scope), input: original });
  assert.ok(!canonical(identity.semantic).includes('revision'));
  input.payload.components[1].dosage = '21.000';
  assert.deepEqual(identity.semantic.input, original);
});

test('same occurrence with changed operands conflicts by semantic hash within the same operation key', () => {
  const input = command(), first = semanticIdentity(scope, input);
  input.payload.components[1].dosage = '21.000';
  const changed = semanticIdentity(scope, input);
  assert.equal(changed.operation_key, first.operation_key);
  assert.notEqual(changed.semantic_sha, first.semantic_sha);
  input.occurrence_key = 'another-occurrence';
  assert.notEqual(semanticIdentity(scope, input).operation_key, first.operation_key);
  assert.notEqual(semanticIdentity({ ...scope, origin: 'https://other.cybozu.com' }, command()).operation_key, first.operation_key);
  const reordered = { ...command(), payload: Object.fromEntries(Object.entries(payload()).reverse()) };
  assert.deepEqual(semanticIdentity(scope, reordered), first);
  reordered.payload.components.reverse();
  assert.notEqual(semanticIdentity(scope, reordered).semantic_sha, first.semantic_sha);
});

test('formula decision freezes the chosen record at exactly 40.000 without changing observations', () => {
  const before = observation(), saved = structuredClone(before), outcome = decisionFor(formula, command(), before);
  const expected = draft().record.composition; expected[0].dosage = '40.000';
  assert.deepEqual(outcome, { kind: 'planned', changes: [patch({ state: '已冻结', composition: expected })] });
  assert.deepEqual(before, saved);
  const drift = observation(); drift.roles.formulas[0].record.composition[1].dosage = '19.000';
  assert.deepEqual(decisionFor(formula, command(), drift), { kind: 'refused', code: 'formula-input-drift', changes: [] });
});

test('domain model ownership rejects unknown fields and audit ownership before planning', () => {
  for (const mutate of [
    (model) => { model.actions[0].write_fields.formulas.push('hidden'); },
    (model) => { model.actions[0].write_fields.formulas.push('record_key'); },
    (model) => { model.actions[0].write_roles.push('operation_audit'); model.actions[0].write_fields.operation_audit = ['generation']; },
  ]) { const model = structuredClone(formula.definition); mutate(model); assert.throws(() => validateDefinition(model)); }
});

test('creation ownership declares and enforces every nonidentity field', () => {
  const model = structuredClone(formula.definition), action = model.actions[0];
  action.create_roles = ['formulas'];
  action.write_fields.formulas = model.apps[0].fields.filter((field) => field.code !== 'record_key').map((field) => field.code);
  assert.equal(validateDefinition(model), model);
  const record = draft().record, change = { kind: 'create', role: 'formulas', key: record.record_key, record };
  assert.deepEqual(decisionFor(injected([change], model), command(), observation(false)), { kind: 'planned', changes: [change] });
  action.write_fields.formulas = action.write_fields.formulas.filter((field) => field !== 'product');
  assert.throws(() => validateDefinition(model));
  assert.throws(() => decisionFor(injected([change], model), command(), observation(false)), { code: 'unowned-field-write' });
});

test('unowned fields, unknown fields, forged identities, audit creates and duplicate effects refuse', () => {
  const before = observation();
  const cases = [
    [patch({ product: 'Forged' }), 'unowned-field-write'],
    [patch({ hidden: 'silently ignored' }), 'unknown-logical-field'],
    [patch({ state: '已冻结' }, 'SYNTHETIC#1', '12'), 'update-precondition-mismatch'],
    [{ ...patch(), revision: '8' }, 'update-precondition-mismatch'],
    [{ kind: 'create', role: 'operation_audit', key: 'forged', record: { record_key: 'forged' } }, 'unowned-app-write'],
  ];
  for (const [change, code] of cases) assert.throws(() => decisionFor(injected([change]), command(), before), { code });
  const model = structuredClone(formula.definition); model.actions[0].maximum_changes = 2;
  assert.throws(() => decisionFor(injected([patch(), patch()], model), command(), before), { code: 'multiple-effects-on-record' });
  assert.throws(() => decisionFor(injected([patch(), patch({ state: '已冻结' }, 'UNTOUCHED#1', '11')]), command(), before), { code: 'action-effect-limit' });
  assert.throws(() => decisionFor(injected([]), command(), before), { code: 'action-effect-limit' });
  assert.throws(() => decisionFor(injected([{ kind: 'create', role: 'operation_audit', key: 'forged', record: { record_key: 'forged' } }]), preparation(), observation(false)), { code: 'unowned-app-write' });
});

test('first preparation creates draft input, initial guard and receipt in one bulk body', () => {
  const f = fixture(true), [business, audit] = f.request.requests;
  assert.equal(f.request.requests.length, 2);
  assert.deepEqual([business.method, business.api, business.payload.app], ['POST', '/k/v1/records.json', '101']);
  assert.equal(business.payload.records[0].state.value, '草稿');
  assert.equal(business.payload.records[0].composition.value[0].value.dosage.value, '0.000');
  assert.ok(business.payload.records[0].composition.value.every((row) => !Object.hasOwn(row, 'id')));
  assert.deepEqual([audit.method, audit.payload.app, audit.payload.records.length], ['POST', '102', 2]);
  assert.deepEqual(audit.payload.records.map((record) => [record.record_key.value, record.entry_kind.value, record.generation.value]), [['guard', 'guard', '1'], [f.identity.operation_key, 'operation', '1']]);
  assert.equal(f.receipt.previous_generation, '0');
  assert.equal(guardRecord(scope, f.before).scope_json, canonical(scope));
});

test('later action includes one revision guarded advance and one receipt alongside exact business effects', () => {
  const f = fixture(), [business, guard, receipt] = f.request.requests;
  assert.equal(f.request.requests.length, 3);
  assert.deepEqual([business.method, business.payload.app, business.payload.records[0].id, business.payload.records[0].revision], ['PUT', '101', '10', '7']);
  assert.deepEqual(Object.keys(business.payload.records[0].record).sort(), ['composition', 'state']);
  assert.deepEqual(business.payload.records[0].record.composition.value.map((row) => row.id), ['201', '202', '203', '204']);
  assert.equal(business.payload.records[0].record.composition.value[0].value.dosage.value, '40.000');
  assert.deepEqual(guard, { method: 'PUT', api: '/k/v1/records.json', payload: { app: '102', records: [{ id: '90', revision: '3', record: { generation: { value: '5' } } }] } });
  assert.deepEqual([receipt.method, receipt.payload.app, receipt.payload.records.length], ['POST', '102', 1]);
  assert.equal(f.receipt.generation, '5'); assert.equal(f.receipt.previous_generation, '4');
  assert.equal(f.receipt.prestate_sha, observationDigest(f.before));
  assert.equal(f.receipt.effects_sha, digest(f.plan.changes));
  assert.equal(f.receipt.semantic_sha, f.identity.semantic_sha);
  assert.deepEqual(JSON.parse(f.receipt.effects_json), f.plan.changes);
  assert.equal(f.receipt.occurred_at, '2026-11-15T00:00:00Z');
  assert.ok(!Object.hasOwn(f.receipt, 'poststate_sha'));
  assert.ok(!canonical(JSON.parse(f.receipt.effects_json)).includes('table_ids'));
});

test('capacity overflow refuses instead of splitting atomic effects or overflowing generation', () => {
  const f = fixture(true), tooMany = { kind: 'planned', changes: Array.from({ length: 101 }, (_, index) => ({ ...f.plan.changes[0], key: `NEW${index}`, record: { ...f.plan.changes[0].record, record_key: `NEW${index}` } })) };
  assert.throws(() => commitRequest(scope, formula.definition, f.before, tooMany, f.receipt), { code: 'atomic-request-limit' });
  assert.throws(() => decisionFor(injected(tooMany.changes.slice(0, 81)), preparation(), f.before), { code: 'action-effect-limit' });
  const before = observation(); before.guard.record.generation = '999999999999';
  assert.throws(() => guardRecord(scope, before), { code: 'guard-generation-exhausted' });
});

test('response mapping preserves request order, exact IDs and single revision increments', () => {
  const f = fixture(), response = { results: [{ records: [{ id: '10', revision: '8' }] }, { records: [{ id: '90', revision: '4' }] }, { ids: ['91'], revisions: ['1'] }] };
  assert.deepEqual(responseMapping(response, f.request, scope, f.before), committed(f).returned);
  const first = fixture(true);
  assert.deepEqual(responseMapping({ results: [{ ids: ['20'], revisions: ['1'] }, { ids: ['30', '31'], revisions: ['1', '1'] }] }, first.request, scope, first.before), {
    formulas: { 'SYNTHETIC#1': { id: '20', revision: '1' } }, operation_audit: { guard: { id: '30', revision: '1' }, [first.receipt.record_key]: { id: '31', revision: '1' } },
  });
  for (const mutate of [
    (value) => { value.results.pop(); },
    (value) => { value.results[0].records[0].id = '11'; },
    (value) => { value.results[0].records[0].revision = '9'; },
    (value) => { value.results[1].records[0].revision = '3'; },
    (value) => { value.results[2].revisions[0] = '2'; },
    (value) => { value.results[2].ids[0] = '90'; },
    (value) => { value.results[2].ids = []; },
    (value) => { value.results[2].unexpected = true; },
    (value) => { [value.results[0], value.results[1]] = [value.results[1], value.results[0]]; },
  ]) { const changed = structuredClone(response); mutate(changed); assert.throws(() => responseMapping(changed, f.request, scope, f.before)); }
  assert.throws(() => responseMapping({ results: [{ ids: ['20'], revisions: ['1'] }, { ids: ['30', '30'], revisions: ['1', '1'] }] }, first.request, scope, first.before), { code: 'duplicate-created-id' });
});

test('batched update responses must match each requested record position', () => {
  const f = fixture(), plan = { kind: 'planned', changes: [patch(), patch({ state: '已冻结' }, 'UNTOUCHED#1', '11')] };
  const request = commitRequest(scope, formula.definition, f.before, plan, f.receipt);
  const response = { results: [{ records: [{ id: '10', revision: '8' }, { id: '11', revision: '8' }] }, { records: [{ id: '90', revision: '4' }] }, { ids: ['91'], revisions: ['1'] }] };
  assert.deepEqual(responseMapping(response, request, scope, f.before).formulas, { 'SYNTHETIC#1': { id: '10', revision: '8' }, 'UNTOUCHED#1': { id: '11', revision: '8' } });
  response.results[0].records.reverse();
  assert.throws(() => responseMapping(response, request, scope, f.before), { code: 'updated-identity-or-revision-mismatch' });
});

test('complete readback proves explicit 40.000 truth and rejects any changed untouched fact', () => {
  const f = fixture(); assert.equal(verify(f, committed(f)), true);
  const mutations = [
    (value) => { value.after.roles.formulas[0].record.composition[0].dosage = '39.999'; },
    (value) => { value.after.roles.formulas[0].record.product = 'Unexpected'; },
    (value) => { value.after.roles.formulas[0].record.hidden = 'ignored'; },
    (value) => { value.after.roles.formulas[0].revision = '9'; },
    (value) => { value.after.roles.formulas[1].revision = '8'; },
    (value) => { value.after.roles.formulas[1].record.state = '已冻结'; },
    (value) => { value.after.roles.formulas.pop(); },
    (value) => { value.after.roles.formulas.push(draft('EXTRA#1', '12')); },
    (value) => { value.after.roles.formulas[0].table_ids.composition.balance = '999'; },
    (value) => { delete value.after.roles.formulas[0].table_ids.composition.balance; },
    (value) => { value.after.roles.formulas[1].table_ids.composition.powder = '999'; },
    (value) => { value.after.guard.record.generation = '6'; },
    (value) => { value.after.guard.revision = '5'; },
    (value) => { value.actualReceipt.record.effects_sha = '0'.repeat(64); },
    (value) => { value.actualReceipt.revision = '2'; },
    (value) => { value.returned.formulas['SYNTHETIC#1'].id = '999'; },
  ];
  for (const mutate of mutations) { const changed = committed(f); mutate(changed); assert.throws(() => verify(f, changed)); }
});

test('full readback membership cannot substitute duplicate observed records for an untouched record', () => {
  const f = fixture(), value = committed(f);
  value.after.roles.formulas[1] = structuredClone(value.after.roles.formulas[0]);
  assert.throws(() => verify(f, value));
});

test('new table lines receive fresh server identities while retained lines preserve identity', () => {
  const f = fixture(), value = committed(f);
  const composition = [
    { line_key: 'balance', material: 'Water', phase: 'A', role: '平衡', dosage: '40.000' },
    { line_key: 'powder', material: 'Powder', phase: 'B', role: '普通', dosage: '20.000' },
    { line_key: 'resin', material: 'Resin', phase: 'Pre-mix', role: '普通', dosage: '30.000' },
    { line_key: 'replacement', material: 'Replacement', phase: 'Kneader', role: '普通', dosage: '10.000' },
  ];
  f.plan = { kind: 'planned', changes: [patch({ state: '已冻结', composition })] };
  f.receipt.effects_json = canonical(f.plan.changes); f.receipt.effects_sha = digest(f.plan.changes);
  value.actualReceipt.record = structuredClone(f.receipt);
  value.after.roles.formulas[0].record.composition = structuredClone(composition);
  value.after.roles.formulas[0].table_ids.composition = { balance: '201', powder: '202', resin: '203', replacement: '205' };
  assert.equal(verify(f, value), true);
  const request = commitRequest(scope, formula.definition, f.before, f.plan, f.receipt);
  assert.deepEqual(request.requests[0].payload.records[0].record.composition.value.map((row) => row.id), ['201', '202', '203', undefined]);
  value.after.roles.formulas[0].table_ids.composition.replacement = '204';
  assert.throws(() => verify(f, value), { code: 'new-line-reused-old-identity' });
});

test('created readback requires exact created identity, initial revision and all fields', () => {
  const f = fixture(true), created = draft(); created.id = '20'; created.revision = '1';
  const value = { after: { ...structuredClone(f.before), guard: { id: '30', revision: '1', table_ids: {}, record: guardRecord(scope, f.before) }, roles: { formulas: [created] } }, actualReceipt: { id: '31', revision: '1', table_ids: {}, record: structuredClone(f.receipt) },
    returned: { formulas: { 'SYNTHETIC#1': { id: '20', revision: '1' } }, operation_audit: { guard: { id: '30', revision: '1' }, [f.receipt.record_key]: { id: '31', revision: '1' } } } };
  assert.equal(verify(f, value), true);
  for (const mutate of [
    (changed) => { changed.after.roles.formulas[0].id = '21'; },
    (changed) => { changed.after.roles.formulas[0].revision = '2'; },
    (changed) => { changed.after.roles.formulas[0].record.state = '已冻结'; },
    (changed) => { changed.after.roles.formulas[0].record.composition[0].dosage = '40.000'; },
  ]) { const changed = structuredClone(value); mutate(changed); assert.throws(() => verify(f, changed)); }
});

test('native audit time is minute-granular while legacy preview seconds remain preserved in immutable evidence', () => {
  const f = fixture(), value = committed(f);
  f.receipt.occurred_at = '2026-11-15T04:40:18Z';
  value.actualReceipt.record.occurred_at = '2026-11-15T04:40:00Z';
  assert.equal(verify(f, value), true);
  assert.equal(f.receipt.occurred_at, '2026-11-15T04:40:18Z');
  value.actualReceipt.record.occurred_at = '2026-11-15T04:41:00Z';
  assert.throws(() => verify(f, value), { code: 'receipt-readback-mismatch' });
  value.actualReceipt.record.occurred_at = '2026-11-15T04:40:19Z';
  assert.throws(() => verify(f, value), { code: 'receipt-readback-mismatch' });
  const loaded = { scope, sourcePaths: { blueprint: 'blueprint.json' }, sourceHashes: { 'blueprint.json': 'b'.repeat(64) } };
  const receipt = expectedReceipt(loaded, f.identity, f.before, f.plan, '2026-11-15T04:40:18.123Z', 'synthetic-operator', 'c'.repeat(64));
  assert.equal(receipt.occurred_at, '2026-11-15T04:40:00Z');
});
