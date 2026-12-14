import { homedir } from 'node:os';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { observeEntry } from './po-entry/binding.mjs';
import { assertLegacySettingsUnchanged, assertPublishedApps, verifyUnchangedRecords } from './po-entry/deployment-evidence.mjs';
import { configuration, expectedPermissions, target, pilotPolicy } from './po-entry/configuration.mjs';
import { loadBinding } from './source-business/binding.mjs';
import { acquireProcessLock } from './source-business/process-lock.mjs';
import { createTransport } from './source-business/transport.mjs';
import { createReadonlyTransport } from './rfq-collaboration-v3/readonly-transport.mjs';
import { canonical, digest, requireBusiness } from './source-business/pure.mjs';
import { checkedFile, durable, readJson, newRun, secureDirectory } from './source-business/store.mjs';

const usage = 'Usage: node tools/activate-po-entry.mjs <workspace> <blueprint> <original-configuration-run> <commissioning-run> <plan-sha256> <inbox-app-id> <output> <before-members|staged-readback-path>';
if (process.argv.length === 3 && process.argv[2] === '--help') {
  console.log(usage);
} else if (process.argv.length !== 10) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    console.log(JSON.stringify(await activate(...process.argv.slice(2))));
  } catch (error) {
    console.log(JSON.stringify({ kind: 'activation-refused', reason: typeof error.code === 'string' && /^[a-z0-9-]+$/.test(error.code) ? error.code : 'local-operation-failed' }));
    process.exitCode = 1;
  }
}

async function activate(workspace, blueprintPath, configurationRun, commissioningRun, planSha, app, output, stagedPath) {
  workspace = realpathSync(workspace);
  requireBusiness(/^[1-9][0-9]*$/.test(app) && !target.apps.some(({ app_id }) => app_id === app), 'po-inbox-id');
  const read = (name) => readJson(checkedFile(workspace, join(commissioningRun, name)));
  const baseline = read('baseline.json');
  const plan = read('plan.json');
  const same = (a, b) => canonical(a) === canonical(b);
  requireBusiness(digest(plan) === planSha && digest(baseline) === plan.baseline_sha256, 'po-commissioning-digest');
  requireBusiness(plan.kind === 'po-entry-commissioning-plan' && baseline.kind === 'po-entry-commissioning-baseline'
    && plan.schema_version === '0.1' && baseline.schema_version === '0.1'
    && same(plan.target, target) && same(baseline.target, target) && same(plan.new_inbox, configuration), 'po-commissioning-target');
  const scriptDigest = digest(readFileSync(new URL('../customizations/po-entry/entry.js', import.meta.url)));
  requireBusiness(plan.customization_sha256 === scriptDigest, 'po-commissioning-customization-drift');
  const beforeMembers = stagedPath === 'before-members';
  const stage = beforeMembers ? null : readJson(checkedFile(workspace, stagedPath));
  if (stage) requireBusiness(stage.kind === 'po-entry-staged-readback' && stage.plan_sha256 === planSha
    && same(stage.audit, baseline.audit) && stage.configuration.metadata.appId === app && same(stage.configuration.members, [{ code: plan.policy.executor_code, admin: true }]), 'po-activation-stage-proof');
  if (stage) assertPublishedApps(stage.deployment, app);
  const loaded = await loadBinding({ workspace, environmentId: target.environment_id, expectedOrigin: target.origin, blueprintPath, configurationRun });
  requireBusiness(same(plan.policy, pilotPolicy) && pilotPolicy.executor_code === loaded.authentication.username
    && same(loaded.scope, target)
    && same(plan.permission_targets, expectedPermissions('Created_by')), 'po-commissioning-policy');
  const stateRoot = secureDirectory(join(homedir(), '.local/share/kintone-env-steward/source-business'));
  const lock = await acquireProcessLock(join(stateRoot, 'process.lock'));
  try {
    requireBusiness(!existsSync(join(stateRoot, 'claims', `${digest(target)}.json`)), 'po-activation-prior-claim');
    const opts = { origin: target.origin, username: loaded.authentication.username, password: loaded.authentication.password, stateRoot };
    const native = createTransport({ ...opts, beforeWrite: () => requireBusiness(false, 'activation-cannot-write') });
    const readers = new Map([app, ...target.apps.map(({ app_id }) => app_id)].map((appId) => [appId, createReadonlyTransport({ ...opts, appId, beforeWrite: () => lock.assertHeld() })]));
    const settings = (endpoint, params) => readers.get(params.app ?? params.apps?.[0] ?? app)(endpoint, params);
    const client = (endpoint, params) => { lock.assertHeld(); return native(endpoint, params); };
    const binding = { schema_version: '0.1', kind: 'po-entry-binding', scope_sha256: digest(target),
      inbox_app_id: app, creator_field: 'Created_by', policy: plan.policy,
      customization_sha256: scriptDigest };
    const configurationObservation = await observeEntry(client, settings, loaded, { binding, policy: plan.policy }, { beforeMembers });
    const deployment = { apps: [] };
    for (const appId of [...target.apps.map(({ app_id }) => app_id), app]) {
      const result = await settings('deployStatus', { apps: [appId] });
      requireBusiness(result.apps?.length === 1 && result.apps[0]?.app === appId, 'po-activation-deploy-status');
      deployment.apps.push(result.apps[0]);
    }
    assertPublishedApps(deployment, app);
    const requests = await client('records', { app, query: 'limit 1', totalCount: true });
    requireBusiness(requests.totalCount === '0' && same(requests.records, []), 'po-inbox-not-empty-at-activation');
    const { snapshot, audit } = await verifyUnchangedRecords(client, loaded, baseline);
    requireBusiness(same(configurationObservation.base.space.stable, baseline.base.space.stable), 'po-activation-space-drift');
    assertLegacySettingsUnchanged(configurationObservation, baseline);
    if (beforeMembers) {
      const run = newRun(workspace, output);
      durable(join(run, 'readback.json'), { schema_version: '0.1', kind: 'po-entry-staged-readback', plan_sha256: planSha, deployment, snapshot, audit, configuration: configurationObservation });
      return { kind: 'po-entry-staged', run, inboxAppId: app };
    }
    const withoutMembers = ({ members, ...rest }) => rest;
    requireBusiness(same(withoutMembers(stage.configuration), withoutMembers(configurationObservation)), 'po-activation-stage-drift');
    const run = newRun(workspace, output);
    binding.settings_sha256 = digest(configurationObservation);
    durable(join(run, 'readback.json'), { schema_version: '0.1', kind: 'po-entry-activation-readback', plan_sha256: planSha, deployment, snapshot, audit, configuration: configurationObservation });
    durable(join(run, 'binding.json'), binding);
    return { kind: 'po-entry-activated', run, inboxAppId: app };
  } finally {
    await lock.release();
  }
}
