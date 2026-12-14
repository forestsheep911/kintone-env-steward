import { readFileSync, writeFileSync, openSync, closeSync, fsyncSync, mkdirSync, realpathSync, renameSync, existsSync } from 'node:fs';
import { resolve, join, dirname, basename, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';
import Ajv2020 from 'ajv/dist/2020.js';
import { compileInventoryConfiguration } from './inventory-configuration.mjs';
import { validateChangePlan, assessPlanCapacity } from './blueprint-plan-validation.mjs';
import { parseStrictJson } from './strict-json.mjs';
import { inventoryDeploymentSchema } from './inventory-deployment-schema.mjs';
import { parseYaml } from '../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/yaml-lite.mjs';
import { resolveMcpEnvironment, createSerialToolQueue } from '../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/readonly-runtime.mjs';

const scripts = new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/', import.meta.url);
const limits = { freshness_seconds: 900, interval_ms: 1000, timeout_ms: 30000, response_bytes: 2097152, poll_count: 60, poll_interval_ms: 5000 };
const endpoints = {
  space: ['GET', '/k/v1/space.json'], create: ['POST', '/k/v1/preview/app.json'],
  initialFields: ['GET', '/k/v1/preview/app/form/fields.json'], initialLayout: ['GET', '/k/v1/preview/app/form/layout.json'],
  addFields: ['POST', '/k/v1/preview/app/form/fields.json'], putLayout: ['PUT', '/k/v1/preview/app/form/layout.json'],
  deploy: ['POST', '/k/v1/preview/app/deploy.json'], poll: ['GET', '/k/v1/preview/app/deploy.json'],
  metadata: ['GET', '/k/v1/app.json'], settings: ['GET', '/k/v1/preview/app/settings.json'],
  fields: ['GET', '/k/v1/app/form/fields.json'], layout: ['GET', '/k/v1/app/form/layout.json'],
};
const systemTypes = new Set(['RECORD_NUMBER', 'CREATOR', 'CREATED_TIME', 'MODIFIER', 'UPDATED_TIME', 'STATUS', 'STATUS_ASSIGNEE', 'CATEGORY']);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const digest = (value) => sha(json(value));
const same = (a, b) => isDeepStrictEqual(a, b);
const ajv = new Ajv2020({ strict: true }).addSchema(inventoryDeploymentSchema);
const validators = Object.fromEntries(['preview', 'capacity', 'outcome', 'event', 'draftEvidence', 'recoveryPreview', 'continuationPreview'].map((name) => [name, ajv.compile({ $ref: `${inventoryDeploymentSchema.$id}#/$defs/${name}` })]));
class Refusal extends Error { constructor(code, httpError) { super(code); this.code = code; if (httpError) this.httpError = httpError; } }
const demand = (condition, code) => { if (!condition) throw new Refusal(code); };
const checked = (kind, value) => { demand(validators[kind](value), `invalid-${kind}`); return value; };
function parse(bytes) { const parsed = parseStrictJson(bytes); demand(!parsed.errors.length, 'invalid-json'); return parsed.value; }
function integer(value, positive = false) {
  demand((typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value)) || (typeof value === 'number' && Number.isSafeInteger(value)), 'invalid-native-integer');
  demand(Number.isSafeInteger(Number(value)) && Number(value) >= (positive ? 1 : 0), 'invalid-native-integer');
  return String(value);
}
function fresh(at, now) { const age = now - Date.parse(at); demand(Number.isFinite(age) && age >= 0 && age <= limits.freshness_seconds * 1000, 'evidence-expired-or-future'); }
function origin(value) { let url; try { url = new URL(value); } catch { throw new Refusal('invalid-origin'); } demand(url.protocol === 'https:' && url.origin === value, 'invalid-origin'); return value; }
function contained(root, path) { const rel = relative(root, path); demand(rel !== '' && !rel.startsWith('..') && !isAbsolute(rel), 'path-outside-workspace'); return path; }
function localFile(workspace, path) { return contained(workspace, realpathSync(resolve(workspace, path))); }
function outputPath(workspace, path, existing) {
  const root = join(workspace, 'outputs', 'kintone-env-steward');
  const target = contained(root, resolve(workspace, path));
  if (existing) { demand(realpathSync(target) === target, 'output-symlink'); return target; }
  let ancestor = dirname(target);
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  demand(realpathSync(ancestor) === ancestor, 'output-symlink');
  return target;
}
function syncDirectory(path) { const fd = openSync(path, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } }
function durableNew(path, bytes) { const fd = openSync(path, 'wx', 0o600); try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); } syncDirectory(dirname(path)); }
function atomic(path, value) { const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`; durableNew(temporary, json(value)); renameSync(temporary, path); syncDirectory(dirname(path)); }
function implementationDigest() {
  const files = ['deploy-inventory-development.mjs', 'inventory-deployment.mjs', 'inventory-deployment-schema.mjs', 'inventory-configuration.mjs', 'inventory-profile.mjs', 'blueprint-plan-validation.mjs', 'business-operation-validation.mjs', 'blueprint-v02-validation.mjs', 'strict-json.mjs', '../package-lock.json',
    ...['readonly-runtime', 'yaml-lite', 'validate-environments'].map((name) => `../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/${name}.mjs`),
    ...['blueprint', 'blueprint-v0.2', 'business-operation', 'inventory-configuration', 'change-plan', 'inventory-deployment'].map((name) => `../plugins/kintone-env-steward/skills/kintone-env-steward/references/${name}.schema.json`)];
  return digest(files.map((name) => ({ name, sha256: sha(readFileSync(new URL(name, import.meta.url))) })));
}

function configuration(target, write = false) {
  const path = localFile(target.workspace, '.kintone-env-steward/environments.yaml');
  const before = readFileSync(path);
  const validation = spawnSync(process.execPath, [fileURLToPath(new URL('validate-environments.mjs', scripts)), '-'], { input: before, encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024, env: { PATH: process.env.PATH } });
  demand(validation.status === 0, 'invalid-environment-configuration');
  const bytes = readFileSync(path);
  demand(before.equals(bytes), 'configuration-changed-during-validation');
  let document; try { document = bytes.toString().trim().startsWith('{') ? parse(bytes) : parseYaml(bytes.toString()); } catch { throw new Refusal('invalid-environment-configuration'); }
  const selected = document.environments.filter((entry) => entry.id === target.environmentId);
  demand(document.activeEnvironmentId === target.environmentId && selected.length === 1, 'environment-selection-mismatch');
  const environment = selected[0];
  demand(environment.baseUrl === origin(target.expectedOrigin), 'environment-origin-mismatch');
  demand(environment.credentialRef.method === 'password' && Object.keys(environment.credentialRef).sort().join(',') === 'method,passwordEnv,usernameEnv', 'password-injection-required');
  if (write) demand(environment.accessMode === 'read-write', 'read-write-required');
  return { document, environment, hash: sha(bytes) };
}
function load(target, sources, now, write = false) {
  target = { ...target, workspace: realpathSync(target.workspace) };
  const files = Object.fromEntries(['blueprint', 'operations', 'plan', 'capacityEvidence'].map((key) => [key, localFile(target.workspace, sources[key])]));
  const bytes = Object.fromEntries(Object.entries(files).map(([key, path]) => [key, readFileSync(path)]));
  const compiled = compileInventoryConfiguration(bytes.blueprint, bytes.operations);
  demand(!compiled.errors.length, 'invalid-inventory-contract');
  const blueprint = parse(bytes.blueprint), plan = parse(bytes.plan), capacity = checked('capacity', parse(bytes.capacityEvidence));
  demand(!validateChangePlan(plan, blueprint, bytes.blueprint).length, 'invalid-change-plan');
  demand(plan.provenance === 'real' && plan.system.apps.length === 6, 'real-six-app-plan-required');
  demand(plan.target.environment_origin === origin(target.expectedOrigin) && capacity.origin === target.expectedOrigin, 'source-origin-mismatch');
  demand(plan.target.existing_apps_policy === 'preserve-all' && plan.target.creation_location.kind === 'existing-ordinary-space' && plan.impact.scope === 'new-apps-only' && plan.recovery.strategy === 'stop-and-preserve', 'unsupported-deployment-scope');
  demand(capacity.source_url.startsWith(`${target.expectedOrigin}/`), 'capacity-source-origin-mismatch');
  const evidence = plan.capacity;
  demand(evidence.status === 'provided' && evidence.coverage === 'complete' && evidence.captured_at === capacity.captured_at && evidence.quota.app_limit === capacity.app_limit && evidence.usage.app_count === capacity.app_count && evidence.quota.source_ref === `${basename(files.capacityEvidence)}#/app_limit` && evidence.usage.source_ref === `${basename(files.capacityEvidence)}#/app_count`, 'capacity-binding-mismatch');
  fresh(capacity.captured_at, now);
  const assessed = assessPlanCapacity(plan, blueprint, bytes.blueprint, { as_of: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'), max_age_seconds: limits.freshness_seconds });
  demand(assessed.capacity?.status === 'sufficient', 'capacity-insufficient');
  let baselineHash = null;
  let knownExistingIds = [];
  if (plan.baseline.status === 'referenced') {
    const baseline = readFileSync(localFile(target.workspace, plan.baseline.source_ref));
    baselineHash = sha(baseline);
    demand(baselineHash === plan.baseline.sha256, 'baseline-digest-mismatch');
    const observed = parse(baseline);
    demand(observed?.target?.base_url === target.expectedOrigin, 'baseline-origin-mismatch');
    demand(Array.isArray(observed.target.app_scope), 'invalid-baseline-app-scope');
    knownExistingIds = observed.target.app_scope.map((id) => integer(id, true));
  }
  const config = configuration(target, write);
  const binding = { environment_id: target.environmentId, origin: target.expectedOrigin, space_id: plan.target.creation_location.space_id, thread_id: plan.target.creation_location.thread_id, system_id: plan.system.system_id, credential_ref: config.environment.credentialRef };
  return { target, blueprint, plan, capacity, knownExistingIds, bundle: compiled.bundle, config, binding, hashes: { ...Object.fromEntries(Object.entries(bytes).map(([key, value]) => [key, sha(value)])), baseline: baselineHash } };
}
function spaceProjection(raw, binding) {
  demand(raw && integer(raw.id, true) === binding.space_id && raw.isGuest === false && integer(raw.defaultThread, true) === binding.thread_id && typeof raw.name === 'string' && raw.name.length > 0 && typeof raw.isPrivate === 'boolean' && ['EVERYONE', 'ADMIN'].includes(raw.permissions?.createApp) && Array.isArray(raw.attachedApps), 'space-binding-mismatch');
  const attached = raw.attachedApps.map((app) => ({ appId: integer(app.appId, true), threadId: integer(app.threadId, true) }));
  demand(new Set(attached.map((app) => app.appId)).size === attached.length, 'invalid-space-membership');
  return { stable: { id: binding.space_id, defaultThread: binding.thread_id, isGuest: false, name: raw.name, isPrivate: raw.isPrivate, createApp: raw.permissions.createApp }, attached };
}
function previewDocument(loaded, space, created_at, run_label) {
  const { bundle, plan, binding, hashes } = loaded;
  const owner = new Map(plan.steps.filter((step) => step.action === 'create_app').map((step) => [step.id, step.blueprint_app]));
  const apps = bundle.apps.map((app) => ({ role: app.role, blueprint_app: app.blueprint_app, name: `[${run_label}] ${[...app.name].slice(0, 49).join('')}` }));
  const actions = plan.steps.map((step) => ({ step: step.id, action: step.action, blueprint_app: step.blueprint_app ?? owner.get(step.target.created_by), app: step.action === 'create_app' ? 'returned-by-this-create' : `returned-by:${step.target.created_by}`, revision: 'latest-returned-settings-revision' }));
  const creates = actions.filter((action) => action.action === 'create_app').length;
  const deploys = actions.filter((action) => action.action === 'deploy_app').length;
  return checked('preview', { schema_version: '0.1', kind: 'inventory-development-preview', created_at, run_label, target: binding, space, sources: hashes,
    compiler: { version: 'inventory-deployer/0.1', native_profile: bundle.native_mapping_profile, implementation_sha256: implementationDigest() }, configuration_sha256: digest(bundle), apps, actions, limits,
    request_estimate: { execution_minimum: 2 + actions.length + creates * 2 + deploys * 3, execution_maximum: 2 + actions.length + creates * 2 + deploys * (limits.poll_count + 2), writes: actions.length, preview_reads: 1 }, recovery: 'stop-and-preserve-no-resume', business_execution: 'NOT IMPLEMENTED' });
}

async function boundedResponseBytes(response) {
  demand(!response.headers.get('content-length') || Number(response.headers.get('content-length')) <= limits.response_bytes, 'response-too-large');
  const reader = response.body?.getReader();
  demand(reader, 'response-body-unavailable');
  const chunks = []; let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limits.response_bytes) { await reader.cancel().catch(() => {}); throw new Refusal('response-too-large'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
function safeHttpError(status, bytes, bodyStatus, request, secrets) {
  const result = { schema_version: '0.1', status, code: null, field_paths: [], body_status: bodyStatus };
  if (bodyStatus !== 'parsed') return result;
  const parsed = parseStrictJson(bytes);
  if (parsed.errors.length || !parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) return { ...result, body_status: 'invalid-json' };
  const safe = (value) => !secrets.some((secret) => secret && value.includes(secret));
  if (typeof parsed.value.code === 'string' && /^(CB|GAIA)_[A-Z]{2}[0-9]{2}$/.test(parsed.value.code) && safe(parsed.value.code)) result.code = parsed.value.code;
  const aliases = new Map();
  function visit(value, pointer, forms, skipChildren = false) {
    if (pointer) for (const form of [pointer, ...forms]) aliases.set(form, pointer);
    if (!value || typeof value !== 'object' || skipChildren) return;
    for (const [key, child] of Object.entries(value)) {
      if (!/^[A-Za-z0-9_]+$/.test(key)) continue;
      const nextPointer = `${pointer}/${key}`;
      const nextForms = forms.flatMap((form) => form ? [`${form}.${key}`, `${form}[${key}]`] : [key]);
      visit(child, nextPointer, nextForms, key === 'options' && value.type === 'DROP_DOWN');
    }
  }
  visit(request, '', ['']);
  if (parsed.value.errors && typeof parsed.value.errors === 'object' && !Array.isArray(parsed.value.errors)) {
    for (const key of Object.keys(parsed.value.errors)) {
      const path = aliases.get(key);
      if (path && path.length <= 1024 && safe(path) && !result.field_paths.includes(path)) result.field_paths.push(path);
      if (result.field_paths.length === 100) break;
    }
  }
  result.field_paths.sort();
  return result;
}

function decimal(value) {
  demand(typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value), 'invalid-native-decimal');
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.');
  const normalized = whole.replace(/^0+(?=\d)/, '') + (fraction.replace(/0+$/, '') ? `.${fraction.replace(/0+$/, '')}` : '');
  return negative && normalized !== '0' ? `-${normalized}` : normalized;
}
function nativeFields(actual, expected) {
  demand(actual && typeof actual === 'object' && !Array.isArray(actual) && same(Object.keys(actual).sort(), Object.keys(expected).sort()), 'native-field-membership-mismatch');
  for (const [code, wanted] of Object.entries(expected)) {
    const field = actual[code];
    demand(field && typeof field === 'object', 'native-field-shape-mismatch');
    const copy = structuredClone(field);
    const comparable = structuredClone(wanted);
    for (const key of ['minValue', 'maxValue']) if (Object.hasOwn(wanted, key)) { copy[key] = decimal(copy[key]); comparable[key] = decimal(wanted[key]); }
    for (const key of ['maxLength', 'displayScale']) if (key in copy && copy[key] !== '') copy[key] = Number(integer(copy[key]));
    if (copy.options) for (const option of Object.values(copy.options)) option.index = Number(integer(option.index));
    for (const [key, value] of Object.entries(copy)) {
      if (Object.hasOwn(wanted, key)) continue;
      const defaults = {
        SINGLE_LINE_TEXT: { defaultValue: [''], minLength: ['', '0', 0], maxLength: [''], expression: [''], hideExpression: [false] },
        MULTI_LINE_TEXT: { defaultValue: [''] },
        NUMBER: { defaultValue: [''], expression: [''], digit: [true, false], unit: [''], unitPosition: ['BEFORE', 'AFTER'] },
        DROP_DOWN: { defaultValue: [''] },
        DATE: { defaultValue: [''], defaultNowValue: [false], unique: [false] }, DATETIME: { defaultValue: [''], defaultNowValue: [false], unique: [false] },
        USER_SELECT: { defaultValue: [[]], entities: [[]] }, SUBTABLE: {},
      };
      const allowed = key === 'noLabel' && typeof value === 'boolean'
        || (defaults[wanted.type]?.[key] ?? []).some((neutral) => same(value, neutral));
      demand(allowed, `unclassified-native-field-property:${code}`);
      delete copy[key];
    }
    if (wanted.type === 'SUBTABLE') { nativeFields(copy.fields, wanted.fields); copy.fields = wanted.fields; }
    demand(same(copy, comparable), `native-field-value-mismatch:${code}`);
  }
}
function nativeLayout(actual) {
  demand(Array.isArray(actual), 'invalid-native-layout');
  return actual.map((row) => {
    demand(row && ['ROW', 'SUBTABLE'].includes(row.type) && Array.isArray(row.fields), 'invalid-native-layout');
    demand(Object.keys(row).every((key) => ['type', 'fields', ...(row.type === 'SUBTABLE' ? ['code'] : [])].includes(key)), 'unclassified-native-layout-property');
    return { type: row.type, ...(row.type === 'SUBTABLE' ? { code: row.code } : {}), fields: row.fields.map((field) => {
      demand(field && Object.keys(field).every((key) => ['type', 'code', 'size'].includes(key)) && typeof field.type === 'string' && typeof field.code === 'string', 'invalid-native-layout-field');
      if (field.size !== undefined) demand(field.size && Object.keys(field.size).every((key) => ['width', 'height', 'innerHeight'].includes(key)) && Object.values(field.size).every((value) => /^\d+$/.test(String(value))), 'invalid-native-layout-size');
      return { type: field.type, code: field.code };
    }) };
  });
}
function initialNative(fields, layout, binding, declared) {
  demand(integer(fields.revision) === binding.revision && integer(layout.revision) === binding.revision, 'initial-revision-mismatch');
  demand(fields.properties && Object.keys(fields.properties).length > 0, 'missing-native-system-fields');
  for (const [code, field] of Object.entries(fields.properties)) {
    demand(systemTypes.has(field.type) && field.code === code && !Object.hasOwn(declared, code), 'unexpected-initial-field');
    demand(Object.keys(field).every((key) => ['type', 'code', 'label', 'noLabel', 'enabled'].includes(key)), 'unclassified-system-field-property');
    if (['STATUS', 'STATUS_ASSIGNEE', 'CATEGORY'].includes(field.type)) demand(field.enabled === false || (field.type === 'STATUS_ASSIGNEE' && field.enabled === undefined), 'unexpected-system-feature');
  }
  const types = Object.values(fields.properties).map((field) => field.type);
  demand(new Set(types).size === types.length && [...systemTypes].every((type) => types.includes(type)), 'missing-native-system-fields');
  const rows = nativeLayout(layout.layout);
  demand(rows.every((row) => row.type === 'ROW' && row.fields.every((field) => fields.properties[field.code]?.type === field.type)), 'unexpected-initial-layout');
  return { properties: fields.properties, layout: rows };
}

function scopeLockPath(loaded) {
  return join(loaded.target.workspace, '.kintone-env-steward', 'inventory-deployments', `${digest({ origin: loaded.binding.origin, space: loaded.binding.space_id, system: loaded.binding.system_id })}.json`);
}
function boundRequest(step, binding, definition, name, target) {
  if (step.action === 'create_app') return { endpoint: 'create', body: { name, space: Number(target.space_id), thread: Number(target.thread_id) } };
  demand(binding, 'missing-durable-app-binding');
  if (step.action === 'add_fields') return { endpoint: 'addFields', body: { app: binding.app_id, properties: definition.properties, revision: binding.revision } };
  if (step.action === 'apply_layout') return { endpoint: 'putLayout', body: { app: binding.app_id, layout: [...definition.layout, ...binding.native.layout], revision: binding.revision } };
  demand(step.action === 'deploy_app', 'unsupported-plan-action');
  return { endpoint: 'deploy', body: { apps: [{ app: binding.app_id, revision: binding.revision }] } };
}
function verifyNative(item, binding, definition) {
  demand(item.app_id === binding.app_id && integer(item.fields.revision) === integer(item.layout.revision), 'deployed-revision-mismatch');
  const declared = Object.fromEntries(Object.entries(item.fields.properties ?? {}).filter(([code]) => !Object.hasOwn(binding.native.properties, code)));
  nativeFields(declared, definition.properties);
  const system = Object.fromEntries(Object.entries(item.fields.properties ?? {}).filter(([code]) => Object.hasOwn(binding.native.properties, code)));
  demand(same(system, binding.native.properties), 'system-fields-changed');
  demand(same(nativeLayout(item.layout.layout), [...definition.layout, ...binding.native.layout]), 'native-layout-mismatch');
}
function historicalBundle(loaded) {
  demand(loaded.bundle.schema_version === '0.2' && loaded.bundle.native_mapping_profile === 'kintone-inventory-native/0.2', 'unsupported-recovery-compiler');
  const before = structuredClone(loaded.bundle);
  before.schema_version = '0.1'; before.native_mapping_profile = 'kintone-inventory-native/0.1';
  const changes = [];
  for (const constraint of before.constraints.fields) {
    if (constraint.native.type !== 'NUMBER') continue;
    const { binding, operation_required: required } = constraint;
    demand(required.implementation === 'NOT IMPLEMENTED', 'unsupported-range-enforcement');
    const app = before.apps.find((entry) => entry.blueprint_app === binding.app);
    const blueprintApp = loaded.blueprint.apps[binding.app];
    const field = binding.table ? blueprintApp.fields[binding.table].fields[binding.field] : blueprintApp.fields[binding.field];
    const native = binding.table ? app.properties[blueprintApp.fields[binding.table].code].fields[field.code] : app.properties[field.code];
    for (const [property, bound] of [['minValue', 'minimum'], ['maxValue', 'maximum']]) {
      const value = field[bound], [whole, fraction = ''] = value.split('.');
      const expected = BigInt(whole) + (/[1-9]/.test(fraction) ? property === 'minValue' && value.startsWith('-') ? -1n : property === 'maxValue' && !value.startsWith('-') ? 1n : 0n : 0n);
      demand(native[property] === expected.toString() && required[bound] === value, 'unsupported-numeric-upgrade');
      if (native[property] !== value) changes.push({ app: binding.app, field: field.code, property, before: value, after: native[property] });
      native[property] = value;
      delete required[bound];
    }
  }
  demand(changes.length > 0, 'missing-numeric-upgrade');
  return { before, upgrade: { from: before.native_mapping_profile, to: loaded.bundle.native_mapping_profile, changes, deferred_enforcement: 'NOT IMPLEMENTED', before_sha256: digest(before), after_sha256: digest(loaded.bundle) } };
}
function recoverySource(loaded, sources, input) {
  const workspace = loaded.target.workspace;
  const directory = outputPath(workspace, input.directory, true);
  const hashes = {};
  function read(path, key) {
    const canonical = localFile(workspace, path);
    demand(canonical === resolve(workspace, path), 'recovery-source-symlink');
    const bytes = readFileSync(canonical); hashes[key] = sha(bytes);
    return parse(bytes);
  }
  const approved = checked('preview', read(join(directory, 'preview.json'), 'preview'));
  const storedBundle = read(join(directory, 'configuration.json'), 'configuration');
  const manifest = checked('outcome', read(join(directory, 'manifest.json'), 'manifest'));
  const observation = read(join(directory, 'preview-observation.json'), 'preview_observation');
  const lockPath = scopeLockPath(loaded), lock = read(lockPath, 'scope_lock');
  demand(same(lock, { schema_version: '0.1', directory, preview_sha256: hashes.preview }), 'original-scope-lock-mismatch');
  const planPath = localFile(workspace, input.plan_path), capacityPath = localFile(workspace, input.capacity_path);
  demand(planPath === resolve(workspace, input.plan_path) && capacityPath === resolve(workspace, input.capacity_path), 'recovery-source-symlink');
  const capacity = read(capacityPath, 'capacity');
  const old = load(loaded.target, { ...sources, plan: planPath, capacityEvidence: capacityPath }, Date.parse(capacity.captured_at));
  demand(same(old.hashes, approved.sources), 'original-source-digest-mismatch');
  hashes.plan = old.hashes.plan;
  demand(same(old.binding, loaded.binding), 'original-target-mismatch');
  const normalize = (plan) => {
    const copy = structuredClone(plan);
    delete copy.capacity.captured_at;
    delete copy.capacity.quota.app_limit; delete copy.capacity.quota.source_ref;
    delete copy.capacity.usage.app_count; delete copy.capacity.usage.source_ref;
    return copy;
  };
  demand(same(normalize(old.plan), normalize(loaded.plan)), 'recovery-plan-scope-changed');
  const { before, upgrade } = historicalBundle(loaded);
  demand(same(before, storedBundle) && digest(storedBundle) === approved.configuration_sha256, 'historical-configuration-mismatch');
  const oldPreview = previewDocument({ ...old, bundle: storedBundle }, approved.space, approved.created_at, approved.run_label);
  oldPreview.compiler.implementation_sha256 = approved.compiler.implementation_sha256;
  demand(same(oldPreview, approved), 'historical-preview-mismatch');
  const journalPath = join(directory, 'journal.jsonl');
  demand(localFile(workspace, journalPath) === journalPath, 'recovery-source-symlink');
  hashes.journal = sha(readFileSync(journalPath));
  const events = readInventoryDeploymentJournal(journalPath);
  demand(events.length === 17, 'unsupported-stopped-prefix');
  let lastTime = Date.parse(approved.created_at);
  for (const entry of events) {
    const time = Date.parse(entry.timestamp);
    demand(same(entry.target, approved.target) && Number.isFinite(time) && time >= lastTime, 'original-event-target-or-time-mismatch');
    lastTime = time;
  }
  let cursor = 0;
  function next(kind) { const entry = events[cursor++]; demand(entry?.event === kind, 'unsupported-stopped-prefix'); return entry; }
  const started = next('run-started');
  demand(started.preview_sha256 === hashes.preview && started.configuration_sha256 === observation.configuration_sha256 && ['read-only', 'read-write'].includes(observation.access_mode) && Array.isArray(observation.attached_apps), 'original-start-mismatch');
  const seen = new Set([...old.knownExistingIds, ...observation.attached_apps.map((app) => integer(app.appId, true))]);
  const bindings = new Map(), evidence = new Map();
  const definitions = new Map(storedBundle.apps.map((app) => [app.blueprint_app, app]));
  const names = new Map(approved.apps.map((app) => [app.blueprint_app, app.name]));
  const expectedActions = ['create_app', 'add_fields', 'apply_layout', 'deploy_app', 'create_app', 'add_fields'];
  demand(same(old.plan.steps.slice(0, 6).map((step) => step.action), expectedActions), 'unsupported-stopped-prefix');
  function observed(current, stage) {
    const entry = next('read-observed');
    const item = read(join(directory, `${stage === 'initial' ? 'initial' : 'native'}-${current.app_id}.json`), `${stage}_${current.role}`);
    demand(same(Object.keys(item).sort(), ['app_id', 'fields', 'layout']) && item.app_id === current.app_id && entry.app_id === current.app_id && entry.stage === stage && entry.evidence_sha256 === digest(item), 'original-evidence-mismatch');
    return item;
  }
  for (const [index, step] of old.plan.steps.slice(0, 6).entries()) {
    const creation = step.action === 'create_app', previous = creation ? undefined : bindings.get(step.target.created_by);
    const definition = definitions.get(creation ? step.blueprint_app : previous?.blueprint_app);
    demand(definition && (index < 4 ? definition.role === 'products' : definition.role === 'purchase_orders'), 'unsupported-recovery-roles');
    const request = boundRequest(step, previous, definition, names.get(definition.blueprint_app), loaded.binding);
    const intent = next('write-intent');
    demand(intent.step === step.id && intent.endpoint === request.endpoint && intent.method === endpoints[request.endpoint][0] && intent.request_sha256 === digest(request.body), 'original-intent-mismatch');
    if (index === 5) break;
    const result = next('write-result'), binding = result.binding;
    demand(result.step === step.id && binding.blueprint_app === definition.blueprint_app && binding.role === definition.role && binding.name === names.get(definition.blueprint_app) && binding.phase === step.action, 'original-result-binding-mismatch');
    if (creation) { demand(!seen.has(binding.app_id), 'original-duplicate-app-id'); seen.add(binding.app_id); }
    else demand(binding.app_id === previous.app_id && (request.endpoint === 'deploy' ? binding.revision === previous.revision : BigInt(binding.revision) > BigInt(previous.revision)), 'original-result-revision-mismatch');
    const response = creation ? { app: binding.app_id, revision: binding.revision } : request.endpoint === 'deploy' ? {} : { revision: binding.revision };
    demand(result.response_sha256 === digest(response), 'original-response-mismatch');
    const current = { ...binding, ...(previous ? { native: previous.native } : {}) };
    bindings.set(creation ? step.id : step.target.created_by, current);
    if (creation) {
      const item = observed(current, 'initial');
      current.native = initialNative(item.fields, item.layout, current, definition.properties);
      evidence.set(`initial-${current.app_id}`, item);
    }
    if (request.endpoint === 'deploy') {
      const item = observed(current, 'deployed'); verifyNative(item, current, definition);
      current.phase = 'verified';
      const verified = next('read-verified'), { native, ...durable } = current;
      demand(same(verified.binding, durable) && verified.evidence_sha256 === digest(item), 'original-verification-mismatch');
      evidence.set(`native-${current.app_id}`, item);
    }
  }
  const stopped = next('stopped');
  demand(cursor === events.length && stopped.reason === 'http-request-failed:400' && stopped.outcome_unknown === true, 'unsupported-stopped-prefix');
  const durable = [...bindings.values()].map(({ native, ...binding }) => binding);
  demand(manifest.status === 'stopped' && manifest.preview_sha256 === hashes.preview && same(manifest.target, loaded.binding) && same(manifest.apps, durable) && manifest.reason === stopped.reason && manifest.outcome_unknown === true && same(manifest.http_error, stopped.http_error), 'original-manifest-mismatch');
  const [product, purchase] = bindings.values();
  demand(same(definitions.get(product.blueprint_app), loaded.bundle.apps.find((app) => app.blueprint_app === product.blueprint_app)), 'recovery-product-definition-changed');
  const readback = read(join(directory, 'stopped-readback.json'), 'stopped_readback');
  const purchaseInitial = evidence.get(`initial-${purchase.app_id}`);
  demand(readback.origin === loaded.binding.origin && readback.mode === 'read-only-reconciliation' && Date.parse(readback.captured_at) >= lastTime && same(readback.observations?.purchase_fields, purchaseInitial.fields) && same(readback.observations?.purchase_layout, purchaseInitial.layout), 'original-readback-mismatch');
  const oldSpace = spaceProjection(readback.observations.space, loaded.binding);
  demand(same(oldSpace.stable, approved.space) && oldSpace.attached.some((app) => app.appId === product.app_id && app.threadId === loaded.binding.thread_id) && !oldSpace.attached.some((app) => app.appId === purchase.app_id), 'original-readback-space-mismatch');
  const steps = loaded.plan.steps.slice(5);
  demand(steps.length === 19 && steps.filter((step) => step.action === 'create_app').length === 4, 'unsupported-recovery-actions');
  return { original: { directory, plan_path: planPath, capacity_path: capacityPath, hashes }, approved, bindings, evidence, product, purchase, steps, upgrade, claimPath: `${lockPath}.recovery` };
}
function draftEvidence(loaded, path, recovery, now) {
  const canonical = localFile(loaded.target.workspace, path);
  demand(canonical === resolve(loaded.target.workspace, path), 'draft-evidence-symlink');
  const bytes = readFileSync(canonical), document = checked('draftEvidence', parse(bytes));
  fresh(document.captured_at, now);
  demand(document.origin === loaded.binding.origin && document.source_url === `${loaded.binding.origin}/k/admin/app/index` && document.app_id === recovery.purchase.app_id && document.name === recovery.purchase.name && document.space_id === loaded.binding.space_id, 'draft-evidence-binding-mismatch');
  return { path: canonical, sha256: sha(bytes) };
}
function recoveryDocument(loaded, recovery, draft, observations, createdAt) {
  const document = previewDocument(loaded, recovery.approved.space, createdAt, recovery.approved.run_label);
  const { preview_reads, ...estimate } = document.request_estimate;
  return checked('recoveryPreview', { ...document, kind: 'inventory-development-recovery-preview', original: recovery.original,
    draft_evidence: draft, observations_sha256: digest(observations), source_upgrade_sha256: digest(recovery.upgrade),
    reused_apps: [...recovery.bindings.values()].map(({ native, ...binding }) => binding), actions: document.actions.slice(5),
    request_estimate: { ...estimate, execution_minimum: 14 + 19 + 8 + 15 + 18 + 1, execution_maximum: 14 + 19 + 8 + 5 * (limits.poll_count + 2) + 18 + 1, writes: 19, preview_reads: 7 },
    recovery: 'one-use-proven-stopped-prefix' });
}

function continuationSource(loaded, sources, input) {
  const workspace = loaded.target.workspace;
  const directory = outputPath(workspace, input.directory, true), hashes = {};
  function read(path, key) {
    const canonical = localFile(workspace, path);
    demand(canonical === resolve(workspace, path), 'continuation-source-symlink');
    const bytes = readFileSync(canonical); hashes[key] = sha(bytes);
    return parse(bytes);
  }
  const approved = checked('recoveryPreview', read(join(directory, 'preview.json'), 'preview'));
  const planPath = localFile(workspace, input.plan_path), capacityPath = localFile(workspace, input.capacity_path);
  demand(planPath === resolve(workspace, input.plan_path) && capacityPath === resolve(workspace, input.capacity_path), 'continuation-source-symlink');
  read(planPath, 'plan'); read(capacityPath, 'capacity');
  const historicalSources = { ...sources, plan: planPath, capacityEvidence: capacityPath };
  const historical = load(loaded.target, historicalSources, Date.parse(approved.created_at));
  demand(same(historical.hashes, approved.sources) && same(historical.binding, loaded.binding), 'predecessor-source-mismatch');
  const recovery = recoverySource(historical, historicalSources, approved.original);
  const currentRecovery = recoverySource(loaded, sources, approved.original);
  demand(same(recovery.original, approved.original) && same(currentRecovery.original, approved.original), 'predecessor-original-mismatch');
  const draft = draftEvidence(historical, approved.draft_evidence.path, recovery, Date.parse(approved.created_at));
  hashes.draft_evidence = draft.sha256;
  const observations = read(join(directory, 'recovery-observations.json'), 'observations');
  const rendered = recoveryDocument(historical, recovery, draft, observations, approved.created_at);
  rendered.compiler.implementation_sha256 = approved.compiler.implementation_sha256;
  demand(same(rendered, approved), 'predecessor-preview-mismatch');
  const storedBundle = read(join(directory, 'configuration.json'), 'configuration');
  demand(hashes.configuration === approved.configuration_sha256 && same(storedBundle, historical.bundle) && same(storedBundle, loaded.bundle), 'predecessor-configuration-mismatch');
  const upgrade = read(join(directory, 'source-upgrade.json'), 'source_upgrade');
  demand(hashes.source_upgrade === approved.source_upgrade_sha256 && same(upgrade, recovery.upgrade) && hashes.observations === approved.observations_sha256, 'predecessor-artifact-mismatch');
  const { product, purchase, bindings, evidence } = recovery;
  const productMetadata = { appId: product.app_id, name: product.name, spaceId: loaded.binding.space_id, threadId: loaded.binding.thread_id };
  const historicalSpace = spaceProjection({ ...observations.space?.stable, permissions: { createApp: observations.space?.stable?.createApp }, attachedApps: observations.space?.attached }, loaded.binding);
  demand(same(historicalSpace, observations.space) && same(historicalSpace.stable, approved.space)
    && historicalSpace.attached.some((app) => app.appId === product.app_id && app.threadId === loaded.binding.thread_id)
    && !historicalSpace.attached.some((app) => app.appId === purchase.app_id)
    && same(observations.product, { ...evidence.get(`native-${product.app_id}`), metadata: productMetadata })
    && same(observations.purchase, { ...evidence.get(`initial-${purchase.app_id}`), settings: { name: purchase.name, revision: purchase.revision } }), 'predecessor-observation-mismatch');
  const claim = read(recovery.claimPath, 'recovery_claim');
  demand(same(claim, { schema_version: '0.1', original_directory: recovery.original.directory, original_preview_sha256: recovery.original.hashes.preview, directory, preview_sha256: hashes.preview }), 'predecessor-claim-mismatch');
  const journalPath = join(directory, 'journal.jsonl');
  demand(localFile(workspace, journalPath) === journalPath, 'continuation-source-symlink');
  hashes.journal = sha(readFileSync(journalPath));
  const events = readInventoryDeploymentJournal(journalPath);
  demand(events.length === 9, 'unsupported-continuation-prefix');
  let lastTime = Date.parse(approved.created_at), cursor = 0;
  for (const entry of events) {
    const time = Date.parse(entry.timestamp);
    demand(entry.schema_version === '0.2' && same(entry.target, approved.target) && Number.isFinite(time) && time >= lastTime, 'predecessor-event-target-or-time-mismatch');
    lastTime = time;
  }
  function next(kind) { const entry = events[cursor++]; demand(entry?.event === kind, 'unsupported-continuation-prefix'); return entry; }
  const started = next('run-started');
  demand(started.preview_sha256 === hashes.preview && started.configuration_sha256 === historical.config.hash, 'predecessor-start-mismatch');
  const definition = loaded.bundle.apps.find((app) => app.blueprint_app === purchase.blueprint_app);
  demand(same(recovery.steps.slice(0, 3).map((step) => step.action), ['add_fields', 'apply_layout', 'deploy_app']), 'unsupported-continuation-actions');
  let current = purchase;
  for (const step of recovery.steps.slice(0, 3)) {
    demand(bindings.get(step.target.created_by) === current, 'predecessor-step-target-mismatch');
    const request = boundRequest(step, current, definition, purchase.name, loaded.binding), intent = next('write-intent');
    demand(intent.step === step.id && intent.method === endpoints[request.endpoint][0] && intent.endpoint === request.endpoint && intent.request_sha256 === digest(request.body), 'predecessor-intent-mismatch');
    const result = next('write-result'), { native, ...previous } = current;
    const revision = result.binding.revision;
    demand(request.endpoint === 'deploy' ? revision === current.revision : BigInt(revision) > BigInt(current.revision), 'predecessor-revision-mismatch');
    demand(result.step === step.id && same(result.binding, { ...previous, revision, phase: step.action }) && result.response_sha256 === digest(request.endpoint === 'deploy' ? {} : { revision }), 'predecessor-result-mismatch');
    current = { ...result.binding, native };
    bindings.set(step.target.created_by, current);
  }
  const observed = next('read-observed');
  const item = read(join(directory, `native-${current.app_id}.json`), 'purchase_native');
  demand(same(Object.keys(item).sort(), ['app_id', 'fields', 'layout']) && observed.app_id === current.app_id && observed.stage === 'deployed' && observed.evidence_sha256 === hashes.purchase_native && integer(item.fields?.revision) === current.revision, 'predecessor-native-evidence-mismatch');
  verifyNative(item, current, definition);
  function oldComparisonStop(actual, expected) {
    for (const [code, field] of Object.entries(expected)) {
      if (['DATE', 'DATETIME'].includes(field.type) && !Object.hasOwn(field, 'unique') && actual[code].unique === false) return code;
      if (field.type === 'SUBTABLE') { const found = oldComparisonStop(actual[code].fields, field.fields); if (found) return found; }
    }
  }
  const field = oldComparisonStop(item.fields.properties, definition.properties), stopped = next('stopped');
  demand(field && cursor === events.length && stopped.reason === `unclassified-native-field-property:${field}` && stopped.outcome_unknown === false && stopped.http_error === undefined, 'unsupported-continuation-stop');
  const manifest = checked('outcome', read(join(directory, 'manifest.json'), 'manifest'));
  demand(same(manifest, { schema_version: '0.2', kind: 'inventory-deployment-outcome', status: 'stopped', preview_sha256: hashes.preview, target: loaded.binding, apps: [...bindings.values()].map(({ native, ...binding }) => binding), business_execution: 'NOT IMPLEMENTED', outcome_unknown: false, reason: stopped.reason }), 'predecessor-manifest-mismatch');
  evidence.set(`native-${current.app_id}`, item);
  const steps = loaded.plan.steps.slice(8);
  demand(steps.length === 16 && steps.every((step, index) => step.action === ['create_app', 'add_fields', 'apply_layout', 'deploy_app'][index % 4]) && steps.filter((step) => step.action === 'create_app').length === 4, 'unsupported-continuation-actions');
  return { predecessor: { directory, plan_path: planPath, capacity_path: capacityPath, hashes }, approved, bindings, evidence, steps, claimPath: `${recovery.claimPath}.continuation` };
}
function continuationDocument(loaded, source, observations, createdAt) {
  const document = previewDocument(loaded, source.approved.space, createdAt, source.approved.run_label);
  return checked('continuationPreview', { ...document, kind: 'inventory-development-continuation-preview', predecessor: source.predecessor,
    observations_sha256: digest(observations), reused_apps: [...source.bindings.values()].map(({ native, ...binding }) => binding), actions: document.actions.slice(8),
    request_estimate: { execution_minimum: 14 + 16 + 8 + 12 + 18 + 1, execution_maximum: 14 + 16 + 8 + 4 * (limits.poll_count + 2) + 18 + 1, writes: 16, preview_reads: 7 },
    recovery: 'one-use-published-purchase-prefix' });
}

export function readInventoryDeploymentJournal(path) {
  const bytes = readFileSync(path, 'utf8');
  demand(bytes.endsWith('\n'), 'truncated-journal');
  return bytes.slice(0, -1).split('\n').map((line, index) => { const event = checked('event', parse(line)); demand(event.seq === index + 1, 'invalid-journal-sequence'); return event; });
}

export function createInventoryDevelopmentDeployer(dependencies = {}) {
  const clock = dependencies.clock ?? { now: () => performance.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };
  const now = dependencies.now ?? Date.now;
  const fetcher = dependencies.fetch ?? globalThis.fetch;
  const inherited = dependencies.env ?? process.env;
  const fault = dependencies.fault ?? (() => {});
  const timestamp = () => new Date(now()).toISOString();
  const refusal = (error) => ({ kind: 'refused', diagnostics: [error instanceof Refusal ? error.code : 'local-io-failure'], exitCode: error instanceof Refusal ? 1 : 2, ...(error.httpError ? { httpError: error.httpError } : {}) });
  function transport(loaded) {
    demand(inherited.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'tls-verification-required');
    let credentials;
    try { credentials = resolveMcpEnvironment(loaded.config.document.environments, loaded.target.environmentId, inherited); } catch { throw new Refusal('password-injection-unavailable'); }
    demand(credentials.kind === 'ready', 'password-injection-unavailable');
    const authorization = Buffer.from(`${credentials.env.KINTONE_USERNAME}:${credentials.env.KINTONE_PASSWORD}`, 'utf8').toString('base64');
    const queue = createSerialToolQueue({ intervalMs: limits.interval_ms, clock });
    let lastFetchStart = -Infinity;
    return (endpoint, body) => queue(async () => {
      while (clock.now() - lastFetchStart < limits.interval_ms) {
        await clock.sleep(limits.interval_ms - (clock.now() - lastFetchStart));
      }
      const [method, path] = endpoints[endpoint];
      const url = new URL(path, loaded.binding.origin);
      if (method === 'GET') for (const [key, value] of Object.entries(body)) url.searchParams.set(key, value);
      else {
        const config = configuration(loaded.target, true);
        demand(same(config.environment.credentialRef, loaded.binding.credential_ref), 'credential-reference-changed');
        if (endpoint === 'create') fresh(loaded.capacity.captured_at, now());
        fault('after-write-permission-check');
      }
      const abort = new AbortController();
      const timeout = setTimeout(() => abort.abort(), limits.timeout_ms);
      try {
        const options = { method, redirect: 'error', signal: abort.signal, headers: { 'X-Cybozu-Authorization': authorization, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) }, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }) };
        lastFetchStart = clock.now();
        const response = await fetcher(url, options);
        const failed = response.redirected || response.status < 200 || response.status >= 300;
        if (failed) {
          let bytes, bodyStatus = 'parsed';
          try { bytes = await boundedResponseBytes(response); }
          catch (error) { bodyStatus = error instanceof Refusal && error.code === 'response-too-large' ? 'too-large' : 'unavailable'; }
          const httpError = safeHttpError(response.status, bytes, bodyStatus, body, [credentials.env.KINTONE_USERNAME, credentials.env.KINTONE_PASSWORD, authorization]);
          throw new Refusal(response.status === 429 ? 'rate-limited' : `http-request-failed:${response.status}`, httpError);
        }
        return parse(await boundedResponseBytes(response));
      } catch (error) {
        if (error instanceof Refusal) throw error;
        throw new Refusal(abort.signal.aborted ? 'timeout' : 'transport-failed');
      } finally { clearTimeout(timeout); abort.abort(); }
    });
  }
  async function readNative(request, binding, preview = false) {
    const fields = await request(preview ? 'initialFields' : 'fields', { app: binding.app_id, lang: 'default' });
    const layout = await request(preview ? 'initialLayout' : 'layout', { app: binding.app_id });
    return { app_id: binding.app_id, fields: { revision: fields.revision, properties: fields.properties }, layout: { revision: layout.revision, layout: layout.layout } };
  }
  async function metadata(request, loaded, binding) {
    const raw = await request('metadata', { id: binding.app_id });
    demand(raw && integer(raw.appId, true) === binding.app_id && raw.name === binding.name && integer(raw.spaceId, true) === loaded.binding.space_id && integer(raw.threadId, true) === loaded.binding.thread_id, 'app-metadata-mismatch');
    return { appId: binding.app_id, name: raw.name, spaceId: loaded.binding.space_id, threadId: loaded.binding.thread_id };
  }
  async function observeRecovery(request, loaded, recovery) {
    const space = spaceProjection(await request('space', { id: loaded.binding.space_id }), loaded.binding);
    demand(same(space.stable, recovery.approved.space) && space.attached.some((app) => app.appId === recovery.product.app_id && app.threadId === loaded.binding.thread_id) && !space.attached.some((app) => app.appId === recovery.purchase.app_id), 'recovery-space-mismatch');
    const productMetadata = await metadata(request, loaded, recovery.product);
    const product = await readNative(request, recovery.product);
    verifyNative(product, recovery.product, loaded.bundle.apps.find((app) => app.blueprint_app === recovery.product.blueprint_app));
    demand(same(product, recovery.evidence.get(`native-${recovery.product.app_id}`)), 'recovery-product-drift');
    const settings = await request('settings', { app: recovery.purchase.app_id, lang: 'default' });
    demand(settings.name === recovery.purchase.name && integer(settings.revision) === recovery.purchase.revision, 'recovery-draft-settings-drift');
    const purchase = await readNative(request, recovery.purchase, true);
    demand(same(purchase, recovery.evidence.get(`initial-${recovery.purchase.app_id}`)), 'recovery-draft-configuration-drift');
    return { space, product: { ...product, metadata: productMetadata }, purchase: { ...purchase, settings: { name: settings.name, revision: integer(settings.revision) } } };
  }
  async function observeContinuation(request, loaded, source) {
    const space = spaceProjection(await request('space', { id: loaded.binding.space_id }), loaded.binding);
    demand(same(space.stable, source.approved.space) && [...source.bindings.values()].every((binding) => space.attached.some((app) => app.appId === binding.app_id && app.threadId === loaded.binding.thread_id)), 'continuation-space-mismatch');
    const apps = [];
    for (const binding of source.bindings.values()) {
      const meta = await metadata(request, loaded, binding), item = await readNative(request, binding);
      verifyNative(item, binding, loaded.bundle.apps.find((app) => app.blueprint_app === binding.blueprint_app));
      demand(integer(item.fields.revision) === binding.revision && same(item, source.evidence.get(`native-${binding.app_id}`)), 'continuation-published-drift');
      apps.push({ ...item, metadata: meta });
    }
    return { space, apps };
  }
  async function previewContinuation(target, sources, predecessor, outputDirectory) {
    try {
      const loaded = load(target, sources, now());
      const directory = outputPath(loaded.target.workspace, outputDirectory, false);
      demand(!existsSync(directory), 'output-already-exists');
      const source = continuationSource(loaded, sources, predecessor);
      demand(!existsSync(source.claimPath), 'continuation-scope-already-used');
      const observations = await observeContinuation(transport(loaded), loaded, source);
      const document = continuationDocument(loaded, source, observations, timestamp());
      mkdirSync(dirname(directory), { recursive: true }); mkdirSync(directory, { mode: 0o700 }); syncDirectory(dirname(directory));
      durableNew(join(directory, 'preview.json'), json(document));
      durableNew(join(directory, 'configuration.json'), json(loaded.bundle));
      durableNew(join(directory, 'continuation-observations.json'), json(observations));
      return { kind: 'previewed', directory, sha256: digest(document), executionReady: loaded.config.environment.accessMode === 'read-write', requestEstimate: document.request_estimate };
    } catch (error) { return refusal(error); }
  }
  async function previewRecovery(target, sources, original, draftPath, outputDirectory) {
    try {
      const loaded = load(target, sources, now());
      const directory = outputPath(loaded.target.workspace, outputDirectory, false);
      demand(!existsSync(directory), 'output-already-exists');
      const recovery = recoverySource(loaded, sources, original);
      demand(!existsSync(recovery.claimPath), 'recovery-scope-already-used');
      const draft = draftEvidence(loaded, draftPath, recovery, now());
      const observations = await observeRecovery(transport(loaded), loaded, recovery);
      const document = recoveryDocument(loaded, recovery, draft, observations, timestamp());
      mkdirSync(dirname(directory), { recursive: true }); mkdirSync(directory, { mode: 0o700 }); syncDirectory(dirname(directory));
      durableNew(join(directory, 'preview.json'), json(document));
      durableNew(join(directory, 'configuration.json'), json(loaded.bundle));
      durableNew(join(directory, 'recovery-observations.json'), json(observations));
      durableNew(join(directory, 'source-upgrade.json'), json(recovery.upgrade));
      return { kind: 'previewed', directory, sha256: digest(document), executionReady: loaded.config.environment.accessMode === 'read-write', requestEstimate: document.request_estimate };
    } catch (error) { return refusal(error); }
  }
  async function preview(target, sources, outputDirectory) {
    try {
      const loaded = load(target, sources, now());
      const directory = outputPath(loaded.target.workspace, outputDirectory, false);
      demand(!existsSync(directory), 'output-already-exists');
      const request = transport(loaded);
      const space = spaceProjection(await request('space', { id: loaded.binding.space_id }), loaded.binding);
      const document = previewDocument(loaded, space.stable, timestamp(), randomBytes(6).toString('hex'));
      mkdirSync(dirname(directory), { recursive: true }); mkdirSync(directory, { mode: 0o700 }); syncDirectory(dirname(directory));
      durableNew(join(directory, 'preview.json'), json(document));
      durableNew(join(directory, 'configuration.json'), json(loaded.bundle));
      durableNew(join(directory, 'preview-observation.json'), json({ configuration_sha256: loaded.config.hash, access_mode: loaded.config.environment.accessMode, attached_apps: space.attached }));
      return { kind: 'previewed', directory, sha256: digest(document), executionReady: loaded.config.environment.accessMode === 'read-write', requestEstimate: document.request_estimate };
    } catch (error) { return refusal(error); }
  }
  async function executeRun(target, sources, previewDirectory, expectedPreviewSha256, kind = 'new') {
    let directory, loaded, journal, bindings = new Map(), sequence = 0, pending = false;
    let manifest;
    function event(kind, fields, onDurable = () => {}) {
      const value = checked('event', { schema_version: '0.2', seq: sequence + 1, timestamp: timestamp(), target: loaded.binding, event: kind, ...fields });
      fault(`before-${kind}-durability`);
      writeFileSync(journal, `${JSON.stringify(value)}\n`); fsyncSync(journal); sequence++;
      onDurable();
      fault(`after-${kind}-durability`);
    }
    function save(status, reason, unknown = false, httpError) {
      manifest = checked('outcome', { schema_version: '0.2', kind: 'inventory-deployment-outcome', status, preview_sha256: expectedPreviewSha256, target: loaded.binding, apps: [...bindings.values()].map(({ native, ...binding }) => binding), business_execution: 'NOT IMPLEMENTED', outcome_unknown: unknown, reason, ...(httpError ? { http_error: httpError } : {}) });
      fault('before-manifest'); atomic(join(directory, 'manifest.json'), manifest);
    }
    try {
      loaded = load(target, sources, now(), true);
      directory = outputPath(loaded.target.workspace, previewDirectory, true);
      const bytes = readFileSync(join(directory, 'preview.json'));
      const approved = checked({ new: 'preview', recovery: 'recoveryPreview', continuation: 'continuationPreview' }[kind], parse(bytes));
      demand(/^[a-f0-9]{64}$/.test(expectedPreviewSha256) && sha(bytes) === expectedPreviewSha256, 'preview-digest-mismatch');
      fresh(approved.created_at, now());
      function checkInputs() {
        const current = load(target, sources, now(), true);
        if (kind === 'new') {
          demand(same(previewDocument(current, approved.space, approved.created_at, approved.run_label), approved), 'preview-inputs-changed');
          return { kind, steps: current.plan.steps };
        }
        if (kind === 'continuation') {
          const source = continuationSource(current, sources, approved.predecessor);
          const observationBytes = readFileSync(join(directory, 'continuation-observations.json'));
          demand(sha(observationBytes) === approved.observations_sha256 && sha(readFileSync(join(directory, 'configuration.json'))) === approved.configuration_sha256, 'continuation-artifact-digest-mismatch');
          demand(same(continuationDocument(current, source, parse(observationBytes), approved.created_at), approved), 'continuation-preview-inputs-changed');
          return { ...source, kind, observe: observeContinuation, claim: { schema_version: '0.1', predecessor_directory: source.predecessor.directory, predecessor_preview_sha256: source.predecessor.hashes.preview, predecessor_claim_sha256: source.predecessor.hashes.recovery_claim, directory, preview_sha256: expectedPreviewSha256 } };
        }
        const source = recoverySource(current, sources, approved.original);
        const draft = draftEvidence(current, approved.draft_evidence.path, source, now());
        const observationBytes = readFileSync(join(directory, 'recovery-observations.json'));
        demand(sha(observationBytes) === approved.observations_sha256, 'recovery-observation-digest-mismatch');
        const observations = parse(observationBytes);
        demand(same(recoveryDocument(current, source, draft, observations, approved.created_at), approved), 'recovery-preview-inputs-changed');
        demand(sha(readFileSync(join(directory, 'configuration.json'))) === approved.configuration_sha256 && sha(readFileSync(join(directory, 'source-upgrade.json'))) === approved.source_upgrade_sha256, 'recovery-artifact-digest-mismatch');
        return { ...source, kind, observe: observeRecovery, claim: { schema_version: '0.1', original_directory: source.original.directory, original_preview_sha256: source.original.hashes.preview, directory, preview_sha256: expectedPreviewSha256 } };
      }
      let scope = checkInputs();
      demand(!existsSync(join(directory, 'journal.jsonl')), 'run-already-started');
      const request = transport(loaded);
      const lockDirectory = join(loaded.target.workspace, '.kintone-env-steward', 'inventory-deployments');
      mkdirSync(lockDirectory, { recursive: true, mode: 0o700 });
      syncDirectory(dirname(lockDirectory));
      demand(realpathSync(lockDirectory) === lockDirectory, 'state-symlink');
      const lockPath = scopeLockPath(loaded);
      if (scope.kind !== 'new') {
        demand(!existsSync(scope.claimPath), `${scope.kind}-scope-already-used`);
        await scope.observe(request, loaded, scope);
        fresh(approved.created_at, now());
        scope = checkInputs();
        fault(`before-${scope.kind}-claim-durability`);
        durableNew(scope.claimPath, json(scope.claim));
        fault(`after-${scope.kind}-claim-durability`);
        scope = checkInputs();
        bindings = scope.bindings;
      } else {
        demand(!existsSync(lockPath), 'deployment-scope-already-used');
        durableNew(lockPath, json({ schema_version: '0.1', directory, preview_sha256: expectedPreviewSha256 }));
      }
      journal = openSync(join(directory, 'journal.jsonl'), 'wx', 0o600); fsyncSync(journal); syncDirectory(directory);
      event('run-started', { preview_sha256: expectedPreviewSha256, configuration_sha256: loaded.config.hash });
      save('started', 'deployment-started');
      const initialSpace = scope.kind !== 'new' ? (await scope.observe(request, loaded, scope)).space : spaceProjection(await request('space', { id: loaded.binding.space_id }), loaded.binding);
      demand(same(initialSpace.stable, approved.space), 'space-changed');
      if (scope.kind !== 'new') { fresh(approved.created_at, now()); fresh(loaded.capacity.captured_at, now()); }
      if (scope.kind === 'recovery') demand(same(draftEvidence(loaded, approved.draft_evidence.path, scope, now()), approved.draft_evidence), 'draft-evidence-changed');
      if (scope.kind === 'continuation') for (const binding of bindings.values()) binding.phase = 'verified';
      const seenIds = new Set([...loaded.knownExistingIds, ...initialSpace.attached.map((app) => app.appId), ...[...bindings.values()].map((app) => app.app_id)]);
      const appDefinitions = new Map(loaded.bundle.apps.map((app) => [app.blueprint_app, app]));
      const names = new Map(approved.apps.map((app) => [app.blueprint_app, app.name]));
      const evidence = [];
      for (const step of scope.steps) {
        const creation = step.action === 'create_app';
        const binding = creation ? undefined : bindings.get(step.target.created_by);
        demand(creation || binding, 'missing-durable-app-binding');
        const definition = appDefinitions.get(creation ? step.blueprint_app : binding.blueprint_app);
        if (creation) fresh(loaded.capacity.captured_at, now());
        const { endpoint, body } = boundRequest(step, binding, definition, names.get(definition.blueprint_app), loaded.binding);
        const config = configuration(loaded.target, true);
        demand(same(config.environment.credentialRef, loaded.binding.credential_ref), 'credential-reference-changed');
        const [method] = endpoints[endpoint];
        event('write-intent', { step: step.id, method, endpoint, request_sha256: digest(body) });
        pending = true;
        const result = await request(endpoint, body);
        fault('after-write-response');
        let current;
        if (creation) {
          const app_id = integer(result.app, true), revision = integer(result.revision);
          demand(!seenIds.has(app_id), 'duplicate-or-existing-app-id');
          seenIds.add(app_id);
          current = { role: definition.role, blueprint_app: definition.blueprint_app, app_id, revision, name: names.get(definition.blueprint_app), phase: step.action };
        } else {
          const revision = endpoint === 'deploy' ? binding.revision : integer(result.revision);
          demand(endpoint === 'deploy' ? same(result, {}) : BigInt(revision) > BigInt(binding.revision), 'unexpected-mutation-revision');
          current = { ...binding, revision, phase: step.action };
        }
        const { native, ...durableBinding } = current;
        event('write-result', { step: step.id, binding: durableBinding, response_sha256: digest(result) }, () => {
          pending = false;
          bindings.set(creation ? step.id : step.target.created_by, current);
        });
        save('started', 'deployment-in-progress');
        if (creation) {
          const fields = await request('initialFields', { app: current.app_id, lang: 'default' });
          const layout = await request('initialLayout', { app: current.app_id });
          const initialEvidence = { app_id: current.app_id, fields: { revision: fields.revision, properties: fields.properties }, layout: { revision: layout.revision, layout: layout.layout } };
          durableNew(join(directory, `initial-${current.app_id}.json`), json(initialEvidence));
          event('read-observed', { app_id: current.app_id, stage: 'initial', evidence_sha256: digest(initialEvidence) });
          current.native = initialNative(fields, layout, current, definition.properties);
        }
        if (endpoint === 'deploy') {
          let success = false;
          for (let poll = 0; poll < limits.poll_count; poll++) {
            if (poll > 0) await clock.sleep(limits.poll_interval_ms);
            const status = await request('poll', { 'apps[0]': current.app_id });
            demand(Array.isArray(status.apps) && status.apps.length === 1 && integer(status.apps[0].app, true) === current.app_id, 'invalid-deploy-status');
            if (status.apps[0].status === 'SUCCESS') { success = true; break; }
            demand(status.apps[0].status === 'PROCESSING', 'deployment-failed');
          }
          demand(success, 'deployment-poll-exhausted');
          const fields = await request('fields', { app: current.app_id, lang: 'default' });
          const layout = await request('layout', { app: current.app_id });
          const item = { app_id: current.app_id, fields: { revision: fields.revision, properties: fields.properties }, layout: { revision: layout.revision, layout: layout.layout } };
          durableNew(join(directory, `native-${current.app_id}.json`), json(item));
          event('read-observed', { app_id: current.app_id, stage: 'deployed', evidence_sha256: digest(item) });
          verifyNative(item, current, definition);
          evidence.push(item);
          current.phase = 'verified';
          const { native: captured, ...verified } = current;
          event('read-verified', { binding: verified, evidence_sha256: digest(item) });
          save('started', 'app-configuration-verified');
        }
      }
      if (scope.kind !== 'new') {
        evidence.length = 0;
        for (const binding of bindings.values()) {
          const item = await readNative(request, binding);
          verifyNative(item, binding, appDefinitions.get(binding.blueprint_app));
          item.metadata = await metadata(request, loaded, binding);
          durableNew(join(directory, `final-${binding.app_id}.json`), json(item));
          event('read-observed', { app_id: binding.app_id, stage: 'deployed', evidence_sha256: digest(item) });
          evidence.push(item);
        }
        demand(evidence.length === 6, 'recovery-incomplete');
      }
      const finalSpace = spaceProjection(await request('space', { id: loaded.binding.space_id }), loaded.binding);
      demand(same(finalSpace.stable, approved.space) && [...bindings.values()].every((app) => finalSpace.attached.some((member) => member.appId === app.app_id && member.threadId === loaded.binding.thread_id)), 'final-space-membership-mismatch');
      durableNew(join(directory, 'verification.json'), json({ schema_version: '0.1', status: 'configuration-verified', apps: evidence.map((item) => ({ app_id: item.app_id, sha256: digest(item) })), space: finalSpace, constraints: loaded.bundle.constraints, business_execution: 'NOT IMPLEMENTED' }));
      save('configuration-verified', 'configuration-verified');
      event('configuration-verified', { manifest_sha256: digest(manifest) });
      return { kind: 'configuration-verified', manifestPath: join(directory, 'manifest.json'), evidencePath: join(directory, 'verification.json'), businessExecution: 'NOT IMPLEMENTED' };
    } catch (error) {
      if (journal === undefined) return refusal(error);
      const reason = error instanceof Refusal ? error.code : 'local-io-failure';
      try { event('stopped', { reason, outcome_unknown: pending, ...(error.httpError ? { http_error: error.httpError } : {}) }); } catch {}
      try { save('stopped', reason, pending, error.httpError); } catch {}
      return { kind: 'stopped', journalPath: join(directory, 'journal.jsonl'), reason, outcomeUnknown: pending, ...(error.httpError ? { httpError: error.httpError } : {}) };
    } finally { if (journal !== undefined) closeSync(journal); }
  }
  return { preview, previewRecovery, previewContinuation, execute: (target, sources, directory, hash) => executeRun(target, sources, directory, hash), executeRecovery: (target, sources, directory, hash) => executeRun(target, sources, directory, hash, 'recovery'), executeContinuation: (target, sources, directory, hash) => executeRun(target, sources, directory, hash, 'continuation') };
}
export async function previewInventoryDevelopment(target, sources, outputDirectory) { return createInventoryDevelopmentDeployer().preview(target, sources, outputDirectory); }
export async function executeInventoryDevelopment(target, sources, previewDirectory, expectedPreviewSha256) { return createInventoryDevelopmentDeployer().execute(target, sources, previewDirectory, expectedPreviewSha256); }

export async function previewInventoryDevelopmentRecovery(target, sources, original, draftPath, outputDirectory) { return createInventoryDevelopmentDeployer().previewRecovery(target, sources, original, draftPath, outputDirectory); }
export async function executeInventoryDevelopmentRecovery(target, sources, previewDirectory, expectedPreviewSha256) { return createInventoryDevelopmentDeployer().executeRecovery(target, sources, previewDirectory, expectedPreviewSha256); }
export async function previewInventoryDevelopmentContinuation(target, sources, predecessor, outputDirectory) { return createInventoryDevelopmentDeployer().previewContinuation(target, sources, predecessor, outputDirectory); }
export async function executeInventoryDevelopmentContinuation(target, sources, previewDirectory, expectedPreviewSha256) { return createInventoryDevelopmentDeployer().executeContinuation(target, sources, previewDirectory, expectedPreviewSha256); }
