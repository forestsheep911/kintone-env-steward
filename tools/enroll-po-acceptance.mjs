import { homedir } from 'node:os';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { observeEntry } from './po-entry/binding.mjs';
import { assertPublishedApps, verifyUnchangedRecords } from './po-entry/deployment-evidence.mjs';
import { pilotPolicy, requesterCodes, target } from './po-entry/configuration.mjs';
import { loadBinding } from './source-business/binding.mjs';
import { acquireProcessLock } from './source-business/process-lock.mjs';
import { createTransport } from './source-business/transport.mjs';
import { createReadonlyTransport } from './rfq-collaboration-v3/readonly-transport.mjs';
import { canonical, digest, requireBusiness } from './source-business/pure.mjs';
import { atomic, checkedFile, durable, exclusive, readJson, newRun, secureDirectory } from './source-business/store.mjs';

const usage = 'Usage: node tools/enroll-po-acceptance.mjs <workspace> <blueprint> <original-configuration-run> <staged-readback> <staged-sha256> <output>';
const ok = (value) => value && canonical(value) === '{}';
const same = (a, b) => canonical(a) === canonical(b);

if (process.argv.length === 3 && process.argv[2] === '--help') {
  console.log(usage);
} else if (process.argv.length !== 8) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    console.log(JSON.stringify(await enroll(...process.argv.slice(2))));
  } catch (error) {
    console.log(JSON.stringify({ kind: 'enrollment-stopped', reason: typeof error.code === 'string' && /^[a-z0-9-]+$/.test(error.code) ? error.code : 'local-operation-failed' }));
    process.exitCode = 1;
  }
}

