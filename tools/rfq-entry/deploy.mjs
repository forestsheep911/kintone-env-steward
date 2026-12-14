import { readFileSync, writeFileSync, openSync, closeSync, fsyncSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import Ajv2020 from 'ajv/dist/2020.js';
import { loadBinding, verifyBinding } from '../source-business/binding.mjs';
import { acquireProcessLock } from '../source-business/process-lock.mjs';
import { createTransport } from '../source-business/transport.mjs';
import { checkedFile, durable, existingRun, newRun, readJson, secureDirectory } from '../source-business/store.mjs';
import { digest, requireBusiness } from '../source-business/pure.mjs';
import { normalizeSubsystemLayout, same } from '../subsystem-configuration.mjs';
import { RFQ_ENTRY_CONFIGURATION, desiredPermissions, checkConfiguration } from './configuration.mjs';
import { verifyBasePermissions } from './binding.mjs';

const schemaNames = ['policy', 'binding', 'configuration-preview', 'configuration-evidence'];
const validators = Object.fromEntries(schemaNames.map((name) => [name, new Ajv2020({ strict: true }).compile(JSON.parse(readFileSync(new URL(`../../plugins/kintone-env-steward/skills/kintone-env-steward/references/rfq-entry-${name}.schema.json`, import.meta.url))))]));
const validate = (name, value) => requireBusiness(validators[name](value), `invalid-${name}`);
const PILOT_POLICY = Object.freeze({ requester_codes: ['steward_test_requester'], operator_code: 'steward_test_operator', reviewer_code: 'steward_test_reviewer' });
const ORIGIN = 'https://ndxlpzp2vhiq.cybozu.com';
const id = (value) => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
const revision = (value) => typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value);
const rawSha = (path) => digest(readFileSync(path));
function implementation() {
  return digest(['deploy.mjs', 'configuration.mjs', 'binding.mjs', '../source-business/transport.mjs', '../source-business/binding.mjs', '../source-business/pure.mjs', '../source-business/store.mjs', '../source-business/process-lock.mjs', '../subsystem-configuration.mjs', '../../package-lock.json', ...schemaNames.map((name) => `../../plugins/kintone-env-steward/skills/kintone-env-steward/references/rfq-entry-${name}.schema.json`)].map((path) => ({ path, sha: digest(readFileSync(new URL(path, import.meta.url))) })));
}
function ensureFresh(iso, now) { const age = now - Date.parse(iso); requireBusiness(Number.isFinite(age) && age >= 0 && age <= 900000, 'stale-preview-or-capacity'); }
function validateCapacity(capacity, loaded, now) {
  const keys = ['schema_version', 'origin', 'captured_at', 'app_limit', 'app_count', 'coverage', 'source_url', 'app_ids'];
  requireBusiness(capacity && Object.keys(capacity).length === keys.length && keys.every((key) => Object.hasOwn(capacity, key)), 'capacity-shape');
  requireBusiness(capacity.schema_version === '0.1' && capacity.origin === ORIGIN && capacity.coverage === 'complete-including-undeployed' && capacity.source_url === `${ORIGIN}/k/admin/app/index`, 'capacity-target');
  requireBusiness(Number.isSafeInteger(capacity.app_limit) && Number.isSafeInteger(capacity.app_count) && capacity.app_count >= 0 && capacity.app_limit > capacity.app_count && Array.isArray(capacity.app_ids) && capacity.app_ids.length === capacity.app_count && capacity.app_ids.every(id) && new Set(capacity.app_ids).size === capacity.app_ids.length && loaded.scope.apps.every((app) => capacity.app_ids.includes(app.app_id)), 'capacity-invalid');
  ensureFresh(capacity.captured_at, now);
}
function targetCheck(loaded) {
  requireBusiness(loaded.scope.origin === ORIGIN && loaded.scope.space_id === '17' && loaded.scope.thread_id === '17' && loaded.scope.system_id === 'nonstandard_rfq' && same(loaded.scope.apps.map((app) => app.app_id).sort(), ['61', '62', '63']) && loaded.authentication.username === 'moreish337@tutamail.com', 'entry-target-mismatch');
}
function initialCheck(initial, createRevision) {
  requireBusiness(initial.fields?.revision === createRevision && initial.layout?.revision === createRevision && initial.fields.properties, 'initial-revision-mismatch');
  const properties = initial.fields.properties;
  const wanted = ['RECORD_NUMBER', 'CREATOR', 'CREATED_TIME', 'MODIFIER', 'UPDATED_TIME', 'STATUS', 'STATUS_ASSIGNEE', 'CATEGORY'];
  requireBusiness(same(Object.values(properties).map((field) => field.type).sort(), wanted.sort()), 'unexpected-initial-fields');
  for (const [code, field] of Object.entries(properties)) {
    requireBusiness(field.code === code && !Object.hasOwn(RFQ_ENTRY_CONFIGURATION.properties, code) && Object.keys(field).every((key) => ['type', 'code', 'label', 'noLabel', 'enabled'].includes(key)), 'unexpected-initial-field');
    if (['STATUS', 'CATEGORY', 'STATUS_ASSIGNEE'].includes(field.type)) requireBusiness(field.enabled === false || (field.type === 'STATUS_ASSIGNEE' && field.enabled === undefined), 'unexpected-system-feature');
  }
  const creator = Object.values(properties).filter((field) => field.type === 'CREATOR');
  requireBusiness(creator.length === 1, 'creator-field-missing');
  const layout = normalizeSubsystemLayout(initial.layout.layout);
  requireBusiness(layout.every((row) => row.type === 'ROW' && row.fields.every((field) => properties[field.code]?.type === field.type)), 'initial-layout-mismatch');
  return { creatorField: creator[0].code, layout };
}
async function identityAndMembers(client) {
  const actor = await client('users', { codes: ['moreish337@tutamail.com'] });
  requireBusiness(Array.isArray(actor.users) && actor.users.length === 1 && actor.users[0].code === 'moreish337@tutamail.com' && actor.users[0].valid === true, 'runtime-identity-unverified');
  const response = await client('spaceMembers', { id: '17' });
  const expected = [{ code: 'moreish337@tutamail.com', admin: true }, ...['steward_test_requester', 'steward_test_operator', 'steward_test_reviewer'].map((code) => ({ code, admin: false }))].sort((a,b) => a.code.localeCompare(b.code));
  requireBusiness(Array.isArray(response.members), 'space-membership-drift');
  const members = response.members.map((member) => ({ code: member.entity?.type === 'USER' ? member.entity.code : '', admin: member.isAdmin })).sort((a,b) => a.code.localeCompare(b.code));
  requireBusiness(same(members, expected), 'space-membership-drift');
  return members;
}
function checkExtendedSpace(space, loaded, appId, allowUnpublished = false) {
  const scope = loaded.scope;
  requireBusiness(space?.id === scope.space_id && space.defaultThread === scope.thread_id && space.name === loaded.model.name && space.isGuest === false && space.isPrivate === true && space.permissions?.createApp === 'ADMIN' && Array.isArray(space.attachedApps), 'space-drift');
  const actual = space.attachedApps.map((a) => ({ appId: a.appId, threadId: a.threadId })).sort((a,b) => a.appId.localeCompare(b.appId));
  const expected = [...scope.apps.map((app) => ({ appId: app.app_id, threadId: scope.thread_id })), { appId, threadId: scope.thread_id }].sort((a,b) => a.appId.localeCompare(b.appId));
  const baseline = scope.apps.map((app) => ({ appId: app.app_id, threadId: scope.thread_id })).sort((a,b) => a.appId.localeCompare(b.appId));
  requireBusiness(same(actual, expected) || (allowUnpublished && same(actual, baseline)), 'space-membership-drift');
}
export function createRfqEntryDeployer(dependencies = {}) {
  const now = dependencies.now ?? Date.now;
  const stateRoot = secureDirectory(resolve(dependencies.stateRoot ?? join(homedir(), '.local/share/kintone-env-steward/source-business')));
  const factory = dependencies.transport ?? createTransport;
  async function session(loaded, work, readOnly = false) {
    const lock = await acquireProcessLock(join(stateRoot, 'process.lock'));
    try {
      const client = factory({ origin: ORIGIN, username: loaded.authentication.username, password: loaded.authentication.password, stateRoot, profile: 'rfq-entry-configuration/0.2', entryOrigin: ORIGIN, ...(dependencies.fetch ? { fetcher: dependencies.fetch } : {}), ...(dependencies.clock ? { clock: dependencies.clock } : {}), beforeWrite: async () => { lock.assertHeld(); requireBusiness(!readOnly, 'preview-cannot-write'); } });
      return await work(client, lock);
    } finally { await lock.release(); }
  }
  async function load(target, sources, write = false) {
    const loaded = await (dependencies.loadBinding ?? loadBinding)({ ...target, blueprintPath: sources.blueprint, configurationRun: sources.configurationRun }, { write, ...(dependencies.env ? { env: dependencies.env } : {}) });
    targetCheck(loaded);
    const capacityPath = checkedFile(loaded.workspace, sources.capacityEvidence), capacity = readJson(capacityPath);
    validateCapacity(capacity, loaded, now());
    return { loaded, capacityPath, capacity };
  }
  async function preview(target, sources, output) {
    try {
      const { loaded, capacityPath, capacity } = await load(target, sources);
      return await session(loaded, async (client) => {
        const observed = await (dependencies.verifyBinding ?? verifyBinding)(client, loaded);
        const members = await identityAndMembers(client);
        const basePermissions = await (dependencies.verifyBasePermissions ?? verifyBasePermissions)(client, loaded, PILOT_POLICY);
        const doc = { schema_version: '0.2', kind: 'rfq-entry-configuration-preview', created_at: new Date(now()).toISOString(), origin: ORIGIN, space_id: '17', thread_id: '17', base_scope_sha: digest(loaded.scope), existing_app_ids: loaded.scope.apps.map((app) => app.app_id).sort(), capacity_path: capacityPath, capacity_sha: rawSha(capacityPath), source_hashes: loaded.sourceHashes, space_sha: digest(observed.observation.space), members_sha: digest(members), base_permissions_sha: digest(basePermissions), configuration_sha: digest(RFQ_ENTRY_CONFIGURATION), implementation_sha: implementation(), creator_executor: 'moreish337@tutamail.com', recovery: 'stop-preserve-private-no-delete' };
        validate('configuration-preview', doc); validateCapacity(capacity, loaded, now());
        const run = newRun(loaded.workspace, output);
        durable(join(run, 'configuration.json'), RFQ_ENTRY_CONFIGURATION); durable(join(run, 'preview.json'), doc);
        return { kind: 'previewed', run, previewSha256: digest(doc) };
      }, true);
    } catch (error) { return { kind: 'refused', reason: error.code ?? 'local-io-failure' }; }
  }
  async function execute(target, sources, runPath, expectedPreviewSha) {
    let journal, pending = false, appId, run;
    function event(eventName, detail = {}) { writeFileSync(journal, `${JSON.stringify({ event: eventName, ...detail })}\n`); fsyncSync(journal); }
    try {
      const { loaded, capacityPath, capacity } = await load(target, sources, true);
      run = existingRun(loaded.workspace, runPath);
      const approved = readJson(join(run, 'preview.json')); validate('configuration-preview', approved);
      requireBusiness(digest(approved) === expectedPreviewSha && approved.schema_version === '0.2' && approved.kind === 'rfq-entry-configuration-preview', 'preview-digest-mismatch');
      ensureFresh(approved.created_at, now());
      requireBusiness(approved.origin === ORIGIN && approved.space_id === '17' && approved.thread_id === '17' && approved.base_scope_sha === digest(loaded.scope) && same(approved.existing_app_ids, ['61','62','63']) && approved.capacity_path === capacityPath && approved.capacity_sha === rawSha(capacityPath) && same(approved.source_hashes, loaded.sourceHashes) && approved.configuration_sha === digest(RFQ_ENTRY_CONFIGURATION) && approved.implementation_sha === implementation() && same(readJson(join(run, 'configuration.json')), RFQ_ENTRY_CONFIGURATION), 'preview-source-drift');
      return await session(loaded, async (client, lock) => {
        const observed = await (dependencies.verifyBinding ?? verifyBinding)(client, loaded); requireBusiness(digest(observed.observation.space) === approved.space_sha, 'preview-space-drift');
        requireBusiness(digest(await identityAndMembers(client)) === approved.members_sha, 'space-membership-drift');
        requireBusiness(digest(await (dependencies.verifyBasePermissions ?? verifyBasePermissions)(client, loaded, PILOT_POLICY)) === approved.base_permissions_sha, 'base-permissions-drift');
        validateCapacity(capacity, loaded, now());
        const claimDir = secureDirectory(join(stateRoot, 'rfq-entry-deployments'));
        durable(join(claimDir, `${digest({ origin: ORIGIN, space_id: '17', purpose: 'rfq-entry' })}.json`), { run, preview_sha: expectedPreviewSha, origin: ORIGIN, space_id: '17' });
        journal = openSync(join(run, 'journal.jsonl'), 'wx', 0o600); event('run-started', { preview_sha: expectedPreviewSha });
        const write = async (endpoint, body) => {
          lock.assertHeld(); ensureFresh(approved.created_at, now()); validateCapacity(capacity, loaded, now());
          requireBusiness(digest(await identityAndMembers(client)) === approved.members_sha, 'space-membership-drift');
          requireBusiness(digest(await (dependencies.verifyBasePermissions ?? verifyBasePermissions)(client, loaded, PILOT_POLICY)) === approved.base_permissions_sha, 'base-permissions-drift');
          const current = await load(target, sources, true);
          requireBusiness(same(current.loaded.scope, loaded.scope) && same(current.loaded.sourceHashes, loaded.sourceHashes) && current.loaded.authentication.username === loaded.authentication.username && current.loaded.authentication.password === loaded.authentication.password, 'environment-or-credential-drift');
          if (appId) checkExtendedSpace(await client('space', { id: '17' }), loaded, appId, true);
          else requireBusiness(digest((await (dependencies.verifyBinding ?? verifyBinding)(client, loaded)).observation.space) === approved.space_sha, 'preview-space-drift');
          requireBusiness(rawSha(capacityPath) === approved.capacity_sha && Object.entries(loaded.sourceHashes).every(([path, sha]) => rawSha(path) === sha) && implementation() === approved.implementation_sha, 'preview-source-drift');
          event('write-intent', { endpoint, request_sha256: digest(body), ...(appId ? { app_id: appId } : {}) }); pending = true;
          const result = await client(endpoint, body); event('write-result', { endpoint, result, result_sha256: digest(result), ...(appId ? { app_id: appId } : {}) });
          if (endpoint === 'entryCreate') requireBusiness(result && same(Object.keys(result).sort(), ['app', 'revision']) && id(result.app) && revision(result.revision) && !capacity.app_ids.includes(result.app), 'invalid-create-result');
          else if (endpoint === 'entryDeploy') requireBusiness(same(result, {}), 'invalid-deploy-result');
          else requireBusiness(result && same(Object.keys(result), ['revision']) && revision(result.revision) && BigInt(result.revision) === BigInt(body.revision) + 1n, 'invalid-write-revision');
          pending = false; return result;
        };
        const created = await write('entryCreate', { name: RFQ_ENTRY_CONFIGURATION.name, space: 17, thread: 17 });
        requireBusiness(created && same(Object.keys(created).sort(), ['app', 'revision']) && id(created.app) && revision(created.revision) && !capacity.app_ids.includes(created.app), 'invalid-create-result');
        appId = created.app; client.bindEntryApp(created);
        const initial = { fields: await client('entryPreviewFields', { app: appId, lang: 'default' }), layout: await client('entryPreviewLayout', { app: appId }) };
        const native = initialCheck(initial, created.revision); durable(join(run, 'initial.json'), initial); event('initial-observed', { app_id: appId, initial_sha256: rawSha(join(run, 'initial.json')) });
        checkExtendedSpace(await client('space', { id: '17' }), loaded, appId, true);
        let rev = created.revision;
        const next = async (endpoint, body) => { const result = await write(endpoint, { app: appId, ...body, revision: rev }); requireBusiness(result && same(Object.keys(result), ['revision']) && revision(result.revision) && BigInt(result.revision) === BigInt(rev) + 1n, 'invalid-write-revision'); rev = result.revision; };
        await next('entryAddFields', { properties: RFQ_ENTRY_CONFIGURATION.properties });
        await next('entrySetLayout', { layout: [...RFQ_ENTRY_CONFIGURATION.layout, ...native.layout] });
        const rights = desiredPermissions(native.creatorField);
        await next('entryAppPermissions', { rights: rights.app }); await next('entryRecordPermissions', { rights: rights.record }); await next('entryFieldPermissions', { rights: rights.field });
        const deployed = await write('entryDeploy', { apps: [{ app: appId, revision: rev }] }); requireBusiness(same(deployed, {}), 'invalid-deploy-result');
        let status;
        for (let i = 0; i < 30; i++) { status = await client('entryDeployStatus', { apps: [appId] }); requireBusiness(status?.apps?.length === 1 && status.apps[0].app === appId && ['PROCESSING', 'SUCCESS', 'FAIL'].includes(status.apps[0].status), 'invalid-deploy-status'); if (status.apps[0].status !== 'PROCESSING') break; }
        requireBusiness(status.apps[0].status === 'SUCCESS', 'deployment-not-successful');
        const readback = { initial, status, space: await client('space', { id: '17' }), metadata: await client('metadata', { id: appId }), fields: await client('fields', { app: appId, lang: 'default' }), layout: await client('layout', { app: appId }), appPermissions: await client('appPermissions', { app: appId }), recordPermissions: await client('recordPermissions', { app: appId }), fieldPermissions: await client('fieldPermissions', { app: appId }) };
        checkExtendedSpace(readback.space, loaded, appId); await checkConfiguration(readback, { appId, spaceId: '17', threadId: '17', creatorField: native.creatorField });
        durable(join(run, 'readback.json'), readback); event('configuration-verified', { app_id: appId, readback_sha: rawSha(join(run, 'readback.json')) }); closeSync(journal); journal = undefined;
        const evidence = { schema_version: '0.2', kind: 'rfq-entry-configuration-evidence', status: 'configuration-verified', origin: ORIGIN, space_id: '17', thread_id: '17', app_id: appId, preview_sha: expectedPreviewSha, creator_field: native.creatorField, configuration_sha: digest(RFQ_ENTRY_CONFIGURATION), journal_sha: rawSha(join(run, 'journal.jsonl')), readback_sha: rawSha(join(run, 'readback.json')) };
        validate('configuration-evidence', evidence); durable(join(run, 'evidence.json'), evidence);
        const policy = { schema_version:'0.2', kind:'rfq-entry-policy', origin: ORIGIN, space_id:'17', thread_id:'17', base_scope_sha:digest(loaded.scope), inbox_app_id:appId, executor_code:'moreish337@tutamail.com', requester_codes:['steward_test_requester'], operator_code:'steward_test_operator', reviewer_code:'steward_test_reviewer', policy_version:'rfq-pilot-0.2' };
        validate('policy', policy); durable(join(run, 'policy.json'), policy);
        const binding = { schema_version:'0.2', kind:'rfq-entry-binding', origin:ORIGIN, space_id:'17', thread_id:'17', base_scope_sha:digest(loaded.scope), inbox_app_id:appId, creator_field:native.creatorField, policy_sha:digest(policy), deployment_run:run, preview_sha:expectedPreviewSha };
        validate('binding', binding); durable(join(run, 'entry-binding.json'), binding);
        return { kind: 'configuration-verified', run, appId, binding: join(run, 'entry-binding.json'), policy: join(run, 'policy.json') };
      });
    } catch (error) {
      if (journal !== undefined) { try { event('stopped', { reason: error.code ?? 'local-io-failure', outcome_unknown: pending, ...(appId ? { app_id: appId } : {}) }); closeSync(journal); } catch {} }
      return { kind: 'stopped', reason: error.code ?? 'local-io-failure', outcome_unknown: pending, ...(appId ? { appId } : {}), ...(run ? { run } : {}) };
    }
  }
  return { preview, execute };
}
