import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { loadBinding, verifyBinding } from '../../source-business/binding.mjs';
import { acquireProcessLock } from '../../source-business/process-lock.mjs';
import { createTransport } from '../../source-business/transport.mjs';
import { createReadonlyTransport } from '../../rfq-collaboration-v3/readonly-transport.mjs';
import { canonical, digest, requireBusiness } from '../../source-business/pure.mjs';
import { checkedFile, durable, exclusive, readJson, newRun, releaseOwned, secureDirectory } from '../../source-business/store.mjs';
import { compareSubsystemFields, normalizeSubsystemLayout } from '../../subsystem-configuration.mjs';
import { createDeploymentWriter } from './writer.mjs';
import { assertLegacySettingsUnchanged, assertPublishedApps, verifyUnchangedRecords } from './readback.mjs';

const creatorField = 'Created_by';
const hash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const revision = (value) => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
const settingsNames = ['fields', 'layout', 'appPermissions', 'recordPermissions', 'fieldPermissions', 'customize'];
const systemTypes = ['CATEGORY', 'CREATED_TIME', 'CREATOR', 'MODIFIER', 'RECORD_NUMBER', 'STATUS', 'STATUS_ASSIGNEE', 'UPDATED_TIME'];
const same = (left, right) => left !== undefined && right !== undefined && canonical(left) === canonical(right);
const omitRevision = ({ revision, ...content }) => content;
const sortIds = (items) => [...items].sort((a, b) => a.appId.localeCompare(b.appId));

function fresh(baseline, now) {
  const age = now() - Date.parse(baseline.captured_at);
  requireBusiness(Number.isFinite(age) && age >= 0 && age <= 900000, 'native-stage-baseline-expired');
}

function validatePlan(profile, plan, baseline, expected, script, now) {
  const { namespace, target, configuration, pilotPolicy, requesterCodes, expectedPermissions } = profile;
  const executor = pilotPolicy.executor_code;
  requireBusiness(hash(expected) && digest(plan) === expected && digest(baseline) === plan.baseline_sha256, 'native-commissioning-digest');
  fresh(baseline, now);
  requireBusiness(plan.schema_version === '0.1' && baseline.schema_version === '0.1'
    && plan.kind === `${namespace}-entry-commissioning-plan` && baseline.kind === `${namespace}-entry-commissioning-baseline`
    && same(plan.target, target) && same(baseline.target, target) && same(plan.new_inbox, configuration)
    && plan.customization_sha256 === digest(script), 'native-commissioning-target');
  const policy = pilotPolicy;
  const wantedMembers = [{ code: executor, admin: true }, ...requesterCodes.map((code) => ({ code, admin: false }))];
  profile.assertFixture(baseline.snapshot);
  requireBusiness(same(plan.policy, policy) && same(plan.required_members, wantedMembers)
    && same(plan.permission_targets, expectedPermissions(creatorField)), 'native-commissioning-policy');
}

function adminOnly(executor, { members } = {}) {
  requireBusiness(Array.isArray(members) && members.length === 1 && members[0]?.entity?.type === 'USER'
    && members[0].entity.code === executor && members[0].isAdmin === true && members[0].isImplicit === false, 'native-stage-admin-only');
}

async function draftSettings(settings, app) {
  const drafts = {};
  for (const name of settingsNames) {
    const endpoint = 'preview' + name[0].toUpperCase() + name.slice(1);
    drafts[name] = await settings(endpoint, { app, ...(name === 'fields' ? { lang: 'default' } : {}) });
  }
  return drafts;
}

function expectRevision(settings, expected) {
  requireBusiness(revision(expected) && Object.values(settings).every((value) => value?.revision === expected), 'native-stage-settings-revision');
}

function checkFormDefaults(configuration, initial) {
  const properties = initial.fields?.properties;
  requireBusiness(properties?.[creatorField]?.type === 'CREATOR'
    && same(Object.values(properties).map(({ type }) => type).sort(), systemTypes)
    && Object.entries(properties).every(([code, field]) => field.code === code && !Object.hasOwn(configuration.properties, code)),
  'native-stage-unexpected-initial-fields');
  const layout = normalizeSubsystemLayout(initial.layout?.layout);
  requireBusiness(layout.every((row) => row.type === 'ROW' && row.fields.every(({ code, type }) => properties[code]?.type === type)),
    'native-stage-unexpected-initial-layout');
  return [...configuration.layout, ...layout];
}

