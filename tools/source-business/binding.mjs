import { readFileSync, realpathSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { compileSubsystemCatalog, compareSubsystemFields, normalizeSubsystemLayout } from '../subsystem-configuration.mjs';
import { subsystemDigest } from '../subsystem-deployment.mjs';
import { parseStrictJson } from '../strict-json.mjs';
import { parseYaml } from '../../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/yaml-lite.mjs';
import { resolveMcpEnvironment } from '../../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/readonly-runtime.mjs';
import { loadDomain } from './registry.mjs';
import { catalogFor, validateDefinition, validateBlueprint } from './model.mjs';
import { canonical, digest, requireBusiness, uniqueValues } from './pure.mjs';
import { checkedFile, readJson, existingRun } from './store.mjs';

const equal = (left, right) => canonical(left) === canonical(right);
const id = (value) => { requireBusiness(typeof value === 'string' && /^[1-9][0-9]*$/.test(value), 'invalid-binding-native-id'); return value; };
const revision = (value) => { requireBusiness(typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value), 'invalid-configuration-revision'); return value; };
const systemTypes = ['RECORD_NUMBER', 'CREATOR', 'CREATED_TIME', 'MODIFIER', 'UPDATED_TIME', 'STATUS', 'STATUS_ASSIGNEE', 'CATEGORY'];
function systemDefaults(native, compiled) {
  requireBusiness(native && native.properties && equal(Object.values(native.properties).map((field) => field.type).sort(), [...systemTypes].sort()), 'invalid-original-system-defaults');
  for (const [code, field] of Object.entries(native.properties)) {
    requireBusiness(field.code === code && !Object.hasOwn(compiled.properties, code) && Object.keys(field).every((key) => ['type', 'code', 'label', 'noLabel', 'enabled'].includes(key)), 'invalid-original-system-defaults');
    if (['STATUS', 'STATUS_ASSIGNEE', 'CATEGORY'].includes(field.type)) requireBusiness(field.enabled === false || (field.type === 'STATUS_ASSIGNEE' && field.enabled === undefined), 'unexpected-system-feature');
  }
  const layout = normalizeSubsystemLayout(native.layout);
  requireBusiness(layout.every((row) => row.type === 'ROW' && row.fields.every((field) => native.properties[field.code]?.type === field.type)), 'invalid-original-system-layout');
}
function configurationSchema(native, compiled, defaults) {
  requireBusiness(native && native.fields && native.layout && revision(native.fields.revision) === revision(native.layout.revision), 'configuration-revision-mismatch');
  const properties = native.fields.properties;
  requireBusiness(properties && typeof properties === 'object', 'invalid-configuration-fields');
  const system = Object.fromEntries(Object.entries(properties).filter(([code]) => Object.hasOwn(defaults.properties, code)));
  const declared = Object.fromEntries(Object.entries(properties).filter(([code]) => !Object.hasOwn(defaults.properties, code)));
  requireBusiness(equal(system, defaults.properties), 'configuration-system-fields-changed');
  compareSubsystemFields(declared, compiled.properties);
  requireBusiness(equal(normalizeSubsystemLayout(native.layout.layout), [...compiled.layout, ...defaults.layout]), 'configuration-layout-mismatch');
}
function appMetadata(metadata, app, scope) {
  requireBusiness(metadata && metadata.appId === app.app_id && metadata.name === app.compiled.name && metadata.spaceId === scope.space_id && metadata.threadId === scope.thread_id, 'configuration-app-binding-mismatch');
}
function spaceObservation(raw, scope, name, additionalApps = []) {
  requireBusiness(Array.isArray(additionalApps) && additionalApps.length <= 1 && additionalApps.every((app) => typeof app === 'string' && /^[1-9][0-9]*$/.test(app) && !scope.apps.some((base) => base.app_id === app)), 'invalid-binding-extension');
  requireBusiness(raw && raw.id === scope.space_id && raw.defaultThread === scope.thread_id && raw.name === name && raw.isGuest === false && raw.isPrivate === true && raw.permissions?.createApp === 'ADMIN' && Array.isArray(raw.attachedApps), 'configuration-space-mismatch');
  const attached = raw.attachedApps.map((app) => ({ appId: id(app.appId), threadId: id(app.threadId) })).sort((a, b) => a.appId.localeCompare(b.appId));
  uniqueValues(attached.map((app) => app.appId), 'duplicate-space-app');
  requireBusiness(equal(attached, [...scope.apps.map((app) => ({ appId: app.app_id, threadId: scope.thread_id })), ...additionalApps.map((appId) => ({ appId, threadId: scope.thread_id }))].sort((a, b) => a.appId.localeCompare(b.appId))), 'configuration-space-membership-mismatch');
  return { stable: { id: scope.space_id, defaultThread: scope.thread_id, name, isGuest: false, isPrivate: true, createApp: 'ADMIN' }, attached };
}

