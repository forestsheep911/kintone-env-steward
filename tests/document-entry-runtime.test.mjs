import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as domain from '../tools/source-business/domains/controlled-document-release.mjs';
import { fakeKintone } from './fixtures/source-business-runtime-fake.mjs';
import { digest } from '../tools/source-business/pure.mjs';
import { guardRecord } from '../tools/source-business/transaction.mjs';
import { auditApp } from '../tools/source-business/model.mjs';
import { encodeRecord } from '../tools/source-business/native.mjs';
import { createDocumentEntryRunner } from '../tools/document-entry/runtime.mjs';
import { candidates, configuration, documentNumber, documentType, pilotPolicy, resultFields, target } from '../tools/document-entry/configuration.mjs';

const [firstKey, nextKey] = Object.keys(candidates);
const initialDate = '2026-11-18', obsoleteDate = '2026-11-19';
const fields = values => Object.fromEntries(Object.entries(values).map(([code, value]) => [code, { value }]));

function fixture(t) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'document-native-')));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const output = join(workspace, 'outputs', 'kintone-env-steward');
  mkdirSync(output, { recursive: true });
  const files = Object.fromEntries(['blueprint', 'configuration_run', 'entry_binding']
    .map(name => [name, join(output, name + '.json')]));
  for (const path of Object.values(files)) writeFileSync(path, '{}');
  const hashes = Object.fromEntries(Object.values(files).map(path => [path, digest(Buffer.from('{}'))]));
  let epoch = Date.parse(obsoleteDate + 'T03:00:00Z');
  const clock = { now: () => epoch, sleep: async ms => { epoch += ms; } };
  const apps = new Map([['73', domain.definition.apps[0]], ['74', domain.definition.apps[1]], ['75', auditApp()],
    ['104', { fields: Object.values(configuration.properties) }]]);
  const server = fakeKintone(clock, { apps, origin: target.origin, listRequestedUsers: true });
  const familyKey = pilotPolicy.family_key;
  const records = domain.prepare({
    families: [{ document_number: documentNumber, document_type: documentType, title: '合成规程' }],
    draft_versions: Object.entries(candidates).map(([record_key, candidate]) =>
      ({ record_key, family_key: familyKey, version_name: candidate.name, content_digest: candidate.digest })),
  });
  for (const { record, role } of records) {
    const app = role === 'family' ? '73' : '74';
    server.seed(app, encodeRecord(apps.get(app), record));
  }
  server.seed('75', encodeRecord(auditApp(), guardRecord(target, { guard: null })));
  const runner = createDocumentEntryRunner({
    stateRoot: join(workspace, 'state'), now: clock.now, clock, fetch: server.fetch, implementationDigest: () => '9'.repeat(64),
    loadBinding: async () => ({ workspace, scope: target, domain, model: domain.definition,
      sourcePaths: { blueprint: files.blueprint, configuration_run: files.configuration_run },
      sourceHashes: { [files.blueprint]: hashes[files.blueprint], [files.configuration_run]: hashes[files.configuration_run] },
      authentication: { username: pilotPolicy.executor_code, password: 'mock' } }),
    loadEntryBinding: async () => ({ binding: { inbox_app_id: '104', creator_field: 'Created_by' },
      policy: pilotPolicy, sourcePaths: { entry_binding: files.entry_binding },
      sourceHashes: { [files.entry_binding]: hashes[files.entry_binding] } }),
    verifyEntryBinding: async () => ({ fingerprint: 'f'.repeat(64) }),
  });
  const executionTarget = { workspace, environmentId: target.environment_id, expectedOrigin: target.origin };
  const state = () => ({ family: server.record(familyKey, '73'), first: server.record(firstKey, '74'), next: server.record(nextKey, '74') });
  function submit(key, action, date, options = {}) {
    const version = server.record(key, '74'), { family } = state();
    const release = action === 'document.release';
    const inputs = {
      action, family_id: family.$id.value, family_revision: family.$revision.value,
      version_id: version.$id.value, version_revision: version.$revision.value, business_date: date,
      content_digest: version.content_digest.value, reason: release ? '' : '文件已替换', ...options.fields,
    };
    return server.seed('104', fields({ ...inputs, ...Object.fromEntries(resultFields.map(key => [key, ''])) }),
      options.actor ?? (release ? pilotPolicy.publisher_code : pilotPolicy.obsoleting_code));
  }
  const preview = (id, label) => runner.preview(executionTarget, { ...files, commandRecordId: id }, join(output, label));
  const execute = planned => runner.execute(executionTarget, planned.run, planned.previewSha256);
  const apply = async (id, label) => {
    const plan = await preview(id, label);
    assert.equal(plan.kind, 'previewed', JSON.stringify(plan));
    const result = await execute(plan);
    assert.equal(result.kind, 'business-action-verified', JSON.stringify(result));
    return plan;
  };
  return { server, state, submit, preview, execute, apply,
    reconcile: planned => runner.reconcile(executionTarget, planned.run, join(output, 'reconciliation')) };
}

