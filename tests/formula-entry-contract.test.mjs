import test from 'node:test';
import assert from 'node:assert/strict';
import * as domain from '../tools/source-business/domains/formula-balance.mjs';
import { auditApp } from '../tools/source-business/model.mjs';
import { encodeRecord } from '../tools/source-business/native.mjs';
import { expectedReceipt } from '../tools/source-business/transaction.mjs';
import {
  authorizeCommand, commandResult, lineFields, nativeCommitRequest, nativeResponseMapping,
  readCommand, resultFields, validateReceipt, verifyCommandResult,
} from '../tools/formula-entry/contract.mjs';

const entry = { binding: { inbox_app_id: '101', creator_field: 'Creator' }, policy: { executor_code: 'admin', requester_codes: ['author', 'colleague'] } };
const loaded = {
  scope: { origin: 'https://formula.example.test', environment_id: 'test', system_id: 'formula_balance', space_id: '16', thread_id: '16',
    apps: [{ id: 'formulas', app_id: '59' }, { id: 'operation_audit', app_id: '60' }] },
  domain, model: domain.definition, authentication: { username: 'admin' },
  sourcePaths: { blueprint: 'blueprint.json' }, sourceHashes: { 'blueprint.json': '7'.repeat(64) },
};
const timestamp = '2026-11-19T00:00:00.000Z';
const value = (type, value) => ({ type, value });
const string = (value) => ({ type: 'SINGLE_LINE_TEXT', value });
const row = (id, value) => ({ id, value: Object.fromEntries(lineFields.map((field) => [field, string(value[field] ?? '')])) });
const empty = { captured_at: timestamp, guard: null, roles: { formulas: [] }, manifests: [] };

function request({ id = '1', action = 'formula.prepare', creator = 'author', revision = '1', result = {}, extra = {} } = {}) {
  const freeze = action === 'formula.freeze';
  return {
    $id: value('__ID__', id), $revision: value('__REVISION__', revision), Creator: value('CREATOR', { code: creator }),
    action: value('DROP_DOWN', action), business_date: value('DATE', '2026-11-19'),
    family: string(freeze ? '' : 'SYNTEST'), version: string(freeze ? '' : '1'), product: string(freeze ? '' : '合成配方'),
    draft_request_id: string(freeze ? '1' : ''), formula_id: string(freeze ? '50' : ''), formula_revision: string(freeze ? '1' : ''),
    composition: value('SUBTABLE', freeze ? [row('9', {})] : [
      row('13', { material: 'A', phase: 'A', role: '平衡' }),
      row('15', { material: 'B', phase: 'B', role: '普通', dosage: '33.333' }),
      row('18', { material: 'C', phase: 'Pre-mix', role: '普通', dosage: '33.333' }),
    ]),
    ...Object.fromEntries(resultFields.map((field) => [field, string(result[field] ?? '')])),
    ...extra,
  };
}

function clientFor(commands, audit) {
  return async (endpoint, query) => {
    if (endpoint === 'users') return { users: query.codes.map((code) => ({ code, valid: true })) };
    assert.equal(endpoint, 'records');
    let record;
    if (query.app === '101') record = commands.find((item) => query.query === `$id = "${item.$id.value}" limit 2`);
    else {
      assert.equal(query.app, '60');
      if (audit && query.query === `record_key = "${audit.record_key}" limit 2`) {
        const encoded = encodeRecord(auditApp(), audit);
        record = Object.fromEntries(auditApp().fields.map(({ code, type }) => [code, { ...encoded[code], type }]));
        record.$id = value('__ID__', '2');
        record.$revision = value('__REVISION__', '1');
      }
    }
    return { records: record ? [record] : [], totalCount: record ? '1' : '0' };
  };
}

async function draftFixture() {
  const client = clientFor([request()]);
  const command = await readCommand(client, entry, '1');
  const { identity, plan } = await authorizeCommand(client, loaded, entry, command, empty);
  const audit = expectedReceipt(loaded, identity, empty, plan, timestamp, 'admin', '0'.repeat(64));
  const result = commandResult(loaded, identity);
  const original = request({ revision: '2', result });
  const before = {
    captured_at: timestamp,
    guard: { id: '1', revision: '1', record: { generation: '1' } },
    roles: { formulas: [{ id: '50', revision: '1', record: plan.changes[0].record, table_ids: { composition: { L13: '31', L15: '32', L18: '33' } } }] },
    manifests: [],
  };
  return { command, result, identity, plan, audit, original, before };
}

