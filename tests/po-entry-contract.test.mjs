import assert from 'node:assert/strict';
import test from 'node:test';
import * as domain from '../tools/source-business/domains/po-commission-release.mjs';
import { canonical } from '../tools/source-business/pure.mjs';
import { expectedReceipt } from '../tools/source-business/transaction.mjs';
import {
  authorizeCommand, commandResult, nativeCommitRequest, nativeResponseMapping,
  readCommand, refusalMessages, resultFields, validateReceipt, verifyCommandResult,
} from '../tools/po-entry/contract.mjs';

const pilot = 'SYN-NATIVE-PO';
const kinds = ['order', 'booking', 'receivable'];
const key = (kind) => `${pilot}-${kind.toUpperCase()}`;
const emptyResult = Object.fromEntries(resultFields.map((field) => [field, '']));
const scope = {
  origin: 'https://test.example', environment_id: 'pilot', system_id: domain.definition.id, space_id: '19', thread_id: '19',
  apps: [{ id: 'po_group', app_id: '67' }, { id: 'amount_fact', app_id: '68' }, { id: 'operation_audit', app_id: '69' }],
};
const loaded = { scope, domain, model: domain.definition, authentication: { username: 'exec' },
  sourcePaths: { blueprint: 'blueprint' }, sourceHashes: { blueprint: 'a'.repeat(64) } };
const entry = {
  binding: { inbox_app_id: '102', creator_field: 'Created_by' },
  policy: { executor_code: 'exec', reconciler_code: 'alice', amender_code: 'bob',
    pilot_group_key: pilot, pilot_fact_keys: kinds.map(key) },
};
const clock = '2026-11-19T03:04:05.000Z';
function initial() {
  const changes = domain.prepare({
    groups: [{ record_key: pilot, title: '合成订单' }],
    facts: kinds.map((kind) => ({ record_key: key(kind), po_key: pilot, kind, amount: '100.00',
      settlement: kind === 'receivable' ? 'unsettled' : 'not_applicable' })),
  });
  const records = changes.map(({ record }, index) => ({ id: String(index + 11), revision: '2', record, table_ids: {} }));
  return {
    captured_at: clock,
    guard: { id: '9', revision: '3', record: { generation: '2', record_key: 'guard', entry_kind: 'guard',
      scope_json: canonical(scope) }, table_ids: {} },
    roles: { po_group: records.slice(0, 1), amount_fact: records.slice(1) },
    manifests: [],
  };
}

function request(action = 'po.reconcile', fields = {}) {
  const amend = action === 'fact.amend';
  return {
    app_id: '102', record_id: amend ? '23' : '22', revision: '1', creator_code: amend ? 'bob' : 'alice',
    payload: { action, group_id: '11', group_revision: '2', fact_id: amend ? '14' : '', fact_revision: amend ? '2' : '',
      amount: amend ? '100.00' : '', settlement: amend ? 'settled' : '', business_date: '2026-11-19', ...fields },
    result: { ...emptyResult },
  };
}
async function active(endpoint, args) {
  assert.equal(endpoint, 'users');
  return { users: args.codes.map((code) => ({ code, valid: true })) };
}
const derive = (command, before) => authorizeCommand(active, loaded, entry, command, before, { allowRefusal: true });

function apply(before, plan) {
  const after = structuredClone(before);
  for (const change of plan.changes) {
    const row = after.roles[change.role].find(({ id }) => id === change.id);
    Object.assign(row.record, change.record);
    row.revision = String(BigInt(row.revision) + 1n);
  }
  return after;
}

test('native PO request reads Creator and closed field types', async () => {
  const draft = request();
  const value = (type, value) => ({ type, value });
  const raw = {
    $id: value('__ID__', draft.record_id), $revision: value('__REVISION__', '1'), Created_by: value('CREATOR', { code: 'alice', name: 'Reconciler' }),
    ...Object.fromEntries(Object.entries(draft.payload).map(([field, val]) => [
      field, value(field === 'action' ? 'DROP_DOWN' : field === 'business_date' ? 'DATE' : 'SINGLE_LINE_TEXT', val),
    ])),
    ...Object.fromEntries(resultFields.map((field) => [field, value('SINGLE_LINE_TEXT', '')])),
  };
  const client = async (endpoint, body) => {
    assert.equal(endpoint, 'records');
    assert.equal(body.app, '102');
    assert.equal(body.query, '$id = "22" limit 2');
    assert.equal(body.totalCount, true);
    assert.deepEqual(new Set(body.fields), new Set(Object.keys(raw).filter((field) => field !== 'facts_digest')));
    return { totalCount: '1', records: [raw] };
  };
  assert.deepEqual(await readCommand(client, entry, '22'), draft);
  raw.facts_digest = value('SINGLE_LINE_TEXT', 'fabricated');
  await assert.rejects(readCommand(client, entry, '22'), { code: 'po-command-field-membership' });
  delete raw.facts_digest;
  raw.Created_by.type = 'USER_SELECT';
  await assert.rejects(readCommand(client, entry, '22'), { code: 'po-command-creator-invalid' });
});