export async function loadBinding({ workspace, environmentId, expectedOrigin, blueprintPath, configurationRun }, { write = false, env = process.env } = {}) {
  workspace = realpathSync(workspace);
  const sourceHashes = {}, sourceBytes = new Map();
  function bytes(path) {
    const full = checkedFile(workspace, path);
    if (!sourceBytes.has(full)) { const raw = readFileSync(full); sourceBytes.set(full, raw); sourceHashes[full] = digest(raw); }
    return sourceBytes.get(full);
  }
  function json(path) {
    const raw = bytes(path), parsed = parseStrictJson(raw.toString('utf8'));
    requireBusiness(!parsed.errors.length, 'invalid-json');
    requireBusiness(equal(parsed.value, readJson(checkedFile(workspace, path))), 'binding-input-changed-during-load');
    return parsed.value;
  }
  const blueprintFile = checkedFile(workspace, blueprintPath), blueprint = json(blueprintFile);
  const domain = await loadDomain(blueprint.model?.id), model = validateDefinition(domain.definition);
  validateBlueprint(blueprint, model, workspace);
  const proof = blueprint.provenance;
  for (const [path, hash] of [[proof.study_path, proof.study_sha256], [proof.index_path, proof.index_sha256], [proof.selection_path, proof.selection_sha256], [proof.reread_path, proof.reread_sha256]]) requireBusiness(digest(bytes(path)) === hash, 'research-evidence-changed');
  const index = json(proof.index_path);
  for (const reference of proof.source_references) requireBusiness(digest(bytes(resolve(index.source_root, reference.path))) === reference.sha256, 'raw-source-changed');

  const environmentPath = checkedFile(workspace, '.kintone-env-steward/environments.yaml'), environmentBytes = bytes(environmentPath);
  const checked = spawnSync(process.execPath, [fileURLToPath(new URL('../../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/validate-environments.mjs', import.meta.url)), environmentPath], { encoding: 'utf8', timeout: 10000, maxBuffer: 1048576, env: { PATH: process.env.PATH } });
  requireBusiness(checked.status === 0, 'invalid-environment');
  const document = parseYaml(environmentBytes.toString('utf8')), selected = document.environments.filter((entry) => entry.id === environmentId);
  requireBusiness(document.activeEnvironmentId === environmentId && selected.length === 1, 'environment-selection-mismatch');
  let origin;
  try { const url = new URL(expectedOrigin); requireBusiness(url.protocol === 'https:' && url.origin === expectedOrigin, 'binding-origin-mismatch'); origin = url.origin; } catch { requireBusiness(false, 'binding-origin-mismatch'); }
  const environment = selected[0], credentialRef = environment.credentialRef;
  requireBusiness(environment.baseUrl === origin && credentialRef.method === 'password', 'binding-target-mismatch');
  requireBusiness(env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'tls-verification-required');
  if (write) requireBusiness(environment.accessMode === 'read-write', 'read-write-required');
  let authentication;
  try {
    const credentials = resolveMcpEnvironment(document.environments, environmentId, env);
    requireBusiness(credentials.kind === 'ready', 'credential-injection-unavailable');
    authentication = Object.defineProperties({}, { username: { value: credentials.env.KINTONE_USERNAME }, password: { value: credentials.env.KINTONE_PASSWORD } });
  } catch { requireBusiness(false, 'credential-injection-unavailable'); }

  const run = existingRun(workspace, configurationRun), previewFile = join(run, 'preview.json'), preview = json(previewFile), configuration = json(join(run, 'configuration.json')), manifest = json(join(run, 'manifest.json')), verification = json(join(run, 'verification.json'));
  const catalog = catalogFor(model), compiled = compileSubsystemCatalog(catalog)[0], target = preview.target;
  requireBusiness(preview.kind === 'subsystem-development-preview' && manifest.kind === 'configuration-verified' && verification.status === 'configuration-verified' && equal(target, manifest.target) && equal(target, verification.target), 'unverified-configuration');
  requireBusiness(target.origin === origin && target.environment_id === environmentId && target.system_id === model.id && equal(target.credential_ref, credentialRef), 'configuration-target-mismatch');
  requireBusiness(equal(Object.keys(target).sort(), ['origin', 'environment_id', 'system_id', 'space_id', 'thread_id', 'credential_ref'].sort()), 'configuration-target-shape');
  id(target.space_id); id(target.thread_id);
  requireBusiness(equal(configuration, compiled) && preview.configuration_sha256 === subsystemDigest(compiled) && manifest.preview_sha256 === digest(bytes(previewFile)), 'configuration-projection-mismatch');
  requireBusiness(equal(preview.apps, compiled.apps.map((app) => ({ id: app.id, name: app.name }))) && Array.isArray(preview.existing_apps) && preview.existing_apps.length === 0, 'configuration-preview-app-mismatch');
  requireBusiness(preview.source_paths && preview.sources, 'configuration-sources-missing');
  const original = {};
  for (const key of ['catalog', 'bindings', 'capacityEvidence']) {
    const path = preview.source_paths[key];
    requireBusiness(typeof path === 'string' && digest(bytes(path)) === preview.sources[key], 'configuration-source-changed');
    original[key] = json(path);
  }
  requireBusiness(equal(original.catalog, catalog), 'configuration-catalog-projection-mismatch');
  requireBusiness(equal(original.bindings, { schema_version: '0.1', origin, environment_id: environmentId, systems: { [model.id]: { space_id: target.space_id, thread_id: target.thread_id } } }), 'configuration-source-binding-mismatch');
  const capacity = original.capacityEvidence;
  requireBusiness(capacity.schema_version === '0.1' && capacity.origin === origin && capacity.coverage === 'complete-including-undeployed' && capacity.source_url === `${origin}/k/admin/app/index` && Number.isFinite(Date.parse(capacity.captured_at)) && Number.isSafeInteger(capacity.app_count) && capacity.app_count >= 0 && Number.isSafeInteger(capacity.app_limit) && capacity.app_limit - capacity.app_count >= compiled.apps.length && Array.isArray(capacity.app_ids) && capacity.app_ids.length === capacity.app_count, 'configuration-capacity-mismatch');
  capacity.app_ids.forEach(id); uniqueValues(capacity.app_ids, 'duplicate-capacity-app');
  requireBusiness(Array.isArray(manifest.apps) && equal(manifest.apps.map((app) => app.id), compiled.apps.map((app) => app.id)), 'configuration-logical-mapping-mismatch');
  const apps = manifest.apps.map((app) => ({ id: app.id, app_id: id(app.app_id) }));
  uniqueValues(apps.map((app) => app.app_id), 'duplicate-configuration-app');
  requireBusiness(apps.every((app) => !capacity.app_ids.includes(app.app_id)), 'configuration-reused-app');
  requireBusiness(Array.isArray(verification.apps) && equal(verification.apps.map(({ id, app_id }) => ({ id, app_id })), apps), 'configuration-verification-mapping-mismatch');
  const scope = { origin, environment_id: environmentId, system_id: model.id, space_id: target.space_id, thread_id: target.thread_id, apps };
  const claimFile = join(workspace, '.kintone-env-steward/subsystem-deployments', `${subsystemDigest({ origin, system_id: model.id })}.json`);
  requireBusiness(equal(json(claimFile), { run, preview_sha256: digest(bytes(previewFile)), target }), 'configuration-claim-mismatch');
  const journalText = bytes(join(run, 'journal.jsonl')).toString('utf8').trim();
  const journal = journalText.split('\n').map((line) => { const parsed = parseStrictJson(line); requireBusiness(!parsed.errors.length, 'invalid-configuration-journal'); return parsed.value; });
  requireBusiness(journal[0]?.event === 'run-started' && journal[0].preview_sha256 === manifest.preview_sha256 && journal.at(-1)?.event === 'configuration-verified' && journal.every((event) => equal(event.target, target)), 'configuration-journal-mismatch');
  const created = journal.filter((event) => event.event === 'write-result' && event.endpoint === 'create');
  requireBusiness(equal(created.map((event) => id(event.result?.app)), apps.map((app) => app.app_id)) && created.every((event) => event.result_sha256 === subsystemDigest(event.result)), 'configuration-create-mapping-mismatch');
  const writes = journal.filter((event) => ['write-intent', 'write-result'].includes(event.event));
  requireBusiness(writes.length === apps.length * 8, 'configuration-write-journal-mismatch');
  for (const [position, app] of compiled.apps.entries()) {
    const group = writes.slice(position * 8, position * 8 + 8), entry = manifest.apps[position], appId = apps[position].app_id;
    requireBusiness(group.every((event, index) => event.event === (index % 2 ? 'write-result' : 'write-intent')), 'configuration-write-journal-mismatch');
    const create = group[1].result, add = group[3].result, layout = group[5].result, deploy = group[7].result;
    requireBusiness(create && equal(Object.keys(create).sort(), ['app', 'revision']) && create.app === appId && add && equal(Object.keys(add), ['revision']) && layout && equal(Object.keys(layout), ['revision']) && deploy && equal(Object.keys(deploy), []), 'configuration-write-journal-mismatch');
    revision(create.revision); revision(add.revision); revision(layout.revision);
    requireBusiness(BigInt(add.revision) === BigInt(create.revision) + 1n && BigInt(layout.revision) === BigInt(add.revision) + 1n && layout.revision === entry.revision, 'configuration-write-revision-mismatch');
    const requests = [
      ['create', { name: app.name, space: Number(target.space_id), thread: Number(target.thread_id) }],
      ['addFields', { app: appId, properties: app.properties, revision: create.revision }],
      ['setLayout', { app: appId, layout: [...app.layout, ...entry.native.layout], revision: add.revision }],
      ['deploy', { apps: [{ app: appId, revision: layout.revision }] }],
    ];
    for (const [index, [endpoint, body]] of requests.entries()) {
      const intent = group[index * 2], result = group[index * 2 + 1];
      requireBusiness(intent.endpoint === endpoint && intent.request_sha256 === subsystemDigest(body) && result.endpoint === endpoint && result.result_sha256 === subsystemDigest(result.result) && (index === 0 || (intent.logical_app === app.id && intent.app_id === appId)), 'configuration-write-journal-mismatch');
    }
  }
  const recoveryEvents = journal.filter((event) => event.event === 'recovery-started');
  const expectedEvents = [{ event: 'run-started' }];
  for (const [position, app] of apps.entries()) {
    expectedEvents.push({ event: 'write-intent' }, { event: 'write-result' }, { event: 'initial-observed', app_id: app.app_id });
    for (let step = 0; step < 3; step++) expectedEvents.push({ event: 'write-intent' }, { event: 'write-result' });
    if (position === 0 && (manifest.recovery || recoveryEvents.length)) expectedEvents.push({ event: 'stopped' }, { event: 'recovery-started' });
    expectedEvents.push({ event: 'app-verified', app_id: app.app_id });
  }
  expectedEvents.push(...apps.map((app) => ({ event: 'final-app-verified', app_id: app.app_id })), { event: 'configuration-verified' });
  requireBusiness(journal.length === expectedEvents.length && journal.every((event, position) => event.event === expectedEvents[position].event && (expectedEvents[position].app_id === undefined || event.app_id === expectedEvents[position].app_id)), 'configuration-journal-order-mismatch');
  if (manifest.recovery || recoveryEvents.length || existsSync(join(run, 'recovery-preview.json'))) {
    const recovery = json(join(run, 'recovery-preview.json')), oldManifest = json(join(run, 'recovery-original-manifest.json'));
    const oldJournalBytes = bytes(join(run, 'recovery-original-journal.jsonl')), oldJournal = oldJournalBytes.toString('utf8');
    const readbacks = json(join(run, 'recovery-readbacks.json')), evidence = recovery.evidence;
    requireBusiness(manifest.recovery && recoveryEvents.length === 1 && recovery.kind === 'subsystem-configuration-recovery-preview' && equal(recovery.target, target) && manifest.recovery.preview_sha256 === digest(bytes(join(run, 'recovery-preview.json'))) && recoveryEvents[0].recovery_preview_sha256 === manifest.recovery.preview_sha256, 'configuration-recovery-binding-mismatch');
    requireBusiness(compiled.apps.length === 2 && oldManifest.kind === 'stopped' && oldManifest.reason === 'unexpected-field-property' && oldManifest.outcome_unknown === false && equal(oldManifest.target, target) && oldManifest.preview_sha256 === manifest.preview_sha256 && oldManifest.apps?.length === 1 && oldManifest.apps[0].phase === 'deploy-requested' && equal(recovery.published_app, apps[0]) && oldManifest.apps[0].id === apps[0].id && oldManifest.apps[0].app_id === apps[0].app_id && equal(oldManifest.apps[0].native, manifest.apps[0].native), 'configuration-recovery-prefix-mismatch');
    requireBusiness(oldJournal.endsWith('\n') && journalText.startsWith(oldJournal) && journal[11] === recoveryEvents[0] && equal(recovery.remaining_apps, compiled.apps.slice(1).map(({ id, name }) => ({ id, name }))) && recovery.writes === 4, 'configuration-recovery-journal-mismatch');
    const expectedPrefix = ['run-started', 'write-intent', 'write-result', 'initial-observed', 'write-intent', 'write-result', 'write-intent', 'write-result', 'write-intent', 'write-result', 'stopped'];
    requireBusiness(equal(journal.slice(0, 11).map((event) => event.event), expectedPrefix) && journal[10].reason === oldManifest.reason && journal[10].outcome_unknown === false && equal(oldJournal.trim().split('\n').map((line) => JSON.parse(line)), journal.slice(0, 11)), 'configuration-recovery-journal-mismatch');
    for (const [key, path] of [['original_preview', previewFile], ['configuration', join(run, 'configuration.json')], ['manifest', join(run, 'recovery-original-manifest.json')], ['journal', join(run, 'recovery-original-journal.jsonl')], ['claim', claimFile], ['initial', join(run, `initial-${apps[0].app_id}.json`)]]) requireBusiness(evidence?.[key] === digest(bytes(path)), 'configuration-recovery-evidence-mismatch');
    const recoveryCapacity = json(recovery.recovery_capacity_path), age = Date.parse(recovery.created_at) - Date.parse(recoveryCapacity.captured_at);
    requireBusiness(manifest.recovery.capacity_path === recovery.recovery_capacity_path && evidence.recovery_capacity === digest(bytes(recovery.recovery_capacity_path)) && recoveryCapacity.schema_version === '0.1' && recoveryCapacity.origin === origin && recoveryCapacity.coverage === capacity.coverage && recoveryCapacity.source_url === capacity.source_url && recoveryCapacity.app_limit === capacity.app_limit && recoveryCapacity.app_count === capacity.app_count + 1 && recoveryCapacity.app_limit - recoveryCapacity.app_count >= 1 && equal([...recoveryCapacity.app_ids].sort(), [...capacity.app_ids, apps[0].app_id].sort()) && age >= 0 && age <= 900000, 'configuration-recovery-capacity-mismatch');
    requireBusiness(/^[a-f0-9]{64}$/.test(evidence.implementation) && evidence.space === subsystemDigest(readbacks.space) && evidence.status === subsystemDigest(readbacks.status) && evidence.verified === subsystemDigest(readbacks.verified) && equal(readbacks.space.stable, preview.space) && equal(readbacks.space.attached, [{ appId: apps[0].app_id, threadId: target.thread_id }]) && readbacks.status.apps?.length === 1 && readbacks.status.apps[0].app === apps[0].app_id && readbacks.status.apps[0].status === 'SUCCESS' && equal(readbacks.verified, json(join(run, `verified-${apps[0].app_id}.json`))), 'configuration-recovery-readback-mismatch');
  }
  const compiledApps = compiled.apps.map((app, position) => {
    const entry = manifest.apps[position], identity = apps[position], result = { id: app.id, model: catalog.systems[0].apps[position], compiled: app, native: entry.native };
    requireBusiness(entry.name === app.name && entry.phase === 'verified', 'configuration-app-not-verified'); revision(entry.revision); systemDefaults(entry.native, app);
    for (const [prefix, eventName] of [['initial', 'initial-observed'], ['verified', 'app-verified'], ['final', 'final-app-verified']]) {
      const path = join(run, `${prefix}-${identity.app_id}.json`), evidence = json(path), events = journal.filter((event) => event.event === eventName && event.app_id === identity.app_id);
      requireBusiness(events.length === 1 && events[0].evidence_sha256 === digest(bytes(path)), 'configuration-evidence-journal-mismatch');
      if (prefix === 'initial') {
        requireBusiness(equal(evidence.fields?.properties, entry.native.properties) && equal(normalizeSubsystemLayout(evidence.layout?.layout), entry.native.layout) && revision(evidence.fields.revision) === revision(evidence.layout.revision) && evidence.fields.revision === created[position].result.revision, 'configuration-initial-defaults-mismatch');
      } else {
        requireBusiness(evidence.app_id === identity.app_id, 'configuration-evidence-app-mismatch');
        appMetadata(evidence.metadata, { ...identity, compiled: app }, scope); configurationSchema(evidence.native, app, entry.native);
        if (prefix === 'final') {
          requireBusiness(verification.apps[position].evidence_sha256 === digest(bytes(path)), 'configuration-final-digest-mismatch');
          requireBusiness(evidence.native.fields.revision === entry.revision, 'configuration-original-revision-mismatch');
        }
      }
    }
    return result;
  });
  requireBusiness(equal(preview.space, { id: scope.space_id, defaultThread: scope.thread_id, name: model.name, isGuest: false, isPrivate: true, createApp: 'ADMIN' }), 'configuration-original-space-mismatch');
  requireBusiness(equal(verification.space?.stable, preview.space) && equal([...(verification.space?.attached ?? [])].sort((a, b) => a.appId.localeCompare(b.appId)), apps.map((app) => ({ appId: app.app_id, threadId: scope.thread_id })).sort((a, b) => a.appId.localeCompare(b.appId))), 'configuration-original-membership-mismatch');
  if (!environment.appScope.includes('*')) requireBusiness(apps.every((app) => environment.appScope.includes(app.app_id)), 'configuration-outside-environment-app-scope');
  for (const [path, originalBytes] of sourceBytes) requireBusiness(originalBytes.equals(readFileSync(checkedFile(workspace, path))), 'binding-input-changed-during-load');
  const loaded = { workspace, domain, model, blueprint, scope, sourceHashes, sourcePaths: { blueprint: blueprintFile, configuration_run: run }, environmentPath, credentialRef, compiledApps, manifest };
  Object.defineProperty(authentication, 'toJSON', { value: () => undefined });
  Object.defineProperty(loaded, 'authentication', { value: authentication, enumerable: false });
  return loaded;
}

export async function verifyBinding(client, loaded, { additionalApps = [] } = {}) {
  const space = spaceObservation(await client('space', { id: loaded.scope.space_id }), loaded.scope, loaded.model.name, additionalApps), apps = [];
  for (const app of loaded.compiledApps) {
    const app_id = loaded.scope.apps.find((entry) => entry.id === app.id).app_id;
    const metadata = await client('metadata', { id: app_id });
    appMetadata(metadata, { app_id, compiled: app.compiled }, loaded.scope);
    const fields = await client('fields', { app: app_id, lang: 'default' }), layout = await client('layout', { app: app_id });
    configurationSchema({ fields, layout }, app.compiled, app.native);
    apps.push({ id: app.id, app_id, metadata, fields, layout });
  }
  const observation = { space, apps };
  return { fingerprint: digest(observation), observation };
}
