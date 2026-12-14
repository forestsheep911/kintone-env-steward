import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, readFileSync, writeFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configuration, expectedPermissions, target, pilotPolicy as policy, requesterCodes } from '../tools/po-entry/configuration.mjs';
import { assertPublishedApps } from '../tools/po-entry/deployment-evidence.mjs';
import { stagePoEntry } from '../tools/po-entry/deployment.mjs';
import { stageNativeEntry } from '../tools/native-request/commissioning/stage.mjs';
import { digest } from '../tools/source-business/pure.mjs';
import { durable, secureDirectory } from '../tools/source-business/store.mjs';

const asset = readFileSync(new URL('../customizations/po-entry/entry.js', import.meta.url));
const people = { members: [{ entity: { type: 'USER', code: policy.executor_code }, isAdmin: true, isImplicit: false }] };
const standard = Object.fromEntries([
  ['Category', 'CATEGORY'], ['Created_datetime', 'CREATED_TIME'], ['Created_by', 'CREATOR'], ['Updated_by', 'MODIFIER'],
  ['Record_number', 'RECORD_NUMBER'], ['Status', 'STATUS'], ['Assignee', 'STATUS_ASSIGNEE'], ['Updated_datetime', 'UPDATED_TIME'],
].map(([code, type]) => [code, { code, type, label: code, ...(['CATEGORY', 'STATUS', 'STATUS_ASSIGNEE'].includes(type) ? { enabled: false } : {}) }]));
const snapshot = { guard: null, roles: {}, manifests: [] };
const settings = (revision) => ({
  fields: { revision, properties: standard },
  layout: { revision, layout: [{ type: 'ROW', fields: [{ code: 'Created_by', type: 'CREATOR' }] }] },
  appPermissions: { revision, rights: [] }, recordPermissions: { revision, rights: [] }, fieldPermissions: { revision, rights: [] },
  customize: { revision, scope: 'ALL', desktop: { js: [], css: [] }, mobile: { js: [], css: [] } },
});