test('reconcile then correct the receivable, updating its release state with the PO in each batch', async () => {
  const before = initial(), reconcile = await derive(request(), before);
  assert.equal(reconcile.plan.changes[0].record.state, 'unsettled');
  assert.equal(reconcile.plan.changes[1].record.release_state, 'no');
  const assessed = apply(before, reconcile.plan);
  const amend = request('fact.amend', { group_revision: '3', fact_revision: '3' });
  const { identity, plan } = await derive(amend, assessed);
  assert.equal(identity.semantic.input.payload.expected_facts_digest, assessed.roles.po_group[0].record.facts_digest);
  assert.equal(identity.semantic.authority.ownership.fact_key, key('receivable'));
  assert.equal(plan.changes[0].record.state, 'eligible');
  assert.equal(plan.changes[0].record.order_total, '100.00');
  assert.equal(plan.changes[1].record.release_state, 'yes');
  assert.equal(plan.changes[1].record.settlement, 'settled');

  const receipt = expectedReceipt(loaded, identity, assessed, plan, clock, 'exec', 'b'.repeat(64));
  const batch = nativeCommitRequest(loaded, entry, assessed, plan, receipt, identity, amend);
  assert.deepEqual(batch.requests.map(({ method, payload }) => [method, payload.app, payload.records[0].revision]), [
    ['PUT', '67', '3'], ['PUT', '68', '3'], ['PUT', '69', '3'], ['POST', '69', undefined], ['PUT', '102', '1'],
  ]);
  const response = { results: [
    { records: [{ id: '11', revision: '4' }] }, { records: [{ id: '14', revision: '4' }] },
    { records: [{ id: '9', revision: '4' }] }, { ids: ['30'], revisions: ['1'] }, { records: [{ id: '23', revision: '2' }] },
  ] };
  assert.equal(nativeResponseMapping(response, batch, loaded, assessed, amend).amount_fact[key('receivable')].id, '14');
  const after = { ...amend, revision: '2', result: commandResult(loaded, identity) };
  assert.equal(after.result.result_link, 'https://test.example/k/67/show#record=11');
  assert.ok(verifyCommandResult(loaded, identity, amend, after));
  assert.deepEqual(validateReceipt(loaded, entry, { revision: '1', record: receipt }, after, assessed),
    { semantic: identity.semantic, effects: plan.changes, identity });
  const wrongBefore = structuredClone(assessed);
  wrongBefore.guard.revision = '4';
  assert.throws(() => validateReceipt(loaded, entry, { revision: '1', record: receipt }, after, wrongBefore), { code: 'po-receipt-integrity' });
});

test('order fact correction updates the fact and the receivable eligibility together', async () => {
  const before = initial();
  const first = await derive(request('fact.amend'), before);
  const live = apply(before, first.plan);
  const input = request('fact.amend', { group_revision: '3', fact_id: '12', fact_revision: '2', amount: '99.99', settlement: '' });
  const { identity, plan } = await derive(input, live);
  assert.equal(identity.semantic.input.payload.settlement, 'not_applicable');
  assert.equal(plan.changes[0].record.state, 'ineligible');
  assert.deepEqual(plan.changes.slice(1).map(({ id }) => id), ['12', '14']);
  assert.equal(plan.changes[1].record.amount, '99.99');
  assert.equal(plan.changes[2].record.release_state, 'no');
});

test('proved stale and unchanged facts publish result-only refusals', async () => {
  const before = initial();
  const settled = apply(before, (await derive(request('fact.amend'), before)).plan);
  const draft = request('fact.amend');
  const { identity, plan } = await derive(draft, settled);
  assert.deepEqual(plan, { kind: 'request-refused', code: 'po-stale-target-revision', changes: [] });
  const batch = nativeCommitRequest(loaded, entry, settled, plan, null, identity, draft);
  assert.deepEqual(batch.requests.map(({ method, payload }) => [method, payload.app, payload.records[0].revision]), [['PUT', '102', '1']]);
  const result = commandResult(loaded, identity, plan.code);
  assert.equal(result.result_status, refusalMessages[plan.code]);
  assert.equal(result.result_link, '');
  assert.ok(verifyCommandResult(loaded, identity, draft, { ...draft, revision: '2', result }, plan.code));
  const fresh = await derive(request('fact.amend', { group_revision: '3', fact_revision: '3' }), settled);
  assert.equal(fresh.plan.code, 'po-no-change');
  assert.equal((await derive(request('po.reconcile', { group_revision: '3' }), settled)).plan.code, 'po-already-assessed');
});

test('wrong roles, future revisions, foreign or incomplete facts, and ledger drift stay nonpublishable', async () => {
  await assert.rejects(derive({ ...request(), creator_code: 'bob' }, initial()), { code: 'po-requester-role-required' });
  await assert.rejects(derive(request('po.reconcile', { amount: '100.00' }), initial()), { code: 'po-command-extraneous-input' });
  await assert.rejects(derive(request('fact.amend', { fact_id: '12' }), initial()), { code: 'po-command-settlement' });
  await assert.rejects(derive(request('po.reconcile', { group_revision: '3' }), initial()), { code: 'po-stale-target-revision' });
  const incomplete = initial();
  incomplete.roles.amount_fact.pop();
  await assert.rejects(derive(request(), incomplete), { code: 'po-pilot-fact-membership' });
  await assert.rejects(derive(request('fact.amend', { fact_id: '77' }), initial()), { code: 'po-fact-outside-pilot' });
  const drift = initial();
  drift.roles.amount_fact[0].record.amount = '99.00';
  await assert.rejects(derive(request('po.reconcile', { group_revision: '1' }), drift), { code: 'po-facts-digest-mismatch' });
});