test('draft derives owner and stable input from native Creator and preserves the conditional acknowledgement', async () => {
  const { command, result, identity, plan, audit } = await draftFixture();
  assert.equal(identity.semantic.authority.initiator_code, 'author');
  assert.equal(plan.changes[0].record.state, '草稿');
  assert.deepEqual(plan.changes[0].record.composition.map(({ line_key }) => line_key), ['L13', 'L15', 'L18']);
  assert.equal(result.result_formula_key, 'SYNTEST#1');
  assert.equal(new URL(result.result_link).searchParams.get('query'), 'record_key = "SYNTEST#1"');
  const request = nativeCommitRequest(loaded, entry, empty, plan, audit, identity, command);
  assert.deepEqual(request.requests.map(({ method, payload }) => [method, payload.app]), [['POST', '59'], ['POST', '60'], ['PUT', '101']]);
  assert.equal(request.requests.at(-1).payload.records[0].revision, '1');
  assert.ok(verifyCommandResult(loaded, identity, command, { ...command, revision: '2', result }));
  assert.throws(() => verifyCommandResult(loaded, identity, command, { ...command, revision: '2', result, creator_code: 'colleague' }), { code: 'formula-command-result-readback' });
  const response = { results: [
    { ids: ['50'], revisions: ['1'] }, { ids: ['1', '2'], revisions: ['1', '1'] }, { records: [{ id: '1', revision: '2' }] },
  ] };
  assert.equal(nativeResponseMapping(response, request, loaded, empty, command).formulas['SYNTEST#1'].id, '50');
  response.results[2].records[0].revision = '3';
  assert.throws(() => nativeResponseMapping(response, request, loaded, empty, command), { code: 'formula-command-bulk-result' });
});

test('same owner and exact native draft freeze with preserved table IDs and exact receipt semantics', async () => {
  const { audit, original, before } = await draftFixture();
  const request = clientFor([original, (globalRequest())], audit);
  const command = await readCommand(request, entry, '2');
  const { identity, plan } = await authorizeCommand(request, loaded, entry, command, before);
  assert.equal(plan.changes[0].record.composition[0].dosage, '33.334');
  assert.equal(plan.changes[0].record.state, '已冻结');
  assert.equal(commandResult(loaded, identity).result_link, 'https://formula.example.test/k/59/show#record=50');
  const freezeAudit = expectedReceipt(loaded, identity, before, plan, timestamp, 'admin', '0'.repeat(64));
  assert.deepEqual(validateReceipt(loaded, entry, { revision: '1', record: freezeAudit }, command).effects, plan.changes);
  const commit = nativeCommitRequest(loaded, entry, before, plan, freezeAudit, identity, command);
  assert.deepEqual(commit.requests.map(({ method, payload }) => [method, payload.app]), [['PUT', '59'], ['PUT', '60'], ['POST', '60'], ['PUT', '101']]);
  assert.deepEqual(commit.requests[0].payload.records[0].record.composition.value.map(({ id }) => id), ['31', '32', '33']);
});

function globalRequest(options) { return request({ id: '2', action: 'formula.freeze', ...options }); }

test('freeze rejects another owner, stale revision, modified input and forged receipt effects', async () => {
  const fixture = await draftFixture();
  async function attempt(original, native, before, audit) {
    const client = clientFor([original, native], audit);
    return authorizeCommand(client, loaded, entry, await readCommand(client, entry, '2'), before);
  }
  await assert.rejects(attempt(fixture.original, globalRequest({ creator: 'colleague' }), fixture.before, fixture.audit), { code: 'formula-draft-owner-required' });
  await assert.rejects(attempt(fixture.original, globalRequest({ extra: { formula_revision: string('2') } }), fixture.before, fixture.audit), { code: 'formula-stale-or-changed-draft' });
  const changed = structuredClone(fixture.before);
  changed.roles.formulas[0].record.product = '现场改动';
  await assert.rejects(attempt(fixture.original, globalRequest(), changed, fixture.audit), { code: 'formula-stale-or-changed-draft' });
  const altered = { ...fixture.audit, effects_json: '[]' };
  await assert.rejects(attempt(fixture.original, globalRequest(), fixture.before, altered), { code: 'formula-receipt-integrity' });
});

test('invalid draft, existing family and unexpected fields stop before a plan exists', async () => {
  const { before } = await draftFixture();
  async function admit(native, snapshot = empty) {
    const client = clientFor([native]);
    return authorizeCommand(client, loaded, entry, await readCommand(client, entry, '1'), snapshot);
  }
  await assert.rejects(admit(request(), before), { code: 'formula-family-already-exists' });
  await assert.rejects(admit(request({ extra: { version: string('2') } })), { code: 'formula-native-first-version-required' });
  await assert.rejects(admit(request({ creator: 'admin' })), { code: 'formula-requester-role-required' });
  await assert.rejects(admit(request({ extra: { fake_owner: string('author') } })), { code: 'formula-command-field-membership' });
  const over = request();
  over.composition.value[1].value.dosage = string('99');
  await assert.rejects(admit(over), { code: 'formula-total-exceeded' });
});