function checkPublishedTarget(target, raw, baseline, newApp = null) {
  const { stable, attached } = baseline.base.space;
  requireBusiness(same({ id: raw.id, defaultThread: raw.defaultThread, name: raw.name, isGuest: raw.isGuest,
    isPrivate: raw.isPrivate, createApp: raw.permissions?.createApp }, stable) && Array.isArray(raw.attachedApps), 'native-stage-space-drift');
  const actual = sortIds(raw.attachedApps.map(({ appId, threadId }) => ({ appId, threadId })));
  const extended = newApp && sortIds([...attached, { appId: newApp, threadId: target.thread_id }]);
  requireBusiness(same(actual, attached) || extended && same(actual, extended), 'native-stage-space-drift');
}

function checkPreviewInbox(configuration, draft, initial, layout, grants, rev, scriptSize) {
  expectRevision(draft, rev);
  const { properties } = draft.fields;
  const originals = Object.fromEntries(Object.keys(initial.fields.properties).map((key) => [key, properties[key]]));
  requireBusiness(same(originals, initial.fields.properties), 'native-stage-inbox-native-drift');
  compareSubsystemFields(Object.fromEntries(Object.entries(properties).filter(([key]) => !Object.hasOwn(originals, key))), configuration.properties);
  requireBusiness(same(normalizeSubsystemLayout(draft.layout.layout), layout)
    && same(draft.appPermissions.rights, grants.app) && same(draft.recordPermissions.rights, grants.record) && same(draft.fieldPermissions.rights, grants.field),
  'native-stage-inbox-preview-drift');
  const js = draft.customize.desktop?.js;
  requireBusiness(draft.customize.scope === 'ALL' && Array.isArray(js) && js.length === 1
    && js[0].type === 'FILE' && typeof js[0].file?.fileKey === 'string' && js[0].file.fileKey.length > 0
    && js[0].file.name === 'entry.js' && String(js[0].file.size) === String(scriptSize)
    && same(draft.customize.desktop?.css, []) && same(draft.customize.mobile?.js, []) && same(draft.customize.mobile?.css, []),
  'native-stage-inbox-preview-script');
}

