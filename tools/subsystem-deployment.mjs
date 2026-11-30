import { readFileSync, writeFileSync, openSync, closeSync, fsyncSync, mkdirSync, realpathSync, renameSync, existsSync } from 'node:fs';
import { resolve, join, dirname, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { parseStrictJson } from './strict-json.mjs';
import { compileSubsystemCatalog, compareSubsystemFields, normalizeSubsystemLayout, demand, same } from './subsystem-configuration.mjs';
import { parseYaml } from '../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/yaml-lite.mjs';
import { resolveMcpEnvironment, createSerialToolQueue } from '../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/readonly-runtime.mjs';
const json = (v) => `${JSON.stringify(v, null, 2)}\n`;
export const subsystemDigest = (v) => createHash('sha256').update(typeof v === 'string' || Buffer.isBuffer(v) ? v : json(v)).digest('hex');
const integer = (v, positive = false) => { demand((typeof v === 'string' && /^(0|[1-9][0-9]*)$/.test(v)) || (typeof v === 'number' && Number.isSafeInteger(v)), 'invalid-native-integer'); demand(Number.isSafeInteger(Number(v)) && Number(v) >= (positive ? 1 : 0), 'invalid-native-integer'); return String(v); };
const parse = (bytes) => { const p = parseStrictJson(bytes); demand(!p.errors.length, 'invalid-json'); return p.value; };
const fresh = (value, now) => { const age = now - Date.parse(value); demand(Number.isFinite(age) && age >= 0 && age <= 900000, 'stale-or-future-evidence'); };
const keys = (v, allowed, required = allowed) => { demand(v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((k) => allowed.includes(k)) && required.every((k) => Object.hasOwn(v, k)), 'invalid-document-shape'); };
const child = (root, path) => { const rel = relative(root, path); demand(rel && !rel.startsWith('..') && !isAbsolute(rel), 'path-outside-workspace'); return path; };
function local(workspace, path) { const full = resolve(workspace, path); demand(realpathSync(full) === full, 'source-symlink'); return child(workspace, full); }
function directory(workspace, path, existing = false) {
  const full = child(join(workspace, 'outputs', 'kintone-env-steward'), resolve(workspace, path));
  let ancestor = existing ? full : dirname(full); while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  demand(realpathSync(ancestor) === ancestor, 'output-symlink'); return full;
}
function syncDir(path) { const fd = openSync(path, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } }
function durable(path, value) { const fd = openSync(path, 'wx', 0o600); try { writeFileSync(fd, json(value)); fsyncSync(fd); } finally { closeSync(fd); } syncDir(dirname(path)); }
function durableBytes(path, bytes) { const fd = openSync(path, 'wx', 0o600); try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); } syncDir(dirname(path)); }
function atomic(path, value) { const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`; durable(temp, value); renameSync(temp, path); syncDir(dirname(path)); }
function implementation() {
  return subsystemDigest(['subsystem-deployment.mjs', 'subsystem-configuration.mjs', 'deploy-subsystems-development.mjs', 'strict-json.mjs', '../package-lock.json', '../plugins/kintone-env-steward/skills/kintone-env-steward/references/subsystem-catalog.schema.json', ...['readonly-runtime', 'yaml-lite', 'validate-environments'].map((n) => `../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/${n}.mjs`)].map((name) => ({ name, sha256: subsystemDigest(readFileSync(new URL(name, import.meta.url))) })));
}
function config(target, write = false) {
  const path = local(target.workspace, '.kintone-env-steward/environments.yaml'), bytes = readFileSync(path);
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/validate-environments.mjs', import.meta.url)), path], { encoding: 'utf8', timeout: 10000, maxBuffer: 1048576, env: { PATH: process.env.PATH } });
  demand(result.status === 0 && bytes.equals(readFileSync(path)), 'invalid-or-changing-environment');
  const doc = parseYaml(bytes.toString()), found = doc.environments.filter((e) => e.id === target.environmentId);
  demand(found.length === 1 && doc.activeEnvironmentId === target.environmentId, 'environment-selection-mismatch');
  const environment = found[0];
  demand(new URL(target.expectedOrigin).origin === target.expectedOrigin && target.expectedOrigin.startsWith('https://') && environment.baseUrl === target.expectedOrigin, 'origin-mismatch');
  demand(environment.credentialRef.method === 'password', 'password-injection-required');
  if (write) demand(environment.accessMode === 'read-write', 'read-write-required');
  return { doc, environment };
}
function load(target, sources, systemId, now, write = false, requireFresh = true, requiredCapacity = undefined) {
  target = { ...target, workspace: realpathSync(target.workspace) };
  const paths = Object.fromEntries(['catalog', 'bindings', 'capacityEvidence'].map((k) => [k, local(target.workspace, sources[k])]));
  const bytes = Object.fromEntries(Object.entries(paths).map(([k, p]) => [k, readFileSync(p)]));
  const catalog = parse(bytes.catalog), bindingDoc = parse(bytes.bindings), capacity = parse(bytes.capacityEvidence);
  const system = compileSubsystemCatalog(catalog).find((s) => s.id === systemId); demand(system, 'unknown-system');
  keys(bindingDoc, ['schema_version', 'origin', 'environment_id', 'systems']);
  demand(bindingDoc.schema_version === '0.1' && bindingDoc.origin === target.expectedOrigin && bindingDoc.environment_id === target.environmentId, 'binding-target-mismatch');
  keys(bindingDoc.systems, catalog.systems.map((s) => s.id), []);
  const binding = bindingDoc.systems[systemId]; keys(binding, ['space_id', 'thread_id']);
  const spaceId = integer(binding.space_id, true), threadId = integer(binding.thread_id, true);
  demand(new Set(Object.values(bindingDoc.systems).map((b) => integer(b.space_id, true))).size === Object.keys(bindingDoc.systems).length, 'shared-system-space');
  keys(capacity, ['schema_version', 'origin', 'captured_at', 'app_limit', 'app_count', 'coverage', 'source_url', 'app_ids']);
  demand(capacity.schema_version === '0.1' && capacity.origin === target.expectedOrigin && capacity.coverage === 'complete-including-undeployed' && capacity.source_url === `${target.expectedOrigin}/k/admin/app/index`, 'capacity-binding-mismatch');
  demand(Number.isSafeInteger(capacity.app_limit) && Number.isSafeInteger(capacity.app_count) && capacity.app_count >= 0 && capacity.app_limit - capacity.app_count >= (requiredCapacity ?? system.apps.length), 'insufficient-capacity'); demand(Array.isArray(capacity.app_ids) && capacity.app_ids.length === capacity.app_count && new Set(capacity.app_ids.map((id) => integer(id, true))).size === capacity.app_count, 'incomplete-app-id-baseline'); if (requireFresh) fresh(capacity.captured_at, now);
  const configuration = config(target, write);
  return { target, sources: paths, system, capacity, configuration, binding: { origin: target.expectedOrigin, environment_id: target.environmentId, system_id: systemId, space_id: spaceId, thread_id: threadId, credential_ref: configuration.environment.credentialRef }, hashes: Object.fromEntries(Object.entries(bytes).map(([k, b]) => [k, subsystemDigest(b)])) };
}
const endpoints = {
  space: ['GET', '/k/v1/space.json'], create: ['POST', '/k/v1/preview/app.json'], initialFields: ['GET', '/k/v1/preview/app/form/fields.json'], initialLayout: ['GET', '/k/v1/preview/app/form/layout.json'],
  fields: ['GET', '/k/v1/app/form/fields.json'], layout: ['GET', '/k/v1/app/form/layout.json'], addFields: ['POST', '/k/v1/preview/app/form/fields.json'], setLayout: ['PUT', '/k/v1/preview/app/form/layout.json'], deploy: ['POST', '/k/v1/preview/app/deploy.json'], poll: ['GET', '/k/v1/preview/app/deploy.json'], metadata: ['GET', '/k/v1/app.json'],
};
const systemTypes = ['RECORD_NUMBER', 'CREATOR', 'CREATED_TIME', 'MODIFIER', 'UPDATED_TIME', 'STATUS', 'STATUS_ASSIGNEE', 'CATEGORY'];
function space(raw, binding) {
  demand(raw && integer(raw.id, true) === binding.space_id && integer(raw.defaultThread, true) === binding.thread_id && raw.isGuest === false && raw.isPrivate === true && raw.permissions?.createApp === 'ADMIN' && typeof raw.name === 'string' && Array.isArray(raw.attachedApps), 'space-binding-mismatch');
  const attached = raw.attachedApps.map((a) => ({ appId: integer(a.appId, true), threadId: integer(a.threadId, true) }));
  demand(new Set(attached.map((a) => a.appId)).size === attached.length, 'duplicate-space-app');
  return { stable: { id: binding.space_id, defaultThread: binding.thread_id, name: raw.name, isGuest: false, isPrivate: true, createApp: 'ADMIN' }, attached };
}
export function createSubsystemDeployer(dependencies = {}) {
  const now = dependencies.now ?? Date.now, fetcher = dependencies.fetch ?? globalThis.fetch, inherited = dependencies.env ?? process.env;
  const clock = dependencies.clock ?? { now: () => performance.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
  const queue = createSerialToolQueue({ intervalMs: 1000, clock });
  const timestamp = () => new Date(now()).toISOString();
  const fail = (error) => ({ kind: 'refused', reason: error.code ?? 'local-io-failure' });
  function transport(loaded) {
    demand(inherited.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'tls-verification-required');
    let creds; try { creds = resolveMcpEnvironment(loaded.configuration.doc.environments, loaded.target.environmentId, inherited); } catch { demand(false, 'credential-injection-unavailable'); }
    demand(creds.kind === 'ready', 'credential-injection-unavailable');
    const authorization = Buffer.from(`${creds.env.KINTONE_USERNAME}:${creds.env.KINTONE_PASSWORD}`).toString('base64');
    return (endpoint, body) => queue(async () => {
      const [method, path] = endpoints[endpoint], url = new URL(path, loaded.binding.origin);
      if (method === 'GET') for (const [k, v] of Object.entries(body)) url.searchParams.set(k, v);
      else { const current = config(loaded.target, true); demand(same(current.environment.credentialRef, loaded.binding.credential_ref), 'credential-reference-changed'); fresh(loaded.capacity.captured_at, now()); }
      const abort = new AbortController(), timeout = setTimeout(() => abort.abort(), 30000);
      try {
        const response = await fetcher(url, { method, redirect: 'error', signal: abort.signal, headers: { 'X-Cybozu-Authorization': authorization, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) }, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }) });
        demand(!response.redirected && response.ok, response.status === 429 ? 'rate-limited' : `http-failed-${response.status}`);
        demand(!response.headers.get('content-length') || Number(response.headers.get('content-length')) <= 2097152, 'response-too-large');
        const reader = response.body?.getReader(); demand(reader, 'missing-response-body'); const chunks = []; let size = 0;
        while (true) { const next = await reader.read(); if (next.done) break; size += next.value.length; if (size > 2097152) { await reader.cancel(); demand(false, 'response-too-large'); } chunks.push(next.value); }
        return parse(Buffer.concat(chunks));
      } catch (error) { if (error.code) throw error; throw Object.assign(new Error('request-failed'), { code: abort.signal.aborted ? 'timeout' : 'transport-failed' }); }
      finally { clearTimeout(timeout); abort.abort(); }
    });
  }
  function previewDoc(loaded, observation, createdAt) {
    return { schema_version: '0.1', kind: 'subsystem-development-preview', created_at: createdAt, target: loaded.binding, sources: loaded.hashes, source_paths: loaded.sources, implementation_sha256: implementation(), configuration_sha256: subsystemDigest(loaded.system), space: observation.stable, existing_apps: observation.attached, apps: loaded.system.apps.map((a) => ({ id: a.id, name: a.name })), writes: loaded.system.apps.length * 4, request_estimate_minimum: loaded.system.apps.length * 13 + 2, recovery: 'stop-and-preserve-no-resume', business_execution: 'NOT_IMPLEMENTED' };
  }
  async function preview(target, sources, systemId, output) {
    try {
      const loaded = load(target, sources, systemId, now()), request = transport(loaded);
      const observed = space(await request('space', { id: loaded.binding.space_id }), loaded.binding);
      demand(observed.stable.name === loaded.system.name, 'space-name-mismatch');
      const doc = previewDoc(loaded, observed, timestamp()), run = directory(loaded.target.workspace, output);
      demand(!existsSync(run), 'run-exists'); mkdirSync(run, { recursive: true, mode: 0o700 });
      durable(join(run, 'configuration.json'), loaded.system); durable(join(run, 'preview.json'), doc);
      return { kind: 'previewed', run, previewSha256: subsystemDigest(doc), executionReady: loaded.configuration.environment.accessMode === 'read-write' };
    } catch (error) { return fail(error); }
  }
  async function readNative(request, appId, initial = false) {
    const fields = await request(initial ? 'initialFields' : 'fields', { app: appId, lang: 'default' }), layout = await request(initial ? 'initialLayout' : 'layout', { app: appId });
    demand(integer(fields.revision) === integer(layout.revision), 'native-revision-mismatch'); return { fields, layout };
  }
  function initial(native, definition, revision) {
    demand(integer(native.fields.revision) === revision, 'initial-revision-mismatch');
    const props = native.fields.properties; demand(props && same(Object.values(props).map((f) => f.type).sort(), [...systemTypes].sort()), 'unexpected-initial-fields');
    for (const [code, field] of Object.entries(props)) {
      demand(field.code === code && !Object.hasOwn(definition.properties, code) && Object.keys(field).every((k) => ['type', 'code', 'label', 'noLabel', 'enabled'].includes(k)), 'unexpected-system-field');
      if (['STATUS', 'CATEGORY', 'STATUS_ASSIGNEE'].includes(field.type)) demand(field.enabled === false || (field.type === 'STATUS_ASSIGNEE' && field.enabled === undefined), 'unexpected-system-feature');
    }
    const layout = normalizeSubsystemLayout(native.layout.layout); demand(layout.every((row) => row.type === 'ROW' && row.fields.every((f) => props[f.code]?.type === f.type)), 'unexpected-initial-layout'); return { properties: props, layout };
  }
  async function verifyApp(request, loaded, app, definition) {
    const native = await readNative(request, app.app_id);
    const observedSystem = Object.fromEntries(Object.entries(native.fields.properties).filter(([code]) => Object.hasOwn(app.native.properties, code)));
    const declared = Object.fromEntries(Object.entries(native.fields.properties).filter(([code]) => !Object.hasOwn(app.native.properties, code)));
    demand(same(observedSystem, app.native.properties), 'system-fields-changed'); compareSubsystemFields(declared, definition.properties);
    demand(same(normalizeSubsystemLayout(native.layout.layout), [...definition.layout, ...app.native.layout]), 'layout-mismatch');
    const metadata = await request('metadata', { id: app.app_id });
    demand(integer(metadata.appId, true) === app.app_id && metadata.name === definition.name && integer(metadata.spaceId, true) === loaded.binding.space_id && integer(metadata.threadId, true) === loaded.binding.thread_id, 'metadata-mismatch');
    return { app_id: app.app_id, native, metadata: { appId: app.app_id, name: definition.name, spaceId: loaded.binding.space_id, threadId: loaded.binding.thread_id } };
  }
  async function recoveryState(target, sources, systemId, inputRun, recoveryCapacity, write) {
    const original = load(target, sources, systemId, now(), false, false);
    const run = directory(original.target.workspace, inputRun, true);
    const read = (name) => parse(readFileSync(local(original.target.workspace, join(run, name))));
    const approved = read('preview.json'), manifest = read('manifest.json'), configuration = read('configuration.json');
    const claimPath = join(original.target.workspace, '.kintone-env-steward', 'subsystem-deployments', `${subsystemDigest({ origin: original.binding.origin, system_id: systemId })}.json`);
    const claim = parse(readFileSync(local(original.target.workspace, claimPath)));
    const journalBytes = readFileSync(local(original.target.workspace, join(run, 'journal.jsonl')));
    const lines = journalBytes.toString('utf8'); demand(lines.endsWith('\n'), 'invalid-recovery-journal');
    const events = lines.trimEnd().split('\n').map((line) => parse(line));
    demand(approved.kind === 'subsystem-development-preview' && same(approved.target, original.binding) && same(approved.sources, original.hashes) && same(approved.source_paths, original.sources) && approved.configuration_sha256 === subsystemDigest(original.system) && same(configuration, original.system), 'recovery-original-mismatch');
    demand(same(claim, { run, preview_sha256: subsystemDigest(approved), target: original.binding }) && manifest.preview_sha256 === claim.preview_sha256 && same(manifest.target, original.binding), 'recovery-claim-mismatch');
    demand(manifest.kind === 'stopped' && manifest.reason === 'unexpected-field-property' && manifest.outcome_unknown === false && original.system.apps.length === 2 && manifest.apps.length === 1, 'recovery-stop-not-supported');
    const app = manifest.apps[0], definition = original.system.apps[0];
    demand(app.id === definition.id && app.name === definition.name && app.phase === 'deploy-requested' && integer(app.app_id, true) === app.app_id, 'recovery-prefix-mismatch');
    const initialEvidence = read(`initial-${app.app_id}.json`);
    const expectedEvents = ['run-started', 'write-intent', 'write-result', 'initial-observed', 'write-intent', 'write-result', 'write-intent', 'write-result', 'write-intent', 'write-result', 'stopped'];
    demand(events.length === expectedEvents.length && events.every((e, i) => e.schema_version === '0.1' && e.event === expectedEvents[i] && same(e.target, original.binding)), 'recovery-journal-shape');
    demand(events[0].preview_sha256 === claim.preview_sha256 && events[10].reason === manifest.reason && events[10].outcome_unknown === false, 'recovery-journal-stop');
    const create = events[2].result, add = events[5].result, layout = events[7].result, deploy = events[9].result;
    keys(create, ['app', 'revision']); keys(add, ['revision']); keys(layout, ['revision']); keys(deploy, []);
    demand(integer(create.app, true) === app.app_id && integer(layout.revision) === app.revision && same(initial(initialEvidence, definition, integer(create.revision)), app.native) && events[3].app_id === app.app_id && events[3].evidence_sha256 === subsystemDigest(initialEvidence), 'recovery-initial-mismatch');
    const requests = [
      ['create', { name: definition.name, space: Number(original.binding.space_id), thread: Number(original.binding.thread_id) }, 1, 2],
      ['addFields', { app: app.app_id, properties: definition.properties, revision: integer(create.revision) }, 4, 5],
      ['setLayout', { app: app.app_id, layout: [...definition.layout, ...app.native.layout], revision: integer(add.revision) }, 6, 7],
      ['deploy', { apps: [{ app: app.app_id, revision: app.revision }] }, 8, 9],
    ];
    for (const [endpoint, body, intentIndex, resultIndex] of requests) {
      const intent = events[intentIndex], result = events[resultIndex];
      demand(intent.endpoint === endpoint && intent.request_sha256 === subsystemDigest(body) && result.endpoint === endpoint && result.result_sha256 === subsystemDigest(result.result) && (endpoint === 'create' || (intent.logical_app === app.id && intent.app_id === app.app_id)), 'recovery-journal-write-mismatch');
    }
    demand(!original.capacity.app_ids.map(String).includes(app.app_id) && !approved.existing_apps.some((a) => a.appId === app.app_id), 'recovery-created-id-not-new');
    const loaded = load(target, { ...sources, capacityEvidence: recoveryCapacity }, systemId, now(), write, true, 1);
    const originalIds = original.capacity.app_ids.map(String).sort(), currentIds = loaded.capacity.app_ids.map(String).sort();
    demand(same(currentIds, [...originalIds, app.app_id].sort()), 'recovery-capacity-id-mismatch');
    const request = transport(loaded), observed = space(await request('space', { id: loaded.binding.space_id }), loaded.binding);
    demand(same(observed.stable, approved.space) && same(observed.attached.slice().sort((a,b) => a.appId.localeCompare(b.appId)), [...approved.existing_apps, { appId: app.app_id, threadId: loaded.binding.thread_id }].sort((a,b) => a.appId.localeCompare(b.appId))), 'recovery-space-mismatch');
    const status = await request('poll', { 'apps[0]': app.app_id });
    demand(status.apps?.length === 1 && integer(status.apps[0].app, true) === app.app_id && status.apps[0].status === 'SUCCESS', 'recovery-deployment-not-success');
    const verified = await verifyApp(request, loaded, app, definition);
    const evidence = { original_preview: subsystemDigest(readFileSync(join(run, 'preview.json'))), configuration: subsystemDigest(readFileSync(join(run, 'configuration.json'))), manifest: subsystemDigest(readFileSync(join(run, 'manifest.json'))), journal: subsystemDigest(journalBytes), claim: subsystemDigest(readFileSync(claimPath)), initial: subsystemDigest(readFileSync(join(run, `initial-${app.app_id}.json`))), recovery_capacity: loaded.hashes.capacityEvidence, implementation: implementation(), space: subsystemDigest(observed), status: subsystemDigest(status), verified: subsystemDigest(verified) };
    return { run, loaded, approved, manifest, request, observed, status, verified, evidence };
  }
  async function recoveryPreview(target, sources, systemId, inputRun, recoveryCapacity) {
    try {
      const state = await recoveryState(target, sources, systemId, inputRun, recoveryCapacity, false);
      const doc = { schema_version: '0.1', kind: 'subsystem-configuration-recovery-preview', created_at: timestamp(), target: state.loaded.binding, evidence: state.evidence, recovery_capacity_path: state.loaded.sources.capacityEvidence, published_app: { id: state.manifest.apps[0].id, app_id: state.manifest.apps[0].app_id }, remaining_apps: state.loaded.system.apps.slice(1).map(({id,name}) => ({id,name})), writes: 4, business_execution: 'NOT_IMPLEMENTED' };
      durable(join(state.run, 'recovery-readbacks.json'), { space: state.observed, status: state.status, verified: state.verified });
      durable(join(state.run, 'recovery-preview.json'), doc);
      return { kind: 'recovery-previewed', run: state.run, previewSha256: subsystemDigest(doc), executionReady: state.loaded.configuration.environment.accessMode === 'read-write' };
    } catch (error) { return fail(error); }
  }
  async function execute(target, sources, systemId, inputRun, expectedHash, recoveryCapacity = undefined) {
    let journal, pending = false, run, loaded, manifest;
    const event = (kind, detail = {}) => { const entry = { schema_version: '0.1', timestamp: timestamp(), event: kind, target: loaded.binding, ...detail }; writeFileSync(journal, `${JSON.stringify(entry)}\n`); fsyncSync(journal); };
    const save = () => atomic(join(run, 'manifest.json'), manifest);
    try {
      let approved, request, observed;
      if (recoveryCapacity !== undefined) {
        const state = await recoveryState(target, sources, systemId, inputRun, recoveryCapacity, true);
        ({ loaded, run, approved, manifest, request, observed } = state);
        const recovery = parse(readFileSync(local(loaded.target.workspace, join(run, 'recovery-preview.json'))));
        demand(/^[a-f0-9]{64}$/.test(expectedHash) && subsystemDigest(recovery) === expectedHash && recovery.kind === 'subsystem-configuration-recovery-preview', 'recovery-preview-digest-mismatch');
        fresh(recovery.created_at, now());
        demand(same(parse(readFileSync(local(loaded.target.workspace, join(run, 'recovery-readbacks.json')))), { space: state.observed, status: state.status, verified: state.verified }), 'recovery-readbacks-drift');
        demand(same(recovery.target, loaded.binding) && same(recovery.evidence, state.evidence) && recovery.recovery_capacity_path === loaded.sources.capacityEvidence && same(recovery.published_app, { id: manifest.apps[0].id, app_id: manifest.apps[0].app_id }) && same(recovery.remaining_apps, loaded.system.apps.slice(1).map(({id,name}) => ({id,name}))) && recovery.writes === 4, 'recovery-preview-drift');
        const manifestBytes = readFileSync(join(run, 'manifest.json')), journalBytes = readFileSync(join(run, 'journal.jsonl'));
        demand(subsystemDigest(manifestBytes) === state.evidence.manifest && subsystemDigest(journalBytes) === state.evidence.journal, 'recovery-original-drift');
        durableBytes(join(run, 'recovery-original-manifest.json'), manifestBytes);
        durableBytes(join(run, 'recovery-original-journal.jsonl'), journalBytes);
        journal = openSync(join(run, 'journal.jsonl'), 'a');
        event('recovery-started', { recovery_preview_sha256: expectedHash });
        durable(join(run, `verified-${manifest.apps[0].app_id}.json`), state.verified);
        event('app-verified', { app_id: manifest.apps[0].app_id, evidence_sha256: subsystemDigest(state.verified) });
        manifest.apps[0].phase = 'verified'; manifest.recovery = { preview_sha256: expectedHash, capacity_path: loaded.sources.capacityEvidence }; manifest.kind = 'started'; delete manifest.reason; delete manifest.outcome_unknown; save();
      } else {
        loaded = load(target, sources, systemId, now(), true); run = directory(loaded.target.workspace, inputRun, true);
        approved = parse(readFileSync(local(loaded.target.workspace, join(run, 'preview.json'))));
        demand(/^[a-f0-9]{64}$/.test(expectedHash) && subsystemDigest(approved) === expectedHash, 'preview-digest-mismatch'); fresh(approved.created_at, now());
        const stateRoot = join(loaded.target.workspace, '.kintone-env-steward', 'subsystem-deployments'); mkdirSync(stateRoot, { recursive: true, mode: 0o700 }); demand(realpathSync(stateRoot) === stateRoot, 'scope-state-symlink');
        const claim = join(stateRoot, `${subsystemDigest({ origin: loaded.binding.origin, system_id: systemId })}.json`);
        demand(!existsSync(claim), 'system-already-claimed');
        request = transport(loaded); observed = space(await request('space', { id: loaded.binding.space_id }), loaded.binding);
        demand(same(previewDoc(loaded, observed, approved.created_at), approved) && same(parse(readFileSync(join(run, 'configuration.json'))), loaded.system), 'preview-drift');
        durable(claim, { run, preview_sha256: expectedHash, target: loaded.binding });
        journal = openSync(join(run, 'journal.jsonl'), 'wx', 0o600); syncDir(run);
        manifest = { schema_version: '0.1', kind: 'started', target: loaded.binding, preview_sha256: expectedHash, apps: [], business_execution: 'NOT_IMPLEMENTED' }; event('run-started', { preview_sha256: expectedHash }); save();
      }
      const seen = new Set([...loaded.capacity.app_ids.map((id) => integer(id, true)), ...observed.attached.map((a) => a.appId)]);
      async function write(endpoint, body, app) {
        event('write-intent', { endpoint, request_sha256: subsystemDigest(body), ...(app ? { logical_app: app.id, app_id: app.app_id } : {}) }); pending = true;
        const result = await request(endpoint, body);
        if (endpoint === 'create') { keys(result, ['app', 'revision']); integer(result.app, true); integer(result.revision); }
        else if (endpoint === 'deploy') keys(result, []);
        else { keys(result, ['revision']); integer(result.revision); }
        event('write-result', { endpoint, result_sha256: subsystemDigest(result), result }); pending = false; return result;
      }
      for (const definition of loaded.system.apps.slice(manifest.apps.length)) {
        const created = await write('create', { name: definition.name, space: Number(loaded.binding.space_id), thread: Number(loaded.binding.thread_id) });
        const app = { id: definition.id, name: definition.name, app_id: integer(created.app, true), revision: integer(created.revision), phase: 'app-created' };
        demand(!seen.has(app.app_id), 'returned-existing-app'); seen.add(app.app_id); manifest.apps.push(app); save();
        const native = await readNative(request, app.app_id, true); durable(join(run, `initial-${app.app_id}.json`), native); app.native = initial(native, definition, app.revision); event('initial-observed', { app_id: app.app_id, evidence_sha256: subsystemDigest(native) }); save();
        const fields = await write('addFields', { app: app.app_id, properties: definition.properties, revision: app.revision }, app); app.revision = integer(fields.revision); app.phase = 'fields-added'; save();
        const layout = await write('setLayout', { app: app.app_id, layout: [...definition.layout, ...app.native.layout], revision: app.revision }, app); app.revision = integer(layout.revision); app.phase = 'layout-set'; save();
        await write('deploy', { apps: [{ app: app.app_id, revision: app.revision }] }, app); app.phase = 'deploy-requested'; save();
        let deployed = false;
        for (let count = 0; count < 60; count++) { if (count) await clock.sleep(5000); const status = await request('poll', { 'apps[0]': app.app_id }); demand(status.apps?.length === 1 && integer(status.apps[0].app, true) === app.app_id, 'invalid-deploy-status'); if (status.apps[0].status === 'SUCCESS') { deployed = true; break; } demand(status.apps[0].status === 'PROCESSING', 'deployment-failed'); }
        demand(deployed, 'deployment-poll-exhausted');
        const verified = await verifyApp(request, loaded, app, definition); durable(join(run, `verified-${app.app_id}.json`), verified); event('app-verified', { app_id: app.app_id, evidence_sha256: subsystemDigest(verified) }); app.phase = 'verified'; save();
      }
      for (const app of manifest.apps) {
        const finalApp = await verifyApp(request, loaded, app, loaded.system.apps.find((d) => d.id === app.id));
        durable(join(run, `final-${app.app_id}.json`), finalApp); event('final-app-verified', { app_id: app.app_id, evidence_sha256: subsystemDigest(finalApp) });
      }
      const final = space(await request('space', { id: loaded.binding.space_id }), loaded.binding);
      demand(same(final.stable, approved.space) && manifest.apps.every((a) => final.attached.some((m) => m.appId === a.app_id && m.threadId === loaded.binding.thread_id)), 'space-membership-mismatch');
      durable(join(run, 'verification.json'), { schema_version: '0.1', status: 'configuration-verified', target: loaded.binding, apps: manifest.apps.map((a) => ({ id: a.id, app_id: a.app_id, evidence_sha256: subsystemDigest(readFileSync(join(run, `final-${a.app_id}.json`))) })), space: final, business_execution: 'NOT_IMPLEMENTED' });
      manifest.kind = 'configuration-verified'; save(); event('configuration-verified'); return { kind: 'configuration-verified', run, apps: manifest.apps.map(({ id, app_id }) => ({ id, app_id })), businessExecution: 'NOT_IMPLEMENTED' };
    } catch (error) {
      if (journal === undefined) return fail(error);
      const reason = error.code ?? 'local-io-failure';
      try { event('stopped', { reason, outcome_unknown: pending }); manifest.kind = 'stopped'; manifest.reason = reason; manifest.outcome_unknown = pending; save(); } catch {}
      return { kind: 'stopped', run, reason, outcomeUnknown: pending };
    } finally { if (journal !== undefined) closeSync(journal); }
  }
  async function verify(target, sources, systemId, inputRun) {
    try {
      const loaded = load(target, sources, systemId, now(), false, false), run = directory(loaded.target.workspace, inputRun, true), manifest = parse(readFileSync(join(run, 'manifest.json'))), approved = parse(readFileSync(join(run, 'preview.json')));
      demand(manifest.kind === 'configuration-verified' && same(manifest.target, loaded.binding) && same(approved.sources, loaded.hashes) && approved.configuration_sha256 === subsystemDigest(loaded.system) && manifest.apps.length === loaded.system.apps.length && same(manifest.apps.map((a) => a.id), loaded.system.apps.map((a) => a.id)), 'verification-source-mismatch');
      const request = transport(loaded), results = [];
      for (const app of manifest.apps) results.push(await verifyApp(request, loaded, app, loaded.system.apps.find((d) => d.id === app.id)));
      const observed = space(await request('space', { id: loaded.binding.space_id }), loaded.binding); demand(same(observed.stable, approved.space) && manifest.apps.every((a) => observed.attached.some((m) => m.appId === a.app_id && m.threadId === loaded.binding.thread_id)), 'space-membership-mismatch');
      const path = join(run, `reverification-${randomBytes(6).toString('hex')}.json`); durable(path, { timestamp: timestamp(), status: 'configuration-verified', apps: results, space: observed }); return { kind: 'configuration-verified', evidencePath: path, businessExecution: 'NOT_IMPLEMENTED' };
    } catch (error) { return fail(error); }
  }
  const recoveryExecute = (target, sources, systemId, run, expectedHash, recoveryCapacity) => execute(target, sources, systemId, run, expectedHash, recoveryCapacity);
  return { preview, execute, verify, recoveryPreview, recoveryExecute };
}