function harness(t, options = {}) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'po-stage-')));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const commissioningRun = secureDirectory(join(workspace, 'commissioning'));
  const stateRoot = secureDirectory(join(workspace, 'state'));
  const output = join(workspace, 'outputs/kintone-env-steward/stage');
  const claimPath = join(stateRoot, 'claims', `${digest(target)}.json`);
  const blueprintPath = join(workspace, 'blueprint.json');
  durable(blueprintPath, {});
  let now = Date.parse('2026-01-01T00:00:00.000Z');
  const clock = { now: () => now, sleep: async (ms) => { now += ms; } };
  const stable = { id: target.space_id, defaultThread: target.thread_id, name: 'PO 佣金核对样本空间', isGuest: false, isPrivate: true, createApp: 'ADMIN' };
  const attached = target.apps.map(({ app_id }) => ({ appId: app_id, threadId: target.thread_id }));
  const live = new Map(target.apps.map(({ app_id }) => [app_id, settings('4')]));
  const drafts = new Map([...live].map(([app, record]) => [app, structuredClone(record)]));
  const originalInbox = settings('1');
  if (options.prepared) {
    const prepared = settings('8');
    const grants = expectedPermissions('Created_by').inbox;
    prepared.fields.properties = { ...standard, ...configuration.properties };
    prepared.layout.layout = [...configuration.layout, ...originalInbox.layout.layout];
    prepared.appPermissions.rights = grants.app;
    prepared.recordPermissions.rights = grants.record;
    prepared.fieldPermissions.rights = grants.field;
    prepared.customize.desktop.js = [{ type: 'FILE',
      file: { fileKey: 'prepared-asset', name: 'entry.js', size: String(asset.length) } }];
    drafts.set('98', prepared);
  }
  const base = {
    space: { stable, attached },
    apps: target.apps.map(({ id, app_id }) => ({ id, app_id, fields: live.get(app_id).fields, layout: live.get(app_id).layout })),
  };
  const baseline = { schema_version: '0.1', kind: 'po-entry-commissioning-baseline', captured_at: new Date(now - (options.expired ? 900001 : 0)).toISOString(),
    target, base, snapshot, audit: [], members: people,
    businessSettings: Object.fromEntries(target.apps.map(({ id, app_id }) => [id,
      Object.fromEntries(Object.entries(live.get(app_id)).filter(([name]) => !['fields','layout'].includes(name)))])),
  };
  const plan = { schema_version: '0.1', kind: 'po-entry-commissioning-plan', target, baseline_sha256: digest(baseline), policy,
    customization_sha256: digest(asset), new_inbox: configuration, permission_targets: expectedPermissions('Created_by'),
    required_members: [{ code: policy.executor_code, admin: true }, ...requesterCodes.map((code) => ({ code, admin: false }))],
  };
  durable(join(commissioningRun, 'plan.json'), plan);
  durable(join(commissioningRun, 'baseline.json'), baseline);
  if (options.legacyDraft) drafts.get('68').appPermissions.revision = '5';

  const calls = [];
  let checks = 0;
  let held = false;
  const deps = {
    stateRoot, clock,
    acquireLock: async () => {
      assert.equal(held, false);
      held = true;
      return { assertHeld: () => assert.ok(held), release: async () => { held = false; } };
    },
    loadBinding: async (args, { write }) => {
      assert.equal(args.expectedOrigin, target.origin);
      assert.equal(write, true);
      return { scope: target, authentication: { username: policy.executor_code, password: 'mock' },
        sourceHashes: { [blueprintPath]: digest(readFileSync(blueprintPath)) } };
    },
    verifyBinding: async () => ({ observation: base }),
    readSnapshot: async () => snapshot,
    readAudit: async () => null,
    createReadTransport: () => async (name, args) => {
      assert.ok(held);
      if (name === 'spaceMembers') {
        checks++;
        if (options.memberDrift && checks > 2) return { members: [...people.members, { entity: { type: 'USER', code: requesterCodes[0] }, isAdmin: false }] };
        return structuredClone(people);
      }
      if (name === 'space') {
        if (options.changeApprovedSource) writeFileSync(blueprintPath, '{"changed":true}');
        return { ...stable, permissions: { createApp: 'ADMIN' }, attachedApps: attached };
      }
      if (name === 'users') return { users: args.codes.map((code) => ({ code, valid: true })) };
      if (name === 'records') {
        if (args.app === '69' && options.auditDrift) return { totalCount: '1', records: [{ changed: true }] };
        return { totalCount: '0', records: [] };
      }
      assert.fail(`Unexpected read ${name}`);
    },
    createSettingsTransport: ({ appId }) => async (name, { app, apps, fileKey }) => {
      assert.ok(held);
      if (name === 'file') {
        assert.equal(appId, '98');
        assert.equal(fileKey, options.prepared ? 'prepared-asset' : 'uploaded-file-key');
        return { sha256: options.badPreparedAsset ? '3'.repeat(64) : digest(asset), size: asset.length };
      }
      if (name === 'deployStatus') {
        assert.deepEqual(apps, [appId]);
        return { apps: [{ app: appId, status: 'SUCCESS' }] };
      }
      assert.equal(app, appId);
      const endpoint = name.startsWith('preview') ? name.slice(7, 8).toLowerCase() + name.slice(8) : name;
      return structuredClone((name.startsWith('preview') ? drafts : live).get(appId)[endpoint]);
    },
    observeEntry: async (client, readSettings, loaded, entry, options) => {
      assert.ok(held);
      assert.equal(options.beforeMembers, true);
      assert.deepEqual(entry.binding, { inbox_app_id: '98', creator_field: 'Created_by' });
      const patched = Object.fromEntries(target.apps.map(({ id, app_id }) => {
        const config = live.get(app_id);
        return [id, { acl: { record: config.recordPermissions, field: config.fieldPermissions }, customize: config.customize }];
      }));
      return { base: { ...base, apps: base.apps.map((current) => ({
        ...current, fields: live.get(current.app_id).fields, layout: live.get(current.app_id).layout,
      })) }, business: patched, metadata: { appId: '98' }, members: [{ code: policy.executor_code, admin: true }] };
    },
    fetcher: async (url, request) => {
      assert.ok(held);
      assert.equal(url.origin, target.origin);
      assert.equal(JSON.parse(readFileSync(join(stateRoot, 'request-clock.json'))).laststart_ms, now);
      assert.ok(calls.length === 0 || now >= calls.at(-1).now + 1000);
      const multipart = request.body instanceof FormData;
      const body = multipart ? request.body : JSON.parse(request.body);
      calls.push({ path: url.pathname, body, now });
      if (options.unknownCreate && calls.length === 1) throw new Error('mock connection lost');
      if (options.rateLimited && calls.length === 1) return new Response('{}', { status: 429, headers: { 'retry-after': '90' } });
      if (url.pathname === '/k/v1/preview/app.json') {
        assert.deepEqual(body, { name: configuration.name, space: 19, thread: 19 });
        drafts.set('98', settings('1'));
        return Response.json({ app: options.returnLegacyId ? '69' : '98', revision: '1' });
      }
      if (url.pathname === '/k/v1/file.json') {
        assert.equal(Buffer.compare(Buffer.from(await body.get('file').arrayBuffer()), asset), 0);
        return Response.json({ fileKey: 'uploaded-file-key' });
      }
      if (url.pathname === '/k/v1/preview/app/deploy.json') {
        assert.deepEqual(body.apps.map(({ app }) => app), ['67', '68', '69', '98']);
        for (const { app, revision } of body.apps) {
          assert.equal(drafts.get(app).fields.revision, revision);
          live.set(app, structuredClone(drafts.get(app)));
        }
        if (options.postDeployDrift) live.get('68').recordPermissions.rights = [{ changed: true }];
        return Response.json({});
      }
      const key = {
        '/k/v1/preview/app/form/fields.json': 'fields', '/k/v1/preview/app/form/layout.json': 'layout',
        '/k/v1/preview/app/acl.json': 'appPermissions', '/k/v1/preview/record/acl.json': 'recordPermissions',
        '/k/v1/preview/field/acl.json': 'fieldPermissions', '/k/v1/preview/app/customize.json': 'customize',
      }[url.pathname];
      const { app, revision, ...patch } = body;
      const old = drafts.get(app);
      assert.equal(old.fields.revision, revision);
      if (key === 'fields') patch.properties = { ...old.fields.properties, ...patch.properties };
      if (key === 'customize') {
        assert.equal(patch.desktop.js[0].file.fileKey, 'uploaded-file-key');
        patch.desktop.js[0].file = { fileKey: 'attached-file-key', name: 'entry.js', size: String(asset.length) };
      }
      const next = String(Number(revision) + 1);
      old[key] = patch;
      for (const value of Object.values(old)) value.revision = next;
      return Response.json({ revision: next });
    },
  };
  const args = { workspace, blueprintPath, configurationRun: '', commissioningRun, expectedPlanSha: digest(plan), output };
  return { args, deps, calls, output, claimPath, stateRoot, plan, originalInbox };
}

