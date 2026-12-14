import { homedir } from 'node:os';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { assertLegacySettingsUnchanged, assertPublishedApps, verifyUnchangedRecords } from './readback.mjs';
import { loadBinding } from '../../source-business/binding.mjs';
import { acquireProcessLock } from '../../source-business/process-lock.mjs';
import { createTransport } from '../../source-business/transport.mjs';
import { createReadonlyTransport } from '../../rfq-collaboration-v3/readonly-transport.mjs';
import { canonical, digest, requireBusiness } from '../../source-business/pure.mjs';
import { checkedFile, durable, readJson, newRun, secureDirectory } from '../../source-business/store.mjs';

export async function activateNativeEntry(profile, workspace, blueprintPath, configurationRun, commissioningRun, planSha, app, output, stagedPath) {
  const { namespace, target, configuration, expectedPermissions, pilotPolicy, observeEntry, assertFixture, scriptURL } = profile;
  workspace = realpathSync(workspace);
  requireBusiness(/^[1-9][0-9]*$/.test(app) && !target.apps.some(({ app_id }) => app_id === app), 'native-inbox-id');
  const read = (name) => readJson(checkedFile(workspace, join(commissioningRun, name)));
  const baseline = read('baseline.json');
  const plan = read('plan.json');
  const same = (a, b) => canonical(a) === canonical(b);
  requireBusiness(digest(plan) === planSha && digest(baseline) === plan.baseline_sha256, 'native-commissioning-digest');
  requireBusiness(plan.kind === `${namespace}-entry-commissioning-plan` && baseline.kind === `${namespace}-entry-commissioning-baseline`
    && plan.schema_version === '0.1' && baseline.schema_version === '0.1'
    && same(plan.target, target) && same(baseline.target, target) && same(plan.new_inbox, configuration), 'native-commissioning-target');
  assertFixture(baseline.snapshot);
  const scriptDigest = digest(readFileSync(scriptURL));
  requireBusiness(plan.customization_sha256 === scriptDigest, 'native-commissioning-customization-drift');
  const beforeMembers = stagedPath === 'before-members';
  const stage = beforeMembers ? null : readJson(checkedFile(workspace, stagedPath));
  if (stage) requireBusiness(stage.kind === `${namespace}-entry-staged-readback` && stage.plan_sha256 === planSha
    && same(stage.audit, baseline.audit) && stage.configuration.metadata.appId === app && same(stage.configuration.members, [{ code: plan.policy.executor_code, admin: true }]), 'native-activation-stage-proof');
  if (stage) assertPublishedApps(target, stage.deployment, app);
  const loaded = await loadBinding({ workspace, environmentId: target.environment_id, expectedOrigin: target.origin, blueprintPath, configurationRun });
  requireBusiness(same(plan.policy, pilotPolicy) && pilotPolicy.executor_code === loaded.authentication.username
    && same(loaded.scope, target)
    && same(plan.permission_targets, expectedPermissions('Created_by')), 'native-commissioning-policy');
  const stateRoot = secureDirectory(join(homedir(), '.local/share/kintone-env-steward/source-business'));
  const lock = await acquireProcessLock(join(stateRoot, 'process.lock'));
  try {
    requireBusiness(!existsSync(join(stateRoot, 'claims', `${digest(target)}.json`)), 'native-activation-prior-claim');
    const opts = { origin: target.origin, username: loaded.authentication.username, password: loaded.authentication.password, stateRoot };
    const native = createTransport({ ...opts, beforeWrite: () => requireBusiness(false, 'activation-cannot-write') });
    const readers = new Map([app, ...target.apps.map(({ app_id }) => app_id)].map((appId) => [appId, createReadonlyTransport({ ...opts, appId, beforeWrite: () => lock.assertHeld() })]));
    const settings = (endpoint, params) => readers.get(params.app ?? params.apps?.[0] ?? app)(endpoint, params);
    const client = (endpoint, params) => { lock.assertHeld(); return native(endpoint, params); };
    const binding = { schema_version: '0.1', kind: `${namespace}-entry-binding`, scope_sha256: digest(target),
      inbox_app_id: app, creator_field: 'Created_by', policy: plan.policy,
      customization_sha256: scriptDigest };
    const configurationObservation = await observeEntry(client, settings, loaded, { binding, policy: plan.policy }, { beforeMembers });
    const deployment = { apps: [] };
    for (const appId of [...target.apps.map(({ app_id }) => app_id), app]) {
      const result = await settings('deployStatus', { apps: [appId] });
      requireBusiness(result.apps?.length === 1 && result.apps[0]?.app === appId, 'native-activation-deploy-status');
      deployment.apps.push(result.apps[0]);
    }
    assertPublishedApps(target, deployment, app);
    const requests = await client('records', { app, query: 'limit 1', totalCount: true });
    requireBusiness(requests.totalCount === '0' && same(requests.records, []), 'native-inbox-not-empty-at-activation');
    const { snapshot, audit } = await verifyUnchangedRecords(target, client, loaded, baseline);
    requireBusiness(same(configurationObservation.base.space.stable, baseline.base.space.stable), 'native-activation-space-drift');
    assertLegacySettingsUnchanged(target, configurationObservation, baseline);
    if (beforeMembers) {
      const run = newRun(workspace, output);
      durable(join(run, 'readback.json'), { schema_version: '0.1', kind: `${namespace}-entry-staged-readback`, plan_sha256: planSha, deployment, snapshot, audit, configuration: configurationObservation });
      return { kind: `${namespace}-entry-staged`, run, inboxAppId: app };
    }
    const withoutMembers = ({ members, ...rest }) => rest;
    requireBusiness(same(withoutMembers(stage.configuration), withoutMembers(configurationObservation)), 'native-activation-stage-drift');
    const run = newRun(workspace, output);
    binding.settings_sha256 = digest(configurationObservation);
    durable(join(run, 'readback.json'), { schema_version: '0.1', kind: `${namespace}-entry-activation-readback`, plan_sha256: planSha, deployment, snapshot, audit, configuration: configurationObservation });
    durable(join(run, 'binding.json'), binding);
    return { kind: `${namespace}-entry-activated`, run, inboxAppId: app };
  } finally {
    await lock.release();
  }
}