export async function stageNativeEntry(profile, { workspace, blueprintPath, configurationRun, commissioningRun, expectedPlanSha, output, resume }, deps = {}) {
  const { namespace, target, configuration, pilotPolicy, requesterCodes, observeEntry, scriptURL } = profile;
  const executor = pilotPolicy.executor_code;
  workspace = realpathSync(workspace);
  const json = (name) => readJson(checkedFile(workspace, join(commissioningRun, name)));
  const plan = json('plan.json');
  const baseline = json('baseline.json');
  const now = deps.clock?.now ?? Date.now;
  const script = readFileSync(scriptURL);
  validatePlan(profile, plan, baseline, expectedPlanSha, script, now);
  const loaded = await (deps.loadBinding ?? loadBinding)({
    workspace, blueprintPath, configurationRun, environmentId: target.environment_id, expectedOrigin: target.origin,
  }, { write: true });
  requireBusiness(same(loaded.scope, target) && loaded.authentication.username === executor, 'native-stage-binding-target');
  const root = secureDirectory(deps.stateRoot ?? join(homedir(), '.local/share/kintone-env-steward/source-business'));
  const claimPath = join(secureDirectory(join(root, 'claims')), `${digest(target)}.json`);
  const lock = await (deps.acquireLock ?? acquireProcessLock)(join(root, 'process.lock'));
  let run;
  let releaseClaim;
  let effectsPossible = false;
  let newApp;
  try {
    let recovered;
    if (resume) {
      requireBusiness(typeof profile.readRecovery === 'function' && existsSync(claimPath), 'native-stage-recovery-not-available');
      recovered = profile.readRecovery({ workspace, resume, plan, baseline, claim: readJson(claimPath), script });
      newApp = recovered.app;
    } else requireBusiness(!existsSync(claimPath), 'scope-already-claimed');
    const transportOptions = {
      origin: target.origin, username: executor, password: loaded.authentication.password, stateRoot: root,
      clock: deps.clock, fetcher: deps.fetcher, beforeWrite: () => requireBusiness(false, 'native-stage-read-only'),
    };
    const read = (deps.createReadTransport ?? createTransport)(transportOptions);
    const client = (name, args) => { lock.assertHeld(); return read(name, args); };
    const readers = new Map();
    const settings = (name, args) => {
      const app = String(args.app ?? args.apps?.[0] ?? newApp);
      requireBusiness([newApp, ...target.apps.map(({ app_id }) => app_id)].includes(app), 'native-stage-settings-app-scope');
      if (!readers.has(app)) readers.set(app, (deps.createSettingsTransport ?? createReadonlyTransport)({
        ...transportOptions, appId: app, beforeWrite: () => lock.assertHeld(),
      }));
      return readers.get(app)(name, args);
    };
    const verified = await (deps.verifyBinding ?? verifyBinding)(client, loaded);
    requireBusiness(same(verified.observation, baseline.base), 'native-stage-original-config-drift');
    const members = await client('spaceMembers', { id: target.space_id });
    adminOnly(executor, members);
    requireBusiness(same(members, baseline.members), 'native-stage-membership-drift');
    const codes = [executor, ...requesterCodes];
    const accounts = await client('users', { codes });
    requireBusiness(Array.isArray(accounts.users) && accounts.users.length === codes.length && codes.every((code) =>
      accounts.users.filter((user) => user.code === code && user.valid === true).length === 1), 'native-stage-account-inactive');
    const snapshot = () => verifyUnchangedRecords(target, client, loaded, baseline, {
      readRecords: deps.readSnapshot, readGuard: deps.readAudit,
    });
    await snapshot();

    const original = new Map();
    for (const { id, app_id: app } of target.apps) {
      const base = baseline.base.apps.find((item) => item.id === id && item.app_id === app);
      requireBusiness(base && baseline.businessSettings[id], 'native-stage-baseline-incomplete');
      const live = { fields: base.fields, layout: base.layout };
      for (const name of settingsNames.slice(2)) {
        live[name] = await settings(name, { app });
        requireBusiness(same(live[name], baseline.businessSettings[id][name]), 'native-stage-legacy-live-drift');
      }
      const draft = await draftSettings(settings, app);
      requireBusiness(same(live, draft), 'native-stage-legacy-unpublished-settings');
      expectRevision(draft, draft.fields.revision);
      original.set(app, draft);
    }

    fresh(baseline, now);
    const existingLayout = recovered && checkFormDefaults(configuration, recovered.initial);
    const grants = plan.permission_targets.inbox;
    if (recovered) {
      const prior = await draftSettings(settings, newApp);
      checkPreviewInbox(configuration, prior, recovered.initial, existingLayout, grants, recovered.revision, script.length);
      const uploaded = prior.customize.desktop.js[0].file;
      const result = await settings('file', { fileKey: uploaded.fileKey });
      requireBusiness(result.sha256 === digest(script) && result.size === script.length, 'native-stage-recovery-asset');
    }
    run = newRun(workspace, output);
    const claim = recovered?.claim ?? { schema_version: '0.1', kind: `${namespace}-entry-staging-claim`, scope_sha: digest(target),
      plan_sha256: expectedPlanSha, run, nonce: randomBytes(16).toString('hex') };
    if (recovered) {
      const continuation = { schema_version: '0.1', kind: `${namespace}-entry-continuation`, claim_sha: digest(claim),
        plan_sha: expectedPlanSha, original_run: claim.run, run, app: newApp };
      durable(join(run, 'continuation.json'), continuation);
      exclusive(join(root, 'claims', `continuation-${claim.nonce}.json`), continuation);
      effectsPossible = true;
      releaseClaim = () => releaseOwned(claimPath, claim);
    } else {
      releaseClaim = exclusive(claimPath, claim);
      durable(join(run, 'claim.json'), claim);
    }
    let sequence = 0;
    const log = (kind, data) => {
      if (kind === 'intent') effectsPossible = true;
      durable(join(run, `${String(++sequence).padStart(3, '0')}-${kind}.json`), { schema_version: '0.1', kind, time: new Date(now()).toISOString(), ...data });
    };
    const writer = createDeploymentWriter(target, { ...transportOptions, lock, log, preparedApp: newApp });
    const write = async (step, body) => {
      adminOnly(executor, await client('spaceMembers', { id: target.space_id }));
      checkPublishedTarget(target, await client('space', { id: target.space_id }), baseline, newApp);
      fresh(baseline, now);
      requireBusiness(same(readJson(claimPath), claim) && digest(json('plan.json')) === expectedPlanSha
        && digest(json('baseline.json')) === plan.baseline_sha256 && digest(readFileSync(scriptURL)) === plan.customization_sha256
        && Object.entries(loaded.sourceHashes).every(([path, sha]) => digest(readFileSync(checkedFile(workspace, path))) === sha),
      'native-stage-approved-evidence-drift');
      lock.assertHeld();
      return writer(step, body);
    };
    const change = async (step, app, current, patch) => {
      const result = await write(step, { app, revision: current, ...patch });
      requireBusiness(Object.keys(result).length === 1 && revision(result.revision) && BigInt(result.revision) === BigInt(current) + 1n, 'native-stage-write-revision');
      return result.revision;
    };

    let rev = recovered?.revision;
    if (!recovered) {
      const created = await write('create', { name: configuration.name, space: Number(target.space_id), thread: Number(target.thread_id) });
      newApp = created.app;
      const initial = await draftSettings(settings, newApp);
      expectRevision(initial, created.revision);
      const layout = checkFormDefaults(configuration, initial);
      log('initial', { app: newApp, settings: initial });
      rev = await change('fields', newApp, created.revision, { properties: configuration.properties });
      rev = await change('layout', newApp, rev, { layout });
      rev = await change('appAcl', newApp, rev, { rights: grants.app });
      rev = await change('recordAcl', newApp, rev, { rights: grants.record });
      rev = await change('fieldAcl', newApp, rev, { rights: grants.field });
      const upload = await write('upload', script);
      requireBusiness(Object.keys(upload).length === 1 && typeof upload.fileKey === 'string' && upload.fileKey.length > 0 && upload.fileKey.length <= 1024, 'native-stage-upload-response');
      rev = await change('customize', newApp, rev, { scope: 'ALL', desktop: { js: [{ type: 'FILE', file: { fileKey: upload.fileKey } }], css: [] }, mobile: { js: [], css: [] } });
      const inboxPreview = await draftSettings(settings, newApp);
      checkPreviewInbox(configuration, inboxPreview, initial, layout, grants, rev, script.length);
    }

    const apps = [];
    for (const { id, app_id: app } of target.apps) {
      const old = original.get(app);
      requireBusiness(same(old, await draftSettings(settings, app)), 'native-stage-legacy-draft-drift');
      const rights = plan.permission_targets[id].app;
      const next = await change('appAcl', app, old.appPermissions.revision, { rights });
      const draft = await draftSettings(settings, app);
      expectRevision(draft, next);
      requireBusiness(same(draft.appPermissions.rights, rights) && settingsNames.filter((name) => name !== 'appPermissions')
        .every((name) => same(omitRevision(draft[name]), omitRevision(old[name]))), 'native-stage-legacy-preview-drift');
      apps.push({ app, revision: next });
    }
    apps.push({ app: newApp, revision: rev });
    requireBusiness(same(await write('deploy', { apps }), {}), 'native-stage-deploy-response');
    const deployment = { apps: [] };
    for (const { app } of apps) {
      let status;
      for (let attempt = 0; attempt < 20; attempt++) {
        const answer = await settings('deployStatus', { apps: [app] });
        requireBusiness(answer.apps?.length === 1 && answer.apps[0].app === app
          && ['PROCESSING', 'SUCCESS', 'FAIL'].includes(answer.apps[0].status), 'native-stage-deploy-status');
        status = answer.apps[0];
        if (status.status !== 'PROCESSING') break;
      }
      requireBusiness(status?.status === 'SUCCESS', 'native-stage-deploy-not-successful');
      deployment.apps.push(status);
    }

    assertPublishedApps(target, deployment, newApp);
    const binding = { inbox_app_id: newApp, creator_field: creatorField };
    const configurationObservation = await (deps.observeEntry ?? observeEntry)(client, settings, loaded,
      { binding, policy: plan.policy }, { beforeMembers: true });
    const requests = await client('records', { app: newApp, query: 'limit 1', totalCount: true });
    const { snapshot: after, audit } = await snapshot();
    assertLegacySettingsUnchanged(target, configurationObservation, baseline);
    requireBusiness(requests.totalCount === '0' && same(requests.records, [])
      && same(configurationObservation.base.space.stable, baseline.base.space.stable), 'native-stage-business-after-drift');
    durable(join(run, 'readback.json'), { schema_version: '0.1', kind: `${namespace}-entry-staged-readback`, plan_sha256: expectedPlanSha,
      deployment, snapshot: after, audit, configuration: configurationObservation });
    releaseClaim();
    releaseClaim = undefined;
    return { kind: `${namespace}-entry-staged`, run, inboxAppId: newApp };
  } catch (error) {
    if (run) {
      durable(join(run, 'stopped.json'), { schema_version: '0.1', kind: `${namespace}-entry-stage-stopped`, plan_sha256: expectedPlanSha,
        reason: reason(error), effects_possible: effectsPossible, claim_retained: !!releaseClaim && effectsPossible,
        ...(newApp ? { inbox_app_id: newApp } : {}),
        recovery: effectsPossible
          ? `Keep Space ${target.space_id} administrator-only. Inspect the exact recorded intents, responses, app settings and deployment status before recovery. A timeout does not establish that creation failed.`
          : 'No configuration intent was saved. Recheck the plan and current state before retrying with a new output directory.',
      });
    }
    if (releaseClaim && !effectsPossible) releaseClaim();
    return { kind: 'staging-stopped', reason: reason(error), ...(run ? { run } : {}), ...(newApp ? { inboxAppId: newApp } : {}) };
  } finally {
    await lock.release();
  }
}

export function reason(error) {
  return typeof error?.code === 'string' && /^[A-Za-z0-9-]+$/.test(error.code) ? error.code : 'local-operation-failed';
}