test('stages a single request app and only ACL edits on legacy apps before publishing exact revisions', async (t) => {
  const state = harness(t);
  const result = await stagePoEntry(state.args, state.deps);
  assert.deepEqual(result, { kind: 'po-entry-staged', run: state.output, inboxAppId: '98' });
  const legacy = state.calls.filter(({ body }) => ['67', '68', '69'].includes(body.app));
  assert.deepEqual(legacy.map(({ path, body }) => [path, body.app, body.rights]), [
    ['/k/v1/preview/app/acl.json', '67', state.plan.permission_targets.po_group.app],
    ['/k/v1/preview/app/acl.json', '68', state.plan.permission_targets.amount_fact.app],
    ['/k/v1/preview/app/acl.json', '69', state.plan.permission_targets.operation_audit.app],
  ]);
  assert.ok(state.calls.every(({ path }) => !path.includes('members') && !path.includes('records')));
  const names = readdirSync(state.output);
  assert.equal(names.filter((name) => name.endsWith('intent.json')).length, state.calls.length);
  assert.equal(names.filter((name) => name.endsWith('response.json')).length, state.calls.length);
  assert.equal(JSON.parse(readFileSync(join(state.output, 'readback.json'))).kind, 'po-entry-staged-readback');
  assert.equal(existsSync(state.claimPath), false);
});