async function enroll(workspace, blueprintPath, configurationRun, stagedFile, expected, output) {
  workspace = realpathSync(workspace);
  const path = checkedFile(workspace, stagedFile);
  const stage = readJson(path);
  requireBusiness(/^[a-f0-9]{64}$/.test(expected) && digest(stage) === expected && stage.kind === 'po-entry-staged-readback', 'po-enrollment-stage-proof');
  const app = stage.configuration.metadata.appId;
  requireBusiness(typeof app === 'string' && /^[1-9][0-9]*$/.test(app) && target.apps.every(({ app_id }) => app_id !== app), 'po-enrollment-app');
  assertPublishedApps(stage.deployment, app);
  const age = Date.now() - Date.parse(stage.snapshot.captured_at);
  requireBusiness(Number.isFinite(age) && age >= 0 && age <= 900000, 'po-enrollment-stage-expired');
  const loaded = await loadBinding({ workspace, environmentId: target.environment_id, expectedOrigin: target.origin, blueprintPath, configurationRun }, { write: true });
  const executor = loaded.authentication.username;
  requireBusiness(executor === pilotPolicy.executor_code && same(stage.configuration.members, [{ code: executor, admin: true }])
    && same(loaded.scope, target), 'po-enrollment-target');
  const entry = { binding: { inbox_app_id: app, creator_field: 'Created_by' }, policy: pilotPolicy };
  const stateRoot = secureDirectory(join(homedir(), '.local/share/kintone-env-steward/source-business'));
  const claimPath = join(secureDirectory(join(stateRoot, 'claims')), `${digest(target)}.json`);
  const lock = await acquireProcessLock(join(stateRoot, 'process.lock'));
  try {
    requireBusiness(!existsSync(claimPath), 'po-enrollment-prior-claim');
    const options = { origin: target.origin, username: executor, password: loaded.authentication.password, stateRoot };
    const native = createTransport({ ...options, beforeWrite: () => requireBusiness(false, 'po-enrollment-read-only') });
    const readers = new Map([app, ...target.apps.map(({ app_id }) => app_id)].map((appId) => [appId, createReadonlyTransport({ ...options, appId, beforeWrite: () => lock.assertHeld() })]));
    const settings = (endpoint, params) => readers.get(params.app ?? params.apps?.[0] ?? app)(endpoint, params);
    const client = (endpoint, args) => { lock.assertHeld(); return native(endpoint, args); };
    const before = await observeEntry(client, settings, loaded, entry, { beforeMembers: true });
    requireBusiness(same(before, stage.configuration), 'po-enrollment-configuration-drift');
    const requests = await client('records', { app, query: 'limit 1', totalCount: true });
    requireBusiness(requests.totalCount === '0' && same(requests.records, []), 'po-inbox-not-empty-at-enrollment');
    await verifyUnchangedRecords(client, loaded, stage);
    const codes = [executor, ...requesterCodes];
    const { users } = await client('users', { codes });
    requireBusiness(users.length === codes.length && codes.every((code) => users.filter((user) => user.code === code && user.valid === true).length === 1), 'po-enrollment-account-inactive');
    const request = { id: target.space_id, members: codes.map((code) => ({ entity: { type: 'USER', code }, isAdmin: code === executor })) };
    const run = newRun(workspace, output);
    const claim = { schema_version: '0.1', kind: 'po-enrollment-claim', scope_sha: digest(target), stage_sha: expected, run };
    const release = exclusive(claimPath, claim);
    let attempted = false;
    try {
      durable(join(run, 'intent.json'), { schema_version: '0.1', kind: 'po-enrollment-intent', stage_sha: expected, request });
      const last = await client('spaceMembers', { id: target.space_id });
      requireBusiness(last.members?.length === 1 && last.members[0].entity?.type === 'USER'
        && last.members[0].entity.code === executor && last.members[0].isAdmin === true && last.members[0].isImplicit === false, 'po-enrollment-membership-drift');
      const clock = join(stateRoot, 'request-clock.json');
      const lastClock = readJson(checkedFile(stateRoot, clock));
      const now = Date.now();
      requireBusiness(lastClock.blocked_until_ms === undefined || now >= lastClock.blocked_until_ms, 'rate-limit-blocked');
      const delay = Math.max(0, lastClock.laststart_ms + 1000 - now);
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      lock.assertHeld();
      requireBusiness(digest(readJson(path)) === expected && Date.now() - Date.parse(stage.snapshot.captured_at) <= 900000
        && same(readJson(claimPath), claim)
        && Object.entries(loaded.sourceHashes).every(([file, sha]) => digest(readFileSync(checkedFile(workspace, file))) === sha), 'po-enrollment-stage-drift');
      const started = Date.now();
      atomic(clock, { laststart_ms: started });
      attempted = true;
      const response = await fetch(new URL('/k/v1/space/members.json', target.origin), {
        method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { 'X-Cybozu-Authorization': Buffer.from(`${executor}:${loaded.authentication.password}`).toString('base64'), 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      });
      if (response.status === 429) {
        const retry = response.headers.get('retry-after') ?? '';
        const wait = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
        atomic(clock, { laststart_ms: started, blocked_until_ms: Math.min(Number.MAX_SAFE_INTEGER, Date.now() + Math.max(1000, Number.isNaN(wait) ? 60000 : wait)) });
      }
      requireBusiness(response.ok && !response.redirected, 'po-enrollment-unconfirmed');
      const reader = response.body?.getReader();
      const chunks = [];
      let size = 0;
      if (reader) {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > 1024) {
              void reader.cancel().catch(() => {});
              requireBusiness(false, 'po-enrollment-response-size');
            }
            chunks.push(value);
          }
        } finally {
          reader.releaseLock();
        }
      }
      const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requireBusiness(ok(result), 'po-enrollment-response-shape');
      durable(join(run, 'response.json'), { schema_version: '0.1', kind: 'po-enrollment-response', stage_sha: expected, result });
      const after = await observeEntry(client, settings, loaded, entry);
      const omitMembers = ({ members, ...rest }) => rest;
      requireBusiness(same(omitMembers(after), omitMembers(before)), 'po-enrollment-readback-drift');
      const { snapshot, audit } = await verifyUnchangedRecords(client, loaded, stage);
      durable(join(run, 'verification.json'), { schema_version: '0.1', kind: 'po-enrollment-verified',
        stage_sha: expected, members: after.members, snapshot, audit });
      release();
      return { kind: 'po-members-verified', run, inboxAppId: app };
    } catch (error) {
      durable(join(run, 'stopped.json'), {
        schema_version: '0.1', kind: 'po-enrollment-stopped', stage_sha: expected,
        reason: typeof error.code === 'string' && /^[a-z0-9-]+$/.test(error.code) ? error.code : 'local-operation-failed',
        attempted, claim_retained: attempted,
      });
      if (!attempted) release();
      throw error;
    }
  } finally {
    await lock.release();
  }
}
