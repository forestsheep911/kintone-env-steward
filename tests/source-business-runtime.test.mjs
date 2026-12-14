import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runtimeHarness, payload, command, preparation } from './fixtures/source-business-runtime-fake.mjs';

const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const claims = (h) => readdirSync(join(h.workspace, '.kintone-env-steward', 'source-business', 'claims'));
const frozen = (h, key = 'SYNTHETIC#1') => {
  const record = h.server.record(key);
  assert.equal(record.state.value, '已冻结');
  assert.deepEqual(record.composition.value.map((row) => row.value.dosage.value), ['40.000', '20.000', '30.000', '10.000']);
  assert.equal(record.total_percent.value, '100.000');
  return record;
};
const verified = (result) => { assert.equal(result.kind, 'business-action-verified', JSON.stringify(result)); assert.equal(result.operationStatus, 'committed'); assert.equal(result.currentStateStatus, 'unchanged'); };

test('prepare and real HTTP codec action compute exact balance, preserve row identities, and replay old preview without another write', async (t) => {
  const h = runtimeHarness(t); await h.prepare(preparation([payload(), payload('UNTOUCHED')]));
  const original = h.server.record('SYNTHETIC#1'), untouched = h.server.record('UNTOUCHED#1');
  assert.equal(original.state.value, '草稿'); assert.equal(original.composition.value[0].value.dosage.value, '0.000');
  const preview = await h.preview(command()); assert.equal(preview.kind, 'previewed', JSON.stringify(preview));
  assert.equal(h.server.bulkCount, 1); verified(await h.execute(preview));
  const after = frozen(h); assert.equal(after.$revision.value, '2');
  assert.deepEqual(after.composition.value.map((row) => row.id), original.composition.value.map((row) => row.id));
  assert.deepEqual(h.server.record('UNTOUCHED#1'), untouched);
  assert.equal(h.server.record('guard', '102').generation.value, '2');
  assert.equal(h.server.records('102').filter((row) => row.entry_kind.value === 'operation').length, 2);
  assert.equal(h.server.bulkCount, 2); assert.deepEqual(claims(h), []);
  const replay = await h.execute(preview); assert.equal(replay.kind, 'already-applied', JSON.stringify(replay));
  assert.equal(replay.operationStatus, 'committed'); assert.equal(replay.currentStateStatus, 'unchanged');
  assert.equal(h.server.bulkCount, 2); assert.deepEqual(h.server.record('SYNTHETIC#1'), after);
  const current = await h.preview(command(), 'same-command'); assert.equal(current.kind, 'already-applied');
  assert.equal(h.server.bulkCount, 2);
  assert.ok(h.server.calls.every((call, index, all) => index === 0 || call.started - all[index - 1].started >= 1000));
  assert.ok(existsSync(join(preview.run, 'intent.json'))); assert.ok(existsSync(join(preview.run, 'response.json'))); assert.ok(existsSync(join(preview.run, 'verification.json')));
});

test('same operation key with changed business operands refuses even after the formula is frozen', async (t) => {
  const h = runtimeHarness(t); await h.prepare(); const preview = await h.preview(command()); verified(await h.execute(preview));
  const before = h.server.snapshot(), altered = payload(); altered.components[1].dosage = '21.000';
  const result = await h.preview(command(altered));
  assert.equal(result.kind, 'refused'); assert.equal(result.reason, 'operation-semantic-conflict');
  assert.equal(h.server.bulkCount, 2); assert.deepEqual(h.server.snapshot(), before);
});