test('rejects legacy pre-live drift without creating an app or claim', async (t) => {
  const state = harness(t, { legacyDraft: true });
  assert.equal((await stagePoEntry(state.args, state.deps)).reason, 'po-stage-legacy-unpublished-settings');
  assert.equal(existsSync(state.claimPath), false);
  assert.equal(state.calls.length, 0);
});

test('shared commissioning preserves the app and audit boundaries and checks the domain fixture first', async (t) => {
  const common = {
    namespace: 'po', configuration, expectedPermissions, target, pilotPolicy: policy, requesterCodes,
    scriptURL: new URL('../customizations/po-entry/entry.js', import.meta.url),
  };
  const refused = harness(t);
  const guardFailure = Object.assign(new Error('fixture drift'), { code: 'fixture-drift' });
  await assert.rejects(stageNativeEntry({ ...common, assertFixture() { throw guardFailure; } },
    refused.args, refused.deps), guardFailure);
  assert.equal(refused.calls.length, 0);

  const state = harness(t);
  const result = await stageNativeEntry({ ...common, assertFixture(candidate) { assert.deepEqual(candidate, snapshot); } },
    state.args, state.deps);
  assert.deepEqual(result, { kind: 'po-entry-staged', run: state.output, inboxAppId: '98' });
  assert.equal(state.calls.at(-1).path, '/k/v1/preview/app/deploy.json');
  assert.deepEqual(state.calls.at(-1).body.apps.map(({ app }) => app), ['67', '68', '69', '98']);
  assert.ok(state.calls.every(({ path }) => !path.includes('members') && !path.includes('records')));
});

test('shared commissioning can continue an existing inbox without writing its fields, asset, or access again', async (t) => {
  const common = {
    namespace: 'po', configuration, expectedPermissions, target, pilotPolicy: policy, requesterCodes,
    scriptURL: new URL('../customizations/po-entry/entry.js', import.meta.url),
    assertFixture() {},
  };
  for (const badPreparedAsset of [true, false]) {
    const state = harness(t, { prepared: true, badPreparedAsset });
    const owner = { run: 'original-run', nonce: 'a'.repeat(32) };
    secureDirectory(join(state.stateRoot, 'claims'));
    durable(state.claimPath, owner);
    const result = await stageNativeEntry({
      ...common, readRecovery({ resume, claim }) {
        assert.equal(resume, 'original-run');
        assert.deepEqual(claim, owner);
        return { claim, app: '98', initial: state.originalInbox, revision: '8' };
      },
    }, { ...state.args, resume: 'original-run' }, state.deps);
    if (badPreparedAsset) {
      assert.equal(result.reason, 'native-stage-recovery-asset');
      assert.equal(state.calls.length, 0);
      assert.ok(existsSync(state.claimPath));
    } else {
      assert.equal(result.kind, 'po-entry-staged');
      assert.deepEqual(state.calls.map(({ path }) => path), [
        '/k/v1/preview/app/acl.json', '/k/v1/preview/app/acl.json', '/k/v1/preview/app/acl.json',
        '/k/v1/preview/app/deploy.json',
      ]);
      assert.ok(existsSync(join(state.output, 'continuation.json')));
      assert.equal(existsSync(state.claimPath), false);
    }
  }
});

test('detects an audit record drift even with the same business snapshot and guard', async (t) => {
  const state = harness(t, { auditDrift: true });
  assert.equal((await stagePoEntry(state.args, state.deps)).reason, 'po-deployment-business-drift');
  assert.equal(existsSync(state.claimPath), false);
  assert.equal(state.calls.length, 0);
});

