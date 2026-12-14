import test from 'node:test';
import assert from 'node:assert/strict';
import * as domain from '../tools/source-business/domains/payable-cheque.mjs';
import { canonical } from '../tools/source-business/pure.mjs';
import { expectedReceipt } from '../tools/source-business/transaction.mjs';
import {
  authorizeCommand, commandResult, nativeCommitRequest, nativeResponseMapping,
  readCommand, resultFields, validateReceipt, verifyCommandResult,
} from '../tools/cheque-entry/contract.mjs';

const contractKey = 'SYN-NATIVE-CHQ', chequeKey = 'SYN-NATIVE-CHQ-1';
const scope = {
  origin: 'https://test.example', environment_id: 'pilot', system_id: 'payable_cheque', space_id: '18', thread_id: '18',
  apps: [{ id: 'contract', app_id: '64' }, { id: 'cheque', app_id: '65' }, { id: 'operation_audit', app_id: '66' }],
};
const loaded = { scope, domain, model: domain.definition, authentication: { username: 'exec' }, sourcePaths: { blueprint: 'blueprint' }, sourceHashes: { blueprint: 'a'.repeat(64) } };
const entry = {
  binding: { inbox_app_id: '101', creator_field: 'Created_by' },
  policy: { executor_code: 'exec', issuer_code: 'alice', settler_code: 'bob', pilot_contract_key: contractKey, pilot_cheque_keys: [chequeKey] },
};
const clock = '2026-11-19T03:04:05.000Z';
const date = '2026-11-19';
const blank = Object.fromEntries(resultFields.map((field) => [field, '']));

function snapshot() {
  const records = domain.prepare({
    contracts: [{ record_key: contractKey, title: '合成合同', limit_amount: '1000.00' }],
    cheques: [{ record_key: chequeKey, contract_key: contractKey, amount: '300.00' }],
  });
  return {
    captured_at: clock,
    guard: { id: '9', revision: '7', record: { generation: '6', record_key: 'guard', entry_kind: 'guard', scope_json: canonical(scope) }, table_ids: {} },
    roles: {
      contract: [{ id: '10', revision: '3', record: records[0].record, table_ids: {} }],
      cheque: [{ id: '20', revision: '4', record: records[1].record, table_ids: {} }],
    },
    manifests: [],
  };
}

function command(action = 'cheque.issue', revision = '1') {
  return {
    app_id: '101', record_id: '22', revision, creator_code: action === 'cheque.issue' ? 'alice' : 'bob',
    payload: { action, cheque_id: '20', cheque_revision: '4', contract_revision: '3', business_date: date, void_reason: action === 'cheque.void' ? '合成验收作废' : '' },
    result: { ...blank },
  };
}

async function active(endpoint, args) {
  assert.equal(endpoint, 'users');
  return { users: args.codes.map((code) => ({ code, valid: true })) };
}

function issued() {
  const before = snapshot();
  Object.assign(before.roles.cheque[0].record, { state: 'issued', business_version: '1', issued_date: date });
  Object.assign(before.roles.contract[0].record, { reserved_amount: '300.00', available_amount: '700.00' });
  return before;
}

test('native request permits only the expected Creator, identity and field types', async () => {
  const draft = command();
  const value = (type, value) => ({ type, value });
  const raw = {
    $id: value('__ID__', draft.record_id), $revision: value('__REVISION__', '1'), Created_by: value('CREATOR', { code: 'alice', name: 'Issuer' }),
    ...Object.fromEntries(Object.entries(draft.payload).map(([code, val]) => [
      code, value(code === 'action' ? 'DROP_DOWN' : code === 'business_date' ? 'DATE' : 'SINGLE_LINE_TEXT', val),
    ])),
    ...Object.fromEntries(resultFields.map((code) => [code, value('SINGLE_LINE_TEXT', '')])),
  };
  const client = async (endpoint, body) => {
    assert.equal(endpoint, 'records');
    assert.equal(body.app, '101');
    assert.equal(body.query, '$id = "22" limit 2');
    assert.equal(body.totalCount, true);
    assert.deepEqual(new Set(body.fields), new Set(Object.keys(raw).filter((key) => key !== 'amount')));
    return { totalCount: '1', records: [raw] };
  };
  assert.deepEqual(await readCommand(client, entry, '22'), draft);
  raw.amount = value('SINGLE_LINE_TEXT', '0.01');
  await assert.rejects(readCommand(client, entry, '22'), { code: 'cheque-command-field-membership' });
  delete raw.amount;
  raw.Created_by.type = 'USER_SELECT';
  await assert.rejects(readCommand(client, entry, '22'), { code: 'cheque-command-creator-invalid' });
});

