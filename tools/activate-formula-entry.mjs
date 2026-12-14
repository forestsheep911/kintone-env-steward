import { homedir } from 'node:os';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { observeEntry } from './formula-entry/binding.mjs';
import { configuration, expectedPermissions, target } from './formula-entry/configuration.mjs';
import { loadBinding } from './source-business/binding.mjs';
import { readSnapshot } from './source-business/runtime.mjs';
import { observationDigest } from './source-business/evidence.mjs';
import { acquireProcessLock } from './source-business/process-lock.mjs';
import { createTransport } from './source-business/transport.mjs';
import { createReadonlyTransport } from './rfq-collaboration-v3/readonly-transport.mjs';
import { canonical, digest, requireBusiness } from './source-business/pure.mjs';
import { checkedFile, durable, readJson, newRun, secureDirectory } from './source-business/store.mjs';

const usage = 'Usage: node tools/activate-formula-entry.mjs <workspace> <blueprint> <original-configuration-run> <commissioning-run> <plan-sha256> <inbox-app-id> <output> <before-members|staged-readback-path>';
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
  requireBusiness(/^[1-9][0-9]*$/.test(app) && !target.apps.some(({ app_id }) => app_id === app), 'formula-inbox-id');
  const read = (name) => readJson(checkedFile(workspace, join(commissioningRun, name)));
  const baseline = read('baseline.json');
  const plan = read('plan.json');
  const same = (a, b) => canonical(a) === canonical(b);
  requireBusiness(digest(plan) === planSha && digest(baseline) === plan.baseline_sha256, 'formula-commissioning-digest');
  requireBusiness(plan.kind === 'formula-entry-commissioning-plan' && baseline.kind === 'formula-entry-commissioning-baseline'
    && plan.schema_version === '0.1' && baseline.schema_version === '0.1'
    && same(plan.target, target) && same(baseline.target, target) && same(plan.new_inbox, configuration), 'formula-commissioning-target');
  const scriptDigest = digest(readFileSync(new URL('../customizations/formula-entry/entry.js', import.meta.url)));
  requireBusiness(plan.customization_sha256 === scriptDigest, 'formula-commissioning-customization-drift');
  const beforeMembers = stagedPath === 'before-members';
  const stage = beforeMembers ? null : readJson(checkedFile(workspace, stagedPath));
  if (stage) requireBusiness(stage.kind === 'formula-entry-staged-readback' && stage.plan_sha256 === planSha
    && stage.configuration.metadata.appId === app && same(stage.configuration.members, [{ code: plan.policy.executor_code, admin: true }]), 'formula-activation-stage-proof');
  const loaded = await loadBinding({ workspace, environmentId: target.environment_id, expectedOrigin: target.origin, blueprintPath, configurationRun });
  requireBusiness(plan.policy.executor_code === loaded.authentication.username
    && same(plan.policy.requester_codes, ['steward_test_requester', 'steward_test_operator'])
    && same(plan.permission_targets, expectedPermissions(plan.policy, 'Created_by')), 'formula-commissioning-policy');
  const stateRoot = secureDirectory(join(homedir(), '.local/share/kintone-env-steward/source-business'));
  const lock = await acquireProcessLock(join(stateRoot, 'process.lock'));
  try {
    const opts = { origin: target.origin, username: loaded.authentication.username, password: loaded.authentication.password, stateRoot };
    const native = createTransport({ ...opts, beforeWrite: () => requireBusiness(false, 'activation-cannot-write') });
    const readers = new Map([app, ...target.apps.map(({ app_id }) => app_id)].map((appId) => [appId, createReadonlyTransport({ ...opts, appId, beforeWrite: () => lock.assertHeld() })]));
    const settings = (endpoint, params) => readers.get(params.app ?? app)(endpoint, params);
    const client = (endpoint, params) => { lock.assertHeld(); return native(endpoint, params); };
    const binding = { schema_version: '0.1', kind: 'formula-entry-binding', scope_sha256: digest(target),
      inbox_app_id: app, creator_field: 'Created_by', policy: plan.policy,
      customization_sha256: scriptDigest };
    const configurationObservation = await observeEntry(client, settings, loaded, { binding, policy: plan.policy }, { beforeMembers });
    const status = await settings('deployStatus', { apps: [app] });
    requireBusiness(status.apps?.length === 1 && status.apps[0].app === app && status.apps[0].status === 'SUCCESS', 'formula-inbox-deploy-status');
    const requests = await client('records', { app, query: 'limit 1', totalCount: true });
    requireBusiness(requests.totalCount === '0' && same(requests.records, []), 'formula-inbox-not-empty-at-activation');
    const snapshot = await readSnapshot(client, loaded);
    requireBusiness(observationDigest(snapshot) === observationDigest(baseline.snapshot), 'formula-activation-business-drift');
    requireBusiness(same(configurationObservation.base.space.stable, baseline.base.space.stable), 'formula-activation-space-drift');
    const run = newRun(workspace, output);
    if (beforeMembers) {
      durable(join(run, 'readback.json'), { schema_version: '0.1', kind: 'formula-entry-staged-readback', plan_sha256: planSha, deployment: status, snapshot, configuration: configurationObservation });
      return { kind: 'formula-entry-staged', run, inboxAppId: app };
    }
    const withoutMembers = ({ members, ...rest }) => rest;
    requireBusiness(same(withoutMembers(stage.configuration), withoutMembers(configurationObservation)), 'formula-activation-stage-drift');
    binding.settings_sha256 = digest(configurationObservation);
    durable(join(run, 'readback.json'), { schema_version: '0.1', kind: 'formula-entry-activation-readback', plan_sha256: planSha, deployment: status, snapshot, configuration: configurationObservation });
    durable(join(run, 'binding.json'), binding);
    return { kind: 'formula-entry-activated', run, inboxAppId: app };
  } finally {
    await lock.release();
  }
}