test('historical verification distinguishes committed old action from later changed dataset without rerunning it', async (t) => {
  const h = runtimeHarness(t); await h.prepare(); const old = await h.preview(command()); verified(await h.execute(old));
  const first = frozen(h); await h.prepare(preparation([payload('LATER')], 'later-inputs'));
  const result = await h.runner.verify(h.target, old.run, h.output('historical-verify'));
  assert.equal(result.kind, 'historical-action-verified', JSON.stringify(result)); assert.equal(result.operationStatus, 'committed'); assert.equal(result.currentStateStatus, 'changed');
  const replay = await h.execute(old); assert.equal(replay.kind, 'already-applied'); assert.equal(replay.currentStateStatus, 'changed');
  assert.equal(h.server.bulkCount, 3); assert.deepEqual(h.server.record('SYNTHETIC#1'), first);
  assert.equal(h.server.record('LATER#1').state.value, '草稿');
});

test('postcommit response loss retains claim, blocks subsequent write, then read-only reconciliation recovers complete effects once', async (t) => {
  const h = runtimeHarness(t); await h.prepare(); const preview = await h.preview(command()); h.server.fault = 'postcommit-loss';
  const lost = await h.execute(preview); assert.equal(lost.kind, 'outcome-unknown', JSON.stringify(lost)); assert.equal(lost.operationStatus, 'unresolved');
  frozen(h); assert.equal(claims(h).length, 1); assert.equal(h.server.bulkCount, 2);
  assert.ok(!existsSync(join(preview.run, 'verification.json'))); assert.ok(!existsSync(join(preview.run, 'response.json')));
  const blocked = await h.preview(preparation([payload('NEXT')], 'next-inputs')); assert.equal(blocked.kind, 'refused'); assert.equal(blocked.reason, 'aggregate-outcome-unresolved');
  const reconciled = await h.runner.reconcile(h.target, preview.run, h.output('reconcile'));
  assert.equal(reconciled.kind, 'reconciled-committed', JSON.stringify(reconciled)); assert.equal(reconciled.operationStatus, 'committed'); assert.equal(reconciled.currentStateStatus, 'unchanged');
  assert.equal(h.server.bulkCount, 2); assert.deepEqual(claims(h), []);
  const verification = read(join(preview.run, 'verification.json')); assert.equal(verification.reconciled, true); assert.equal(verification.response_sha, null);
  const replay = await h.execute(preview); assert.equal(replay.kind, 'already-applied'); assert.equal(h.server.bulkCount, 2);
});

test('missing receipt remains unresolved after long waits and repeated reconciliation without resend', async (t) => {
  const h = runtimeHarness(t); await h.prepare(); const before = h.server.snapshot(), preview = await h.preview(command()); h.server.fault = 'precommit-loss';
  assert.equal((await h.execute(preview)).kind, 'outcome-unknown'); assert.deepEqual(h.server.snapshot(), before);
  for (const delay of [0, 24 * 60 * 60 * 1000]) {
    h.advance(delay); const result = await h.runner.reconcile(h.target, preview.run, h.output('missing-receipt'));
    assert.equal(result.kind, 'outcome-unknown', JSON.stringify(result)); assert.equal(result.operationStatus, 'unresolved'); assert.equal(result.reason, 'outcome-still-unresolved');
    assert.equal(claims(h).length, 1); assert.equal(h.server.bulkCount, 2); assert.deepEqual(h.server.snapshot(), before);
  }
  const blocked = await h.preview(preparation([payload('NEXT')], 'next-inputs')); assert.equal(blocked.reason, 'aggregate-outcome-unresolved');
});

test('central unresolved claim also blocks an already prepared second preview in a different run directory', async (t) => {
  const h = runtimeHarness(t); await h.prepare(preparation([payload(), payload('SECOND')]));
  const first = await h.preview(command()), second = await h.preview(command(payload('SECOND')));
  assert.equal(first.kind, 'previewed'); assert.equal(second.kind, 'previewed'); h.server.fault = 'postcommit-loss';
  assert.equal((await h.execute(first)).kind, 'outcome-unknown'); const before = h.server.snapshot();
  const refused = await h.execute(second); assert.equal(refused.kind, 'refused', JSON.stringify(refused)); assert.equal(refused.reason, 'scope-already-claimed');
  assert.equal(h.server.bulkCount, 2); assert.deepEqual(h.server.snapshot(), before); assert.equal(h.server.record('SECOND#1').state.value, '草稿'); assert.equal(claims(h).length, 1);
});

