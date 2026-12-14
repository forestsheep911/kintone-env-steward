import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createInventoryDevelopmentDeployer, readInventoryDeploymentJournal } from '../../tools/inventory-deployment.mjs';
import { fakeInventoryPlatform } from './inventory-deployment-fake.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const digest = (value) => sha(json(value));
const read = (path) => JSON.parse(readFileSync(path));
const write = (path, value) => writeFileSync(path, json(value));
const start = Date.parse('2026-11-11T00:00:00Z');

async function fixture(t, { firstAppId = 7307, factory = createInventoryDevelopmentDeployer } = {}) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'inventory-recovery-')));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  mkdirSync(join(workspace, '.kintone-env-steward'));
  const origin = 'https://inventory.synthetic.invalid';
  const configPath = join(workspace, '.kintone-env-steward/environments.yaml');
  const config = { schemaVersion: '1.0', activeEnvironmentId: 'customer-source', engagement: { id: 'inventory-test', customerAlias: 'test', artifactRoot: 'outputs/kintone-env-steward' }, workflow: { mode: 'analysis-only', sourceEnvironmentId: 'customer-source', experimentEnvironmentIds: [], targetEnvironmentId: null }, environments: [{ id: 'customer-source', label: 'test', kind: 'customer-source', accessMode: 'read-write', baseUrl: origin, requiredRole: 'system-administrator', credentialRef: { method: 'password', usernameEnv: 'TEST_USER', passwordEnv: 'TEST_PASS' }, appScope: ['*'] }] };
  write(configPath, config);
  const sources = { blueprint: 'blueprint.json', operations: 'operations.json', plan: 'plan.json', capacityEvidence: 'capacity.json' };
  for (const name of ['blueprint', 'operations', 'plan']) writeFileSync(join(workspace, sources[name]), readFileSync(join(root, `tests/fixtures/inventory/${name}.synthetic.json`)));
  const plan = read(join(workspace, sources.plan)); plan.provenance = 'real';
  plan.capacity = { status: 'provided', environment_origin: origin, provenance: 'real', captured_at: new Date(start).toISOString().replace('.000Z', 'Z'), scope: 'environment', coverage: 'complete', quota: { app_limit: 1000, source_ref: 'capacity.json#/app_limit' }, usage: { app_count: 10, source_ref: 'capacity.json#/app_count' } };
  const capacity = { schema_version: '0.1', kind: 'inventory-license-capacity', origin, captured_at: plan.capacity.captured_at, app_limit: 1000, app_count: 10, coverage: 'complete-including-undeployed', source_url: `${origin}/k/admin/system/` };
  write(join(workspace, sources.plan), plan); write(join(workspace, sources.capacityEvidence), capacity);
  let elapsed = 0, originalFailure = true, mutate = () => {}, fault = () => {}, intercepted;
  const clock = { now: () => elapsed, sleep: async (ms) => { elapsed += ms; } };
  const target = { workspace, environmentId: 'customer-source', expectedOrigin: origin };
  const originalDirectory = join(workspace, 'outputs/kintone-env-steward/original');
  let runDirectory = originalDirectory;
  const platform = fakeInventoryPlatform({ now: clock.now, runDirectory: () => runDirectory, firstAppId, mutate: (...args) => mutate(...args) });
  const dependencies = { clock, now: () => start + elapsed, env: { TEST_USER: 'test-user', TEST_PASS: 'secret-password' }, fault: (name) => fault(name), fetch: async (url, options) => {
    if (originalFailure && options.method === 'POST' && url.pathname.endsWith('/form/fields.json') && platform.apps.size === 2) return new Response('{}', { status: 400 });
    if (intercepted) { const response = await intercepted(url, options); if (response) return response; }
    return platform.fetch(url, options);
  } };
  const deployer = factory(dependencies);
  const first = await deployer.preview(target, sources, originalDirectory);
  assert.equal(first.kind, 'previewed', json(first));
  const stopped = await deployer.execute(target, sources, originalDirectory, first.sha256);
  assert.equal(stopped.kind, 'stopped', json(stopped)); assert.equal(stopped.reason, 'http-request-failed:400');
  originalFailure = false;
  const oldBundle = read(join(originalDirectory, 'configuration.json')), blueprint = read(join(workspace, sources.blueprint));
  oldBundle.schema_version = '0.1'; oldBundle.native_mapping_profile = 'kintone-inventory-native/0.1';
  for (const constraint of oldBundle.constraints.fields) {
    if (constraint.native.type !== 'NUMBER') continue;
    const { binding, operation_required: required } = constraint;
    const definition = blueprint.apps[binding.app];
    const field = binding.table ? definition.fields[binding.table].fields[binding.field] : definition.fields[binding.field];
    const app = oldBundle.apps.find((app) => app.blueprint_app === binding.app);
    const native = binding.table ? app.properties[definition.fields[binding.table].code].fields[field.code] : app.properties[field.code];
    native.minValue = field.minimum; native.maxValue = field.maximum;
    delete required.minimum; delete required.maximum;
  }
  write(join(originalDirectory, 'configuration.json'), oldBundle);
  const originalPreview = read(join(originalDirectory, 'preview.json'));
  originalPreview.configuration_sha256 = digest(oldBundle); originalPreview.compiler.native_profile = oldBundle.native_mapping_profile;
  write(join(originalDirectory, 'preview.json'), originalPreview);
  const events = readInventoryDeploymentJournal(join(originalDirectory, 'journal.jsonl'));
  for (const event of events) { event.schema_version = '0.1'; delete event.http_error; }
  events[0].preview_sha256 = digest(originalPreview);
  const purchase = events[13].binding, product = events[11].binding;
  events[15].request_sha256 = digest({ app: purchase.app_id, properties: oldBundle.apps.find((app) => app.role === 'purchase_orders').properties, revision: purchase.revision });
  const saveEvents = () => writeFileSync(join(originalDirectory, 'journal.jsonl'), events.map((event) => JSON.stringify(event)).join('\n') + '\n');
  saveEvents();
  const manifest = read(join(originalDirectory, 'manifest.json')); manifest.schema_version = '0.1'; delete manifest.http_error; manifest.preview_sha256 = digest(originalPreview); write(join(originalDirectory, 'manifest.json'), manifest);
  const lockPath = join(workspace, '.kintone-env-steward/inventory-deployments', `${digest({ origin, space: '11', system: plan.system.system_id })}.json`);
  const lock = read(lockPath); lock.preview_sha256 = digest(originalPreview); write(lockPath, lock);
  const initial = read(join(originalDirectory, `initial-${purchase.app_id}.json`));
  write(join(originalDirectory, 'stopped-readback.json'), { captured_at: new Date(start + elapsed).toISOString(), origin, mode: 'read-only-reconciliation', observations: { purchase_fields: initial.fields, purchase_layout: initial.layout, space: { ...originalPreview.space, permissions: { createApp: originalPreview.space.createApp }, attachedApps: [{ appId: '90', threadId: '22' }, { appId: product.app_id, threadId: '22' }] } } });
  elapsed += 1200000;
  capacity.captured_at = new Date(start + elapsed).toISOString().replace('.000Z', 'Z'); capacity.app_count += 2;
  plan.capacity.captured_at = capacity.captured_at; plan.capacity.usage.app_count = capacity.app_count;
  plan.capacity.quota.source_ref = 'fresh-capacity.json#/app_limit'; plan.capacity.usage.source_ref = 'fresh-capacity.json#/app_count';
  const currentSources = { ...sources, plan: 'fresh-plan.json', capacityEvidence: 'fresh-capacity.json' };
  write(join(workspace, currentSources.plan), plan); write(join(workspace, currentSources.capacityEvidence), capacity);
  const original = { directory: originalDirectory, plan_path: join(workspace, sources.plan), capacity_path: join(workspace, sources.capacityEvidence) };
  const draftPath = join(workspace, 'draft.json');
  const draft = { schema_version: '0.1', kind: 'inventory-draft-browser-evidence', origin, captured_at: capacity.captured_at, source_url: `${origin}/k/admin/app/index`, source_kind: 'browser-observation', app_id: purchase.app_id, name: purchase.name, space_id: '11', status: 'draft' };
  write(draftPath, draft);
  const directory = join(workspace, 'outputs/kintone-env-steward/recovery');
  runDirectory = directory; platform.calls.length = 0;
  const preview = (path = directory) => deployer.previewRecovery(target, currentSources, original, draftPath, path);
  const execute = (approved, path = directory) => { runDirectory = path; return deployer.executeRecovery(target, currentSources, path, approved.sha256); };
  return { workspace, config, configPath, target, sources: currentSources, original, originalPreview, originalDirectory, events, saveEvents, lockPath, directory, draft, draftPath, plan, capacity, platform, product, purchase, preview, execute, dependencies, setRunDirectory: (path) => { runDirectory = path; }, advance: (ms) => { elapsed += ms; }, mutate: (fn) => { mutate = fn; }, fault: (fn) => { fault = fn; }, intercept: (fn) => { intercepted = fn; } };
}
const writes = (f) => f.platform.calls.filter((call) => call.method !== 'GET');
async function previewed(f, path) { const result = await f.preview(path); assert.equal(result.kind, 'previewed', json(result)); return result; }
function originals(f) { return Object.fromEntries([f.lockPath, ...readdirSync(f.originalDirectory).map((file) => join(f.originalDirectory, file))].map((path) => [path, sha(readFileSync(path))])); }

export { fixture, root, json, sha, digest, read, write, start, writes, previewed, originals };
