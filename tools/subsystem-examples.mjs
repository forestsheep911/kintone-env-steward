import { readFileSync, writeFileSync, openSync, closeSync, fsyncSync, mkdirSync, renameSync, realpathSync, existsSync } from 'node:fs';
import { resolve, join, dirname, relative, isAbsolute } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import Ajv2020 from 'ajv/dist/2020.js';
import { createSubsystemDeployer } from './subsystem-deployment.mjs';
import { compileSubsystemCatalog, demand, same } from './subsystem-configuration.mjs';
import { parseStrictJson } from './strict-json.mjs';
import { parseYaml } from '../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/yaml-lite.mjs';
import { resolveMcpEnvironment, createSerialToolQueue } from '../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/readonly-runtime.mjs';
const schema = JSON.parse(readFileSync(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/subsystem-examples.schema.json', import.meta.url)));
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
const json = (v) => `${JSON.stringify(v, null, 2)}\n`;
const hash = (v) => createHash('sha256').update(typeof v === 'string' || Buffer.isBuffer(v) ? v : json(v)).digest('hex');
export const approvedExampleFixture = { catalog: 'c2e038b33b4917d07eaa3a4cbc3fbc028da9806f34c3c03eea0e0c54c55a1599', examples: '4214ddcafa911f3593659622d33bcc34a3008a63adbd81f87bef90f5e6397a87' };
const parse = (bytes) => { const v = parseStrictJson(bytes); demand(!v.errors.length, 'invalid-json'); return v.value; };
const id = (v) => { demand((typeof v === 'string' && /^[1-9]\d*$/.test(v)) || (typeof v === 'number' && Number.isSafeInteger(v) && v > 0), 'invalid-record-or-app-id'); demand(Number.isSafeInteger(Number(v)), 'invalid-record-or-app-id'); return String(v); };
const revision = (v) => { demand((typeof v === 'string' && /^(0|[1-9]\d*)$/.test(v)) || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0), 'invalid-record-revision'); demand(Number.isSafeInteger(Number(v)), 'invalid-record-revision'); return String(v); };
function within(workspace, path) { const value = resolve(workspace, path), rel = relative(workspace, value); demand(rel && !rel.startsWith('..') && !isAbsolute(rel) && realpathSync(value) === value, 'source-outside-workspace-or-symlink'); return value; }
function output(workspace, path, existing = false) { const full = resolve(workspace, path), rel = relative(join(workspace, 'outputs/kintone-env-steward'), full); demand(rel && !rel.startsWith('..') && !isAbsolute(rel), 'output-outside-run-root'); let ancestor = existing ? full : dirname(full); while (!existsSync(ancestor)) ancestor = dirname(ancestor); demand(realpathSync(ancestor) === ancestor, 'output-symlink'); return full; }
function syncDir(path) { const fd = openSync(path, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } }
function durable(path, value) { const fd = openSync(path, 'wx', 0o600); try { writeFileSync(fd, json(value)); fsyncSync(fd); } finally { closeSync(fd); } syncDir(dirname(path)); }
function atomic(path, value) { const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`; durable(temp, value); renameSync(temp, path); syncDir(dirname(path)); }
function impl() { return hash(['subsystem-examples.mjs', 'deploy-subsystem-examples.mjs', 'subsystem-deployment.mjs', 'subsystem-configuration.mjs', 'strict-json.mjs', '../package-lock.json', ...['subsystem-examples', 'subsystem-catalog'].map((n) => `../plugins/kintone-env-steward/skills/kintone-env-steward/references/${n}.schema.json`), ...['readonly-runtime', 'yaml-lite', 'validate-environments'].map((n) => `../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/${n}.mjs`)].map((name) => ({ name, sha256: hash(readFileSync(new URL(name, import.meta.url))) }))); }
function decimal(v) { demand(typeof v === 'string' && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(v), 'invalid-example-number'); const negative = v.startsWith('-'), [whole, fraction = ''] = (negative ? v.slice(1) : v).split('.'); const f = fraction.replace(/0+$/, ''); const result = whole + (f ? `.${f}` : ''); return negative && result !== '0' ? `-${result}` : result; }
export function validateSubsystemExamples(catalogBytes, exampleBytes) {
  demand(hash(catalogBytes) === approvedExampleFixture.catalog && hash(exampleBytes) === approvedExampleFixture.examples, 'unapproved-synthetic-fixture');
  const catalog = parse(catalogBytes), examples = parse(exampleBytes); compileSubsystemCatalog(catalog);
  demand(validate(examples) && examples.catalog_id === catalog.catalog_id && same(examples.systems.map((s) => s.id), catalog.systems.map((s) => s.id)), 'invalid-synthetic-examples');
  for (const system of catalog.systems) {
    const sample = examples.systems.find((s) => s.id === system.id), keys = new Set();
    for (const entry of sample.records) {
      const app = system.apps.find((a) => a.id === entry.app_id); demand(app && !keys.has(entry.example_id), 'invalid-example-app-or-id'); keys.add(entry.example_id);
      demand(same(Object.keys(entry.values).sort(), app.fields.map((f) => f.code).sort()), 'example-field-membership-mismatch');
      for (const field of app.fields) {
        const value = entry.values[field.code];
        demand(field.type !== 'SUBTABLE' && field.type !== 'DATETIME', 'unsupported-example-type');
        if (field.type === 'USER_SELECT') { demand(Array.isArray(value) && value.length === 0 && !field.required, 'real-user-example-forbidden'); continue; }
        demand(typeof value === 'string' && (!field.required || value.trim().length > 0), 'invalid-example-value');
        if (field.type === 'SINGLE_LINE_TEXT') demand([...value].length <= (field.maxLength ?? 255), 'example-text-too-long');
        if (field.type === 'NUMBER') {
          decimal(value); const scale = field.displayScale ?? 0, fraction = value.split('.')[1] ?? ''; demand(fraction.length <= scale, 'example-number-scale');
          const factor = 10n ** BigInt(scale), units = BigInt(value.replace('.', '') + '0'.repeat(scale - fraction.length));
          demand((field.minValue === undefined || units >= BigInt(field.minValue) * factor) && (field.maxValue === undefined || units <= BigInt(field.maxValue) * factor), 'example-number-out-of-bounds');
        }
        if (field.type === 'DROP_DOWN') demand(field.options.includes(value) || (value === '' && !field.required), 'invalid-example-option');
        if (field.type === 'DATE') demand(/^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value, 'invalid-example-date');
      }
    }
    for (const app of system.apps) { const records = sample.records.filter((e) => e.app_id === app.id); demand(records.length > 0, 'missing-app-example'); for (const f of app.fields.filter((field) => field.unique)) demand(new Set(records.map((e) => e.values[f.code])).size === records.length, 'duplicate-example-unique-value'); }
    for (const relation of system.relations ?? []) {
      const targets = new Set(sample.records.filter((e) => e.app_id === relation.to_app).map((e) => e.values[relation.target_field]));
      for (const source of sample.records.filter((e) => e.app_id === relation.from_app)) demand(source.values[relation.field] === '' || targets.has(source.values[relation.field]), 'unresolved-example-relation');
    }
  }
  return examples;
}
function environment(target, write = false) {
  const path = within(target.workspace, '.kintone-env-steward/environments.yaml'), bytes = readFileSync(path);
  const checked = spawnSync(process.execPath, [fileURLToPath(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/validate-environments.mjs', import.meta.url)), path], { encoding: 'utf8', maxBuffer: 1048576, timeout: 10000, env: { PATH: process.env.PATH } }); demand(checked.status === 0 && bytes.equals(readFileSync(path)), 'invalid-or-changing-environment');
  const doc = parseYaml(bytes.toString()), candidates = doc.environments.filter((e) => e.id === target.environmentId); demand(doc.activeEnvironmentId === target.environmentId && candidates.length === 1, 'environment-selection-mismatch'); const selected = candidates[0]; demand(selected.baseUrl === target.expectedOrigin && selected.credentialRef.method === 'password', 'seed-target-mismatch'); if (write) demand(selected.accessMode === 'read-write', 'read-write-required'); return { doc, selected };
}
function load(target, sources, systemId, configurationRun, examplesPath, write = false) {
  target = { ...target, workspace: realpathSync(target.workspace) }; const catalogPath = within(target.workspace, sources.catalog), examplePath = within(target.workspace, examplesPath), catalogBytes = readFileSync(catalogPath), exampleBytes = readFileSync(examplePath);
  const examples = validateSubsystemExamples(catalogBytes, exampleBytes), system = parse(catalogBytes).systems.find((s) => s.id === systemId), sample = examples.systems.find((s) => s.id === systemId); demand(system && sample, 'unknown-system');
  const configRun = output(target.workspace, configurationRun, true), manifestPath = within(target.workspace, join(configRun, 'manifest.json')), previewPath = within(target.workspace, join(configRun, 'preview.json')), verificationPath = within(target.workspace, join(configRun, 'verification.json'));
  const manifestBytes = readFileSync(manifestPath), previewBytes = readFileSync(previewPath), verificationBytes = readFileSync(verificationPath), manifest = parse(manifestBytes), preview = parse(previewBytes), verification = parse(verificationBytes);
  demand(manifest.kind === 'configuration-verified' && verification.status === 'configuration-verified' && same(manifest.target, preview.target) && same(verification.target, preview.target) && preview.target.origin === target.expectedOrigin && preview.target.environment_id === target.environmentId && preview.target.system_id === systemId, 'unverified-configuration-target');
  demand(manifest.preview_sha256 === hash(previewBytes) && preview.sources.catalog === hash(catalogBytes) && manifest.apps.length === system.apps.length && same(manifest.apps.map((a) => a.id), system.apps.map((a) => a.id)) && new Set(manifest.apps.map((a) => id(a.app_id))).size === manifest.apps.length, 'configuration-manifest-mismatch');
  demand(Array.isArray(verification.apps) && same(verification.apps.map((a) => ({ id: a.id, app_id: id(a.app_id) })), manifest.apps.map((a) => ({ id: a.id, app_id: id(a.app_id) }))), 'configuration-verification-app-mismatch');
  for (const app of verification.apps) {
    demand(typeof app.evidence_sha256 === 'string' && /^[a-f0-9]{64}$/.test(app.evidence_sha256), 'invalid-configuration-evidence-digest');
    const finalBytes = readFileSync(within(target.workspace, join(configRun, `final-${id(app.app_id)}.json`)));
    demand(hash(finalBytes) === app.evidence_sha256, 'configuration-final-evidence-mismatch');
    const final = parse(finalBytes);
    demand(final.app_id === id(app.app_id) && final.metadata?.appId === id(app.app_id) && final.metadata.spaceId === preview.target.space_id && final.metadata.threadId === preview.target.thread_id && final.metadata.name === system.apps.find((a) => a.id === app.id)?.name, 'configuration-final-binding-mismatch');
  }
  const current = environment(target, write); demand(same(current.selected.credentialRef, preview.target.credential_ref), 'credential-reference-changed');
  const records = sample.records.map((entry) => ({ ...entry, actual_app_id: id(manifest.apps.find((a) => a.id === entry.app_id).app_id) }));
  return { target, sources, systemId, configRun, examplesPath: examplePath, current, system, sample, records, binding: preview.target, hashes: { catalog: hash(catalogBytes), examples: hash(exampleBytes), configuration_manifest: hash(manifestBytes), configuration_preview: hash(previewBytes), configuration_verification: hash(verificationBytes) } };
}
export function createSubsystemSeeder(dependencies = {}) {
  const now = dependencies.now ?? Date.now, clock = dependencies.clock ?? { now: () => performance.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }, env = dependencies.env ?? process.env, fetcher = dependencies.fetch ?? globalThis.fetch;
  const queue = createSerialToolQueue({ intervalMs: 1000, clock }), limitedFetch = (url, options) => queue(() => fetcher(url, options));
  const verifier = dependencies.verifyConfiguration ?? createSubsystemDeployer({ ...dependencies, fetch: limitedFetch }).verify;
  const stamp = () => new Date(now()).toISOString(), refused = (e) => ({ kind: 'refused', reason: e.code ?? 'local-io-failure' });
  function doc(loaded, at) { return { schema_version: '0.1', kind: 'subsystem-synthetic-preview', created_at: at, target: loaded.binding, sources: loaded.hashes, configuration_run: loaded.configRun, examples_path: loaded.examplesPath, implementation_sha256: impl(), records: loaded.records, writes: loaded.records.length, assertions: loaded.sample.assertions, automatic_business_execution: 'NOT_IMPLEMENTED', business_execution: 'MANUAL_RECORD_KEEPING_ONLY', recovery: 'stop-and-preserve-no-resume' }; }
  async function verifyConfiguration(loaded) { const result = await verifier(loaded.target, loaded.sources, loaded.systemId, loaded.configRun); demand(result.kind === 'configuration-verified', 'live-configuration-verification-failed'); }
  function client(loaded) {
    demand(env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'tls-verification-required'); let resolved; try { resolved = resolveMcpEnvironment(loaded.current.doc.environments, loaded.target.environmentId, env); } catch { demand(false, 'credential-injection-unavailable'); } demand(resolved.kind === 'ready', 'credential-injection-unavailable');
    const authorization = Buffer.from(`${resolved.env.KINTONE_USERNAME}:${resolved.env.KINTONE_PASSWORD}`).toString('base64');
    return (method, body) => queue(async () => {
      if (method === 'POST') { const current = environment(loaded.target, true); demand(same(current.selected.credentialRef, loaded.binding.credential_ref), 'credential-reference-changed'); const currentLoad = load(loaded.target, loaded.sources, loaded.systemId, loaded.configRun, loaded.examplesPath, true); demand(same(currentLoad.hashes, loaded.hashes), 'seed-source-drift'); }
      const url = new URL('/k/v1/record.json', loaded.binding.origin); if (method === 'GET') for (const [key, value] of Object.entries(body)) url.searchParams.set(key, value);
      const abort = new AbortController(), timeout = setTimeout(() => abort.abort(), 30000);
      try {
        const response = await fetcher(url, { method, signal: abort.signal, redirect: 'error', headers: { 'X-Cybozu-Authorization': authorization, ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) }, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) }); demand(response.ok && !response.redirected, response.status === 429 ? 'rate-limited' : `http-failed-${response.status}`);
        demand(!response.headers.get('content-length') || Number(response.headers.get('content-length')) <= 2097152, 'response-too-large'); const reader = response.body?.getReader(); demand(reader, 'missing-response-body'); let length = 0; const chunks = [];
        while (true) { const next = await reader.read(); if (next.done) break; length += next.value.length; if (length > 2097152) { await reader.cancel(); demand(false, 'response-too-large'); } chunks.push(next.value); } return parse(Buffer.concat(chunks));
      } catch (error) { if (error.code) throw error; throw Object.assign(new Error('record-request-failed'), { code: abort.signal.aborted ? 'timeout' : 'transport-failed' }); } finally { clearTimeout(timeout); abort.abort(); }
    });
  }
  async function readback(request, loaded, entry) {
    const actual = await request('GET', { app: entry.actual_app_id, id: entry.record_id }), app = loaded.system.apps.find((a) => a.id === entry.app_id); demand(actual && actual.record && id(actual.record.$id?.value) === entry.record_id && revision(actual.record.$revision?.value) === entry.revision, 'record-identity-or-revision-mismatch');
    const declared = app.fields.map((f) => f.code); demand(declared.every((code) => Object.hasOwn(actual.record, code)), 'record-field-missing');
    for (const [code, field] of Object.entries(actual.record)) if (!declared.includes(code)) demand(['__ID__', '__REVISION__', 'RECORD_NUMBER', 'CREATOR', 'CREATED_TIME', 'MODIFIER', 'UPDATED_TIME', 'STATUS', 'STATUS_ASSIGNEE', 'CATEGORY'].includes(field.type), 'unexpected-record-field');
    const result = {};
    for (const field of app.fields) { const observed = actual.record[field.code]; demand(observed.type === field.type, 'record-field-type-mismatch'); const expected = entry.values[field.code]; demand(field.type === 'NUMBER' ? decimal(observed.value) === decimal(expected) : same(observed.value, expected), 'record-value-mismatch'); result[field.code] = { type: observed.type, value: observed.value }; }
    return { example_id: entry.example_id, app_id: entry.actual_app_id, record_id: entry.record_id, revision: entry.revision, record: result };
  }
  async function preview(target, sources, systemId, configurationRun, examplesPath, outputPath) {
    try { const loaded = load(target, sources, systemId, configurationRun, examplesPath); await verifyConfiguration(loaded); const refreshed = load(target, sources, systemId, configurationRun, examplesPath); demand(same(loaded.hashes, refreshed.hashes), 'seed-source-drift'); const preview = doc(loaded, stamp()), run = output(loaded.target.workspace, outputPath); demand(!existsSync(run), 'run-exists'); mkdirSync(run, { recursive: true, mode: 0o700 }); durable(join(run, 'preview.json'), preview); return { kind: 'previewed', run, previewSha256: hash(preview), records: loaded.records.length, executionReady: loaded.current.selected.accessMode === 'read-write' }; } catch (e) { return refused(e); }
  }
  async function execute(target, sources, systemId, configurationRun, examplesPath, inputRun, expectedHash) {
    let journal, loaded, run, pending = false, manifest;
    const event = (kind, detail = {}) => { writeFileSync(journal, `${JSON.stringify({ schema_version: '0.1', timestamp: stamp(), event: kind, target: loaded.binding, ...detail })}\n`); fsyncSync(journal); };
    const save = () => atomic(join(run, 'manifest.json'), manifest);
    try {
      loaded = load(target, sources, systemId, configurationRun, examplesPath, true); run = output(loaded.target.workspace, inputRun, true); const approved = parse(readFileSync(within(loaded.target.workspace, join(run, 'preview.json')))); const age = now() - Date.parse(approved.created_at); demand(/^[a-f0-9]{64}$/.test(expectedHash) && hash(approved) === expectedHash && age >= 0 && age <= 900000 && same(doc(loaded, approved.created_at), approved), 'seed-preview-mismatch-or-expired');
      const state = join(loaded.target.workspace, '.kintone-env-steward/subsystem-seeds'); mkdirSync(state, { recursive: true, mode: 0o700 }); demand(realpathSync(state) === state, 'seed-state-symlink'); const claim = join(state, `${hash({ origin: loaded.binding.origin, system_id: systemId })}.json`); demand(!existsSync(claim), 'system-seed-already-claimed');
      await verifyConfiguration(loaded); const refreshed = load(target, sources, systemId, configurationRun, examplesPath, true); demand(same(loaded.hashes, refreshed.hashes), 'seed-source-drift'); durable(claim, { run, target: loaded.binding, preview_sha256: expectedHash });
      journal = openSync(join(run, 'journal.jsonl'), 'wx', 0o600); syncDir(run); manifest = { schema_version: '0.1', kind: 'started', target: loaded.binding, preview_sha256: expectedHash, records: [], automatic_business_execution: 'NOT_IMPLEMENTED', business_execution: 'MANUAL_RECORD_KEEPING_ONLY' }; event('seed-started', { preview_sha256: expectedHash }); save(); const request = client(loaded), seen = new Set();
      for (const example of loaded.records) {
        const record = Object.fromEntries(Object.entries(example.values).map(([code, value]) => [code, { value }])), body = { app: example.actual_app_id, record };
        event('write-intent', { app_id: example.actual_app_id, example_id: example.example_id, request_sha256: hash(body) }); pending = true; const result = await request('POST', body); demand(result && same(Object.keys(result).sort(), ['id', 'revision']), 'invalid-add-record-response'); const recordId = id(result.id), rev = revision(result.revision); demand(!seen.has(`${example.actual_app_id}/${recordId}`), 'duplicate-returned-record'); event('write-result', { app_id: example.actual_app_id, example_id: example.example_id, record_id: recordId, revision: rev }); pending = false; seen.add(`${example.actual_app_id}/${recordId}`);
        const entry = { ...example, record_id: recordId, revision: rev, phase: 'created' }; manifest.records.push(entry); save(); const observed = await readback(request, loaded, entry); durable(join(run, `record-${example.actual_app_id}-${recordId}.json`), observed); event('record-verified', { app_id: example.actual_app_id, record_id: recordId, evidence_sha256: hash(observed) }); entry.phase = 'verified'; save();
      }
      const observations = []; for (const entry of manifest.records) observations.push(await readback(request, loaded, entry)); durable(join(run, 'verification.json'), { schema_version: '0.1', status: 'synthetic-records-verified', target: loaded.binding, records: observations, relations: 'all documented synthetic business keys resolve in approved fixture', assertions: loaded.sample.assertions, automatic_business_execution: 'NOT_IMPLEMENTED', business_execution: 'MANUAL_RECORD_KEEPING_ONLY' }); manifest.kind = 'synthetic-records-verified'; save(); event('synthetic-records-verified'); return { kind: 'synthetic-records-verified', run, records: manifest.records.map(({ actual_app_id, record_id, example_id }) => ({ app_id: actual_app_id, record_id, example_id })), automaticBusinessExecution: 'NOT_IMPLEMENTED' };
    } catch (e) { if (journal === undefined) return refused(e); const reason = e.code ?? 'local-io-failure'; try { event('stopped', { reason, outcome_unknown: pending }); manifest.kind = 'stopped'; manifest.reason = reason; manifest.outcome_unknown = pending; save(); } catch {} return { kind: 'stopped', run, reason, outcomeUnknown: pending }; }
    finally { if (journal !== undefined) closeSync(journal); }
  }
  async function verify(target, sources, systemId, configurationRun, examplesPath, inputRun) {
    try {
      const loaded = load(target, sources, systemId, configurationRun, examplesPath), run = output(loaded.target.workspace, inputRun, true);
      const previewBytes = readFileSync(within(loaded.target.workspace, join(run, 'preview.json'))), approved = parse(previewBytes);
      demand(same(doc(loaded, approved.created_at), approved), 'seed-verification-source-mismatch');
      const claimPath = within(loaded.target.workspace, join(loaded.target.workspace, '.kintone-env-steward/subsystem-seeds', `${hash({ origin: loaded.binding.origin, system_id: systemId })}.json`));
      demand(same(parse(readFileSync(claimPath)), { run, target: loaded.binding, preview_sha256: hash(previewBytes) }), 'seed-verification-claim-mismatch');
      const manifestBytes = readFileSync(within(loaded.target.workspace, join(run, 'manifest.json'))), manifest = parse(manifestBytes);
      demand(manifest.kind === 'synthetic-records-verified' && manifest.preview_sha256 === hash(previewBytes) && same(manifest.target, loaded.binding) && Array.isArray(manifest.records) && manifest.records.length === approved.records.length, 'unverified-seed-manifest');
      const seen = new Set();
      for (const [index, record] of manifest.records.entries()) {
        demand(record.phase === 'verified' && same(record, { ...approved.records[index], record_id: id(record.record_id), revision: revision(record.revision), phase: 'verified' }), 'seed-manifest-record-mismatch');
        const key = `${record.actual_app_id}/${record.record_id}`; demand(!seen.has(key), 'duplicate-seed-record'); seen.add(key);
      }
      const originalBytes = readFileSync(within(loaded.target.workspace, join(run, 'verification.json'))), original = parse(originalBytes);
      demand(original.status === 'synthetic-records-verified' && same(original.target, loaded.binding) && Array.isArray(original.records) && same(original.records.map((r) => ({ app_id: r.app_id, record_id: r.record_id, example_id: r.example_id, revision: r.revision })), manifest.records.map((r) => ({ app_id: r.actual_app_id, record_id: r.record_id, example_id: r.example_id, revision: r.revision }))), 'seed-verification-record-mismatch');
      const journalBytes = readFileSync(within(loaded.target.workspace, join(run, 'journal.jsonl'))), events = journalBytes.toString().trim().split('\n').map((line) => parse(line));
      demand(events[0]?.event === 'seed-started' && events[0].preview_sha256 === hash(previewBytes) && events.at(-1)?.event === 'synthetic-records-verified' && events.every((e) => same(e.target, loaded.binding)), 'seed-journal-mismatch');
      demand(same(events.filter((e) => e.event === 'write-result').map((e) => ({ app_id: e.app_id, example_id: e.example_id, record_id: e.record_id, revision: e.revision })), manifest.records.map((r) => ({ app_id: r.actual_app_id, example_id: r.example_id, record_id: r.record_id, revision: r.revision }))), 'seed-journal-record-mismatch');
      await verifyConfiguration(loaded);
      const unchanged = load(target, sources, systemId, configurationRun, examplesPath); demand(same(loaded.hashes, unchanged.hashes) && readFileSync(join(run, 'manifest.json')).equals(manifestBytes) && readFileSync(join(run, 'preview.json')).equals(previewBytes), 'seed-source-drift');
      const request = client(loaded), observations = [];
      for (const entry of manifest.records) observations.push(await readback(request, loaded, entry));
      const evidencePath = join(run, `reverification-${randomBytes(6).toString('hex')}.json`);
      durable(evidencePath, { schema_version: '0.1', timestamp: stamp(), status: 'synthetic-records-verified', target: loaded.binding, sources: loaded.hashes, historical: { preview_sha256: hash(previewBytes), manifest_sha256: hash(manifestBytes), verification_sha256: hash(originalBytes), journal_sha256: hash(journalBytes) }, records: observations, automatic_business_execution: 'NOT_IMPLEMENTED', business_execution: 'MANUAL_RECORD_KEEPING_ONLY' });
      return { kind: 'synthetic-records-verified', evidencePath, records: observations.length, automaticBusinessExecution: 'NOT_IMPLEMENTED' };
    } catch (e) { return refused(e); }
  }
  return { preview, execute, verify };
}