test('receipt alone cannot reconcile a lost response when any untouched related fact has changed', async (t) => {
  const h = runtimeHarness(t); await h.prepare(preparation([payload(), payload('UNTOUCHED')]));
  const preview = await h.preview(command()); h.server.fault = 'postcommit-loss'; assert.equal((await h.execute(preview)).kind, 'outcome-unknown');
  h.server.mutate('UNTOUCHED#1', (row) => { row.product.value = 'Out-of-protocol external edit'; row.$revision.value = '2'; });
  const result = await h.runner.reconcile(h.target, preview.run, h.output('changed-untouched'));
  assert.equal(result.kind, 'outcome-unknown', JSON.stringify(result)); assert.equal(result.reason, 'after-record-value-mismatch');
  assert.equal(claims(h).length, 1); assert.equal(h.server.bulkCount, 2); assert.ok(!existsSync(join(preview.run, 'verification.json')));
});

for (const fault of ['reject400', 'reject-mid-bulk', 'bulk-reject']) test(`${fault} proves full rollback before classifying definitely unchanged and releases claim`, async (t) => {
  const h = runtimeHarness(t); await h.prepare(); const preview = await h.preview(command()), before = h.server.snapshot(); h.server.fault = fault;
  const result = await h.execute(preview); assert.equal(result.kind, 'refused-no-write', JSON.stringify(result)); assert.equal(result.reason, 'server-rejected-and-rollback-verified'); assert.equal(result.currentStateStatus, 'unchanged');
  assert.deepEqual(h.server.snapshot(), before); assert.deepEqual(claims(h), []); assert.equal(h.server.bulkCount, 2);
  assert.equal(h.server.record('SYNTHETIC#1').state.value, '草稿'); assert.equal(h.server.record('guard', '102').generation.value, '1');
  const fresh = await h.preview(command()); verified(await h.execute(fresh)); frozen(h); assert.equal(h.server.bulkCount, 3);
});

for (const [drift, mutate, expected] of [
  ['operand observation', (h) => h.server.mutate('SYNTHETIC#1', (row) => { row.composition.value[1].value.dosage.value = '19.000'; row.$revision.value = '2'; }), 'observation-drift'],
  ['actor', (h) => { h.username = 'another-operator'; h.server.actor = 'another-operator'; }, 'operator-drift'],
  ['configuration', (h) => { h.fingerprint = '3'.repeat(64); }, 'configuration-drift'],
  ['source', (h) => writeFileSync(h.configurationRun, '{"changed":true}\n'), 'preview-source-drift'],
  ['implementation', (h) => { h.implementation = '4'.repeat(64); }, 'preview-source-drift'],
  ['expiration', (h) => h.advance(900001), 'preview-expired-or-future'],
]) test(`stale ${drift} refuses before any new bulk submission`, async (t) => {
  const h = runtimeHarness(t); await h.prepare(); const preview = await h.preview(command()); assert.equal(preview.kind, 'previewed'); mutate(h);
  const before = h.server.snapshot(), result = await h.execute(preview);
  assert.equal(result.kind, 'refused', JSON.stringify(result)); assert.equal(result.reason, expected); assert.equal(h.server.bulkCount, 1); assert.deepEqual(h.server.snapshot(), before); assert.deepEqual(claims(h), []);
});

test('input file drift refuses even when the preview semantic payload itself remains unchanged', async (t) => {
  const h = runtimeHarness(t); await h.prepare(); const preview = await h.preview(command()), doc = read(join(preview.run, 'preview.json'));
  const altered = command(); altered.payload.components[1].dosage = '21.000'; writeFileSync(doc.source_paths.input, JSON.stringify(altered));
  const result = await h.execute(preview); assert.equal(result.kind, 'refused'); assert.equal(result.reason, 'preview-source-drift'); assert.equal(h.server.bulkCount, 1);
});