test('publisher releases the first candidate, maintainer voids it, and publisher activates A without rewriting old history', async (t) => {
  const f = fixture(t);
  const stale = f.submit(nextKey, 'document.release', obsoleteDate);
  const first = await f.apply(f.submit(firstKey, 'document.release', initialDate), 'first');
  assert.equal(f.state().first.version_label.value, '-');
  assert.equal(f.state().family.active_version_key.value, firstKey);
  const active = await f.preview(f.submit(nextKey,'document.release', obsoleteDate), 'active-refusal');
  assert.equal(active.refusal, 'active-version-exists', JSON.stringify(active));
  assert.equal(active.requests, 1);
  assert.equal((await f.execute(active)).kind, 'business-refusal-verified');
  assert.equal(f.state().family.active_version_key.value, firstKey);

  const modifyId = f.submit(firstKey, 'document.obsolete', obsoleteDate);
  await f.apply(modifyId, 'obsolete');
  const withoutActive = f.state();
  assert.equal(withoutActive.family.active_version_key.value, '');
  assert.equal(withoutActive.family.last_released_version_key.value, firstKey);
  assert.equal(withoutActive.first.state.value, 'obsolete');
  assert.equal(withoutActive.first.content_digest.value, candidates[firstKey].digest);
  assert.equal(f.server.records('104').find(row => row.$id.value === modifyId).result_status.value, '已作废');

  const past = await f.preview(f.submit(nextKey,'document.release', initialDate), 'past');
  assert.equal(past.refusal, 'document-date-order', JSON.stringify(past));
  assert.equal((await f.execute(past)).kind, 'business-refusal-verified');
  await f.apply(f.submit(nextKey, 'document.release', obsoleteDate), 'next');
  const current = f.state();
  assert.equal(current.family.active_version_key.value, nextKey);
  assert.equal(current.next.predecessor_version_key.value, firstKey);
  assert.equal(current.next.version_label.value, 'A');
  assert.deepEqual(current.first, withoutActive.first);
  assert.equal((await f.execute(first)).currentStateStatus, 'changed');

  const rejected = await f.preview(stale, 'stale');
  assert.equal(rejected.refusal, 'document-stale-target', JSON.stringify(rejected));
  assert.equal(rejected.requests, 1);
  assert.equal((await f.execute(rejected)).kind, 'business-refusal-verified');
  assert.deepEqual(f.state(), current);
});

test('native Creator controls each action, and response loss does not repeat publication', async (t) => {
  const f = fixture(t);
  const wrong = await f.preview(f.submit(firstKey, 'document.release', initialDate, { actor: pilotPolicy.obsoleting_code }), 'wrong-actor');
  assert.equal(wrong.reason, 'document-requester-role', JSON.stringify(wrong));
  const tampered = await f.preview(f.submit(firstKey, 'document.release', initialDate,
    { fields: { content_digest: '1'.repeat(64) } }), 'wrong-content');
  assert.equal(tampered.reason, 'document-target-outside-pilot', JSON.stringify(tampered));
  assert.equal(f.server.bulkCount, 0);
  const evidence = await f.preview(f.submit(firstKey, 'document.release', initialDate), 'attempt');
  f.server.fault = 'postcommit-loss';
  assert.equal((await f.execute(evidence)).kind, 'outcome-unknown');
  assert.equal((await f.reconcile(evidence)).kind, 'reconciled-committed');
  assert.equal(f.state().family.active_version_key.value, firstKey);
  assert.equal(f.server.bulkCount, 1);
});