test('requires fresh approval and respects the shared business claim', async (t) => {
  const old = harness(t, { expired: true });
  await assert.rejects(stagePoEntry(old.args, old.deps), { code: 'po-stage-baseline-expired' });
  assert.equal(old.calls.length, 0);
  const claimed = harness(t);
  secureDirectory(join(claimed.stateRoot, 'claims'));
  durable(claimed.claimPath, { run: 'business-in-progress' });
  assert.equal((await stagePoEntry(claimed.args, claimed.deps)).reason, 'scope-already-claimed');
  assert.equal(claimed.calls.length, 0);
});

test('retains a claim and never retries when the create response is lost', async (t) => {
  const state = harness(t, { unknownCreate: true });
  const result = await stagePoEntry(state.args, state.deps);
  assert.equal(result.kind, 'staging-stopped');
  assert.equal(state.calls.length, 1);
  assert.equal(existsSync(state.claimPath), true);
  const report = JSON.parse(readFileSync(join(state.output, 'stopped.json')));
  assert.ok(report.effects_possible && report.claim_retained);
  assert.equal((await stagePoEntry(state.args, state.deps)).reason, 'scope-already-claimed');
  assert.equal(state.calls.length, 1);
});

test('stops before follow-up writes when a member joins and persists a 429 retry floor', async (t) => {
  const changed = harness(t, { memberDrift: true });
  assert.equal((await stagePoEntry(changed.args, changed.deps)).reason, 'po-stage-admin-only');
  assert.equal(changed.calls.length, 1);
  assert.equal(existsSync(changed.claimPath), true);
  const limited = harness(t, { rateLimited: true });
  assert.equal((await stagePoEntry(limited.args, limited.deps)).reason, 'rate-limited');
  assert.equal(limited.calls.length, 1);
  assert.equal(existsSync(limited.claimPath), true);
  const clock = JSON.parse(readFileSync(join(limited.stateRoot, 'request-clock.json')));
  assert.equal(clock.blocked_until_ms, clock.laststart_ms + 90000);
});


test('rejects changes to approved source bytes before the first configuration request', async (t) => {
  const state = harness(t, { changeApprovedSource: true });
  const result = await stagePoEntry(state.args, state.deps);
  assert.equal(result.reason, 'po-stage-approved-evidence-drift');
  assert.equal(state.calls.length, 0);
  assert.equal(existsSync(state.claimPath), false);
});

test('does not configure an audit App even if creation returns that App ID', async (t) => {
  const state = harness(t, { returnLegacyId: true });
  assert.equal((await stagePoEntry(state.args, state.deps)).reason, 'po-stage-create-response');
  assert.equal(state.calls.length, 1);
  assert.equal(existsSync(state.claimPath), true);
});

test('retains the recovery claim when a legacy non-App ACL changes after publishing', async (t) => {
  const state = harness(t, { postDeployDrift: true });
  const result = await stagePoEntry(state.args, state.deps);
  assert.equal(result.reason, 'po-deployment-legacy-settings-drift');
  assert.equal(state.calls.at(-1).path, '/k/v1/preview/app/deploy.json');
  assert.equal(existsSync(state.claimPath), true);
  assert.equal(existsSync(join(state.output, 'readback.json')), false);
});

test('enrollment and activation status proof needs all three legacy Apps and the new inbox', () => {
  const apps = ['67', '68', '69', '98'].map((app) => ({ app, status: 'SUCCESS' }));
  assert.doesNotThrow(() => assertPublishedApps({ apps }, '98'));
  for (const invalid of [apps.slice(1), [...apps.slice(1), apps[1]], apps.map((entry, i) => i ? entry : { ...entry, status: 'PROCESSING' })]) {
    assert.throws(() => assertPublishedApps({ apps: invalid }, '98'), { code: 'po-deployment-status-proof' });
  }
});