test('last-moment bound source change after observation refuses in the write hook and releases the unsent claim', async (t) => {
  const h = runtimeHarness(t); await h.prepare(); const preview = await h.preview(command()); let guardReads = 0;
  h.server.beforeFetch = ({ url }) => {
    if (url.searchParams.get('query') === 'record_key = "guard" limit 2' && ++guardReads === 2) writeFileSync(h.configurationRun, '{"changed":"during-observation"}\n');
  };
  const result = await h.execute(preview);
  assert.equal(result.kind, 'refused', JSON.stringify(result)); assert.equal(result.reason, 'request-preflight-failed');
  assert.equal(h.server.bulkCount, 1); assert.deepEqual(claims(h), []); assert.equal(h.server.record('SYNTHETIC#1').state.value, '草稿');
});

test('supplied preview digest and immutable output directory prevent accidental evidence replacement', async (t) => {
  const h = runtimeHarness(t); await h.prepare(); const preview = await h.preview(command());
  const result = await h.runner.execute(h.target, preview.run, 'f'.repeat(64));
  assert.equal(result.kind, 'refused'); assert.equal(result.reason, 'preview-digest-mismatch'); assert.equal(h.server.bulkCount, 1);
  const repeated = await h.runner.preview(h.target, { blueprint: h.blueprint, configuration_run: h.configurationRun, input: h.write('repeat-input.json', command()) }, preview.run);
  assert.equal(repeated.kind, 'refused'); assert.equal(repeated.reason, 'run-already-exists'); assert.equal(h.server.bulkCount, 1);
  verified(await h.execute(preview)); frozen(h);
});

for (const artifact of ['verification.json', 'response.json', 'intent.json']) test(`corruption of original ${artifact} prevents historical success and writes nothing`, async (t) => {
  const h = runtimeHarness(t); await h.prepare(); const preview = await h.preview(command()); verified(await h.execute(preview));
  const path = join(preview.run, artifact), document = read(path);
  if (artifact === 'verification.json') document.after.roles.formulas[0].record.composition[0].dosage = '99.999';
  else if (artifact === 'response.json') document.response.results[0].records[0].revision = '99';
  else document.effects_sha = 'a'.repeat(64);
  writeFileSync(path, JSON.stringify(document)); const before = h.server.snapshot();
  const result = await h.runner.verify(h.target, preview.run, h.output('corrupt-history'));
  assert.equal(result.kind, 'refused', JSON.stringify(result)); assert.notEqual(result.operationStatus, 'committed'); assert.equal(h.server.bulkCount, 2); assert.deepEqual(h.server.snapshot(), before);
});

test('reconciled flag cannot manufacture historical proof when original success response has been removed', async (t) => {
  const h = runtimeHarness(t); await h.prepare(); const preview = await h.preview(command()); verified(await h.execute(preview));
  const path = join(preview.run, 'verification.json'), document = read(path); document.response_sha = null; document.reconciled = true;
  writeFileSync(path, JSON.stringify(document)); unlinkSync(join(preview.run, 'response.json'));
  const result = await h.runner.verify(h.target, preview.run, h.output('forged-reconciled'));
  assert.equal(result.kind, 'refused', JSON.stringify(result)); assert.notEqual(result.operationStatus, 'committed'); assert.equal(h.server.bulkCount, 2);
});