test('issue reads the actual synthetic balance and conditionally commits both business records, guard, receipt and result', async () => {
  const draft = command(), before = snapshot();
  const { identity, plan } = await authorizeCommand(active, loaded, entry, draft, before);
  assert.equal(identity.semantic.input.payload.amount, '300.00');
  assert.equal(identity.semantic.authority.ownership.contract_id, '10');
  const receipt = expectedReceipt(loaded, identity, before, plan, clock, 'exec', 'b'.repeat(64));
  const batch = nativeCommitRequest(loaded, entry, before, plan, receipt, identity, draft);
  assert.deepEqual(batch.requests.map(({ method, payload }) => [method, payload.app, payload.records[0].revision]), [
    ['PUT', '64', '3'], ['PUT', '65', '4'], ['PUT', '66', '7'], ['POST', '66', undefined], ['PUT', '101', '1'],
  ]);
  assert.equal(batch.requests[0].payload.records[0].record.reserved_amount.value, '300.00');
  assert.equal(batch.requests[0].payload.records[0].record.available_amount.value, '700.00');
  assert.equal(batch.requests[1].payload.records[0].record.state.value, 'issued');
  assert.equal(batch.requests[4].payload.records[0].record.result_link.value, 'https://test.example/k/65/show#record=20');
  assert.deepEqual(Object.keys(batch.requests[4].payload.records[0].record).sort(), [...resultFields].sort());
  const response = { results: [
    { records: [{ id: '10', revision: '4' }] }, { records: [{ id: '20', revision: '5' }] },
    { records: [{ id: '9', revision: '8' }] }, { ids: ['30'], revisions: ['1'] }, { records: [{ id: '22', revision: '2' }] },
  ] };
  assert.equal(nativeResponseMapping(response, batch, loaded, before, draft).cheque[chequeKey].id, '20');
  response.results[4].records[0].revision = '3';
  assert.throws(() => nativeResponseMapping(response, batch, loaded, before, draft), { code: 'cheque-command-bulk-result' });
  const after = { ...draft, revision: '2', result: commandResult(loaded, identity) };
  assert.equal(verifyCommandResult(loaded, identity, draft, after), true);
  assert.deepEqual(validateReceipt(loaded, entry, { revision: '1', record: receipt }, after, before), { semantic: identity.semantic, effects: plan.changes, identity });
  assert.throws(() => validateReceipt(loaded, entry, { revision: '1', record: { ...receipt, effects_sha: 'c'.repeat(64) } }, after, before), { code: 'cheque-receipt-integrity' });
  const altered = structuredClone(before);
  altered.guard.revision = '8';
  assert.throws(() => validateReceipt(loaded, entry, { revision: '1', record: receipt }, after, altered), { code: 'cheque-receipt-integrity' });
  assert.throws(() => validateReceipt(loaded, entry, { revision: '1', record: receipt }, { ...after, result: { ...after.result, result_cheque_key: 'wrong' } }, before), { code: 'cheque-receipt-result-mismatch' });
});

test('the settlement actor moves reserved to paid on cash and releases only the reservation on void', async () => {
  for (const action of ['cheque.cash', 'cheque.void']) {
    const before = issued();
    const result = await authorizeCommand(active, loaded, entry, command(action), before);
    const changes = Object.fromEntries(result.plan.changes.map(({ role, record }) => [role, record]));
    assert.equal(changes.cheque.state, action === 'cheque.cash' ? 'cashed' : 'void');
    assert.equal(changes.contract.paid_amount, action === 'cheque.cash' ? '300.00' : '0.00');
    assert.equal(changes.contract.available_amount, action === 'cheque.cash' ? '700.00' : '1000.00');
    assert.equal(changes.contract.reserved_amount, '0.00');
  }
});

test('cross-role, inactive actor, stale revisions, unapproved target and fabricated balance cannot produce a plan', async () => {
  await assert.rejects(authorizeCommand(active, loaded, entry, { ...command(), creator_code: 'bob' }, snapshot()), { code: 'cheque-requester-role-required' });
  await assert.rejects(authorizeCommand(active, loaded, entry, { ...command('cheque.void'), creator_code: 'alice' }, issued()), { code: 'cheque-requester-role-required' });
  await assert.rejects(authorizeCommand(async () => ({ users: [{ code: 'exec', valid: true }, { code: 'alice', valid: false }] }), loaded, entry, command(), snapshot()), { code: 'cheque-command-actor-inactive' });
  for (const key of ['cheque_revision', 'contract_revision']) {
    const draft = command();
    draft.payload[key] = '2';
    await assert.rejects(authorizeCommand(active, loaded, entry, draft, snapshot()), { code: 'cheque-stale-target-revision' });
  }
  const outside = snapshot();
  outside.roles.cheque[0].record.record_key = 'SYN-OTHER-CHQ';
  await assert.rejects(authorizeCommand(active, loaded, entry, command(), outside), { code: 'cheque-target-outside-pilot' });
  const drift = snapshot();
  drift.roles.contract[0].record.available_amount = '999.00';
  await assert.rejects(authorizeCommand(active, loaded, entry, command(), drift), { code: 'contract-balance-inconsistent' });
});