test('missing original response requires the reconciled evidence flag as well as matching receipt and effects', async (t) => {
  const h = runtimeHarness(t); await h.prepare(); const preview = await h.preview(command()); h.server.fault = 'postcommit-loss';
  assert.equal((await h.execute(preview)).kind, 'outcome-unknown');
  assert.equal((await h.runner.reconcile(h.target, preview.run, h.output('real-reconcile'))).kind, 'reconciled-committed');
  const path = join(preview.run, 'verification.json'), document = read(path); assert.equal(document.response_sha, null); document.reconciled = false; writeFileSync(path, JSON.stringify(document));
  const result = await h.runner.verify(h.target, preview.run, h.output('missing-reconciled-flag'));
  assert.equal(result.kind, 'refused', JSON.stringify(result)); assert.equal(result.reason, 'missing-original-response'); assert.equal(h.server.bulkCount, 2);
});

for (const fault of ['ignore-state', 'malformed-ack']) test(`${fault} cannot turn a server success into verified success`, async (t) => {
  const h = runtimeHarness(t); await h.prepare(); const preview = await h.preview(command()); h.server.fault = fault;
  const result = await h.execute(preview); assert.equal(result.kind, 'outcome-unknown', JSON.stringify(result)); assert.equal(claims(h).length, 1); assert.equal(h.server.bulkCount, 2);
  assert.ok(!existsSync(join(preview.run, 'verification.json')));
  const verify = await h.runner.verify(h.target, preview.run, h.output('unverified')); assert.equal(verify.kind, 'refused'); assert.equal(verify.reason, 'receipt-without-verified-history');
  const reconcile = await h.runner.reconcile(h.target, preview.run, h.output('incomplete-reconcile')); assert.equal(reconcile.kind, 'outcome-unknown'); assert.equal(h.server.bulkCount, 2); assert.equal(claims(h).length, 1);
});

test('reconciliation after a previously verified run cannot report old effects as current unchanged success', async (t) => {
  const h = runtimeHarness(t); await h.prepare(); const old = await h.preview(command()); verified(await h.execute(old));
  await h.prepare(preparation([payload('LATER')], 'later-inputs'));
  const before = h.server.snapshot(), result = await h.runner.reconcile(h.target, old.run, h.output('old-run-reconcile'));
  assert.notEqual(result.kind, 'reconciled-committed', JSON.stringify(result)); assert.notEqual(result.currentStateStatus, 'unchanged');
  assert.deepEqual(h.server.snapshot(), before); assert.equal(h.server.bulkCount, 3);
});

test('current scope drift refuses verification of an old verified artifact without reading another target', async (t) => {
  const h = runtimeHarness(t); await h.prepare(); const old = await h.preview(command()); verified(await h.execute(old));
  h.scope.space_id = '17'; const count = h.server.calls.length;
  const result = await h.runner.verify(h.target, old.run, h.output('scope-drift'));
  assert.equal(result.kind, 'refused'); assert.equal(result.reason, 'scope-drift'); assert.equal(h.server.calls.length, count); assert.equal(h.server.bulkCount, 2);
  const execute = await h.execute(old); assert.equal(execute.kind, 'refused', JSON.stringify(execute)); assert.equal(execute.reason, 'scope-drift');
  assert.notEqual(execute.operationStatus, 'committed'); assert.notEqual(execute.currentStateStatus, 'unchanged'); assert.equal(h.server.calls.length, count); assert.equal(h.server.bulkCount, 2);
});

test('business rejection is persisted with unchanged complete observations and never creates action receipt', async (t) => {
  const h = runtimeHarness(t), value = payload('INVALID', ['50.000', '50.001']); await h.prepare(preparation([value]));
  const before = h.server.snapshot(), result = await h.preview(command(value));
  assert.equal(result.kind, 'refused-no-write'); assert.equal(result.reason, 'formula-total-exceeded'); assert.equal(result.currentStateStatus, 'unchanged');
  assert.equal(h.server.bulkCount, 1); assert.deepEqual(h.server.snapshot(), before);
  const refusal = read(join(result.run, 'refusal.json')); assert.equal(refusal.before.roles.formulas.length, 1); assert.deepEqual(refusal.after.roles, refusal.before.roles);
});
