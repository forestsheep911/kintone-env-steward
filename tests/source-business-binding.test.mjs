import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { loadBinding, verifyBinding } from '../tools/source-business/binding.mjs';
import { definition } from '../tools/source-business/domains/formula-balance.mjs';
import { catalogFor } from '../tools/source-business/model.mjs';
import { compileSubsystemCatalog } from '../tools/subsystem-configuration.mjs';
import { subsystemDigest } from '../tools/subsystem-deployment.mjs';
import { digest } from '../tools/source-business/pure.mjs';

const origin = 'https://binding-test.cybozu.com';
const credentials = { TEST_USERNAME: 'synthetic-binding-user', TEST_PASSWORD: 'synthetic-binding-password' };
const systemTypes = ['RECORD_NUMBER', 'CREATOR', 'CREATED_TIME', 'MODIFIER', 'UPDATED_TIME', 'STATUS', 'STATUS_ASSIGNEE', 'CATEGORY'];
function configurationWrites(target, app, appId, defaults) {
  const operations = [
    ['create', { name: app.name, space: Number(target.space_id), thread: Number(target.thread_id) }, { app: appId, revision: '1' }],
    ['addFields', { app: appId, properties: app.properties, revision: '1' }, { revision: '2' }],
    ['setLayout', { app: appId, layout: [...app.layout, ...defaults.layout], revision: '2' }, { revision: '3' }],
    ['deploy', { apps: [{ app: appId, revision: '3' }] }, {}],
  ];
  return operations.flatMap(([endpoint, body, result], index) => [{ schema_version: '0.1', event: 'write-intent', target, endpoint, request_sha256: subsystemDigest(body), ...(index ? { logical_app: app.id, app_id: appId } : {}) }, { schema_version: '0.1', event: 'write-result', target, endpoint, result, result_sha256: subsystemDigest(result) }]);
}
function fixture(t) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'source-binding-')));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const save = (path, value) => { const full = join(workspace, path); mkdirSync(dirname(full), { recursive: true }); writeFileSync(full, `${JSON.stringify(value, null, 2)}\n`); return full; };
  const read = (path) => JSON.parse(readFileSync(join(workspace, path), 'utf8'));
  const sha = (path) => digest(readFileSync(join(workspace, path)));
  const environmentPath = '.kintone-env-steward/environments.yaml';
  mkdirSync(join(workspace, '.kintone-env-steward'));
  writeFileSync(join(workspace, environmentPath), `schemaVersion: "1.0"\nactiveEnvironmentId: dev\nengagement:\n  id: test\n  customerAlias: synthetic\n  artifactRoot: outputs/test\nworkflow:\n  mode: analysis-only\n  sourceEnvironmentId: dev\n  experimentEnvironmentIds: []\n  targetEnvironmentId: null\nenvironments:\n  -\n    id: dev\n    label: Synthetic\n    kind: customer-source\n    accessMode: read-write\n    baseUrl: "${origin}"\n    requiredRole: system-administrator\n    credentialRef:\n      method: password\n      usernameEnv: TEST_USERNAME\n      passwordEnv: TEST_PASSWORD\n    appScope:\n      - "*"\n`);
  const sourceRoot = join(workspace, 'outputs/synthetic-source');
  mkdirSync(sourceRoot, { recursive: true }); writeFileSync(join(sourceRoot, 'rule.txt'), 'Synthetic source evidence.\n');
  const sourceHash = digest(readFileSync(join(sourceRoot, 'rule.txt'))), reference = { file_id: '000001', path: 'rule.txt', sha256: sourceHash, lines: [1, 1] };
  save('index.json', { archive_sha256: 'a'.repeat(64), source_root: sourceRoot, files: [{ id: '000001', repository: 'synthetic', relative_path: 'rule.txt', sha256: sourceHash, lines: 1 }] });
  save('study.json', { repository: 'synthetic' });
  save('rereads.json', { files: [{ file_id: reference.file_id, repository: 'synthetic', path: reference.path, sha256: reference.sha256, truncation: false, line_ranges: [[1, 1]] }] });
  const observedChain = 'Synthetic event checks a rule and changes an effect.';
  save('selection.json', { gate: { all_55_studies_validated: true, selection_recommended: true }, selected_systems: [{ id: definition.id, repository: 'synthetic', source_references: [reference], observed_event_rule_effect: observedChain }] });
  save('blueprint.json', { schema_version: '0.1', kind: 'source-business-blueprint', model: definition, provenance: { archive_sha256: 'a'.repeat(64), repository: 'synthetic', study_path: 'study.json', study_sha256: sha('study.json'), index_path: 'index.json', index_sha256: sha('index.json'), selection_path: 'selection.json', selection_sha256: sha('selection.json'), reread_path: 'rereads.json', reread_sha256: sha('rereads.json'), observed_chain: observedChain, source_references: [reference], rule_bindings: definition.rules.map((rule) => ({ rule_id: rule.id, reference_indexes: [0] })), preserved_rules: ['Synthetic source claim.'], design_rules: ['Synthetic design claim.'], excluded_claims: ['Production operation.'] } });
  const catalog = catalogFor(definition), compiled = compileSubsystemCatalog(catalog)[0];
  save('catalog.json', catalog);
  save('bindings.json', { schema_version: '0.1', origin, environment_id: 'dev', systems: { formula_balance: { space_id: '20', thread_id: '21' } } });
  save('capacity.json', { schema_version: '0.1', origin, captured_at: '2020-01-01T00:00:00Z', app_limit: 1000, app_count: 1, app_ids: ['1'], coverage: 'complete-including-undeployed', source_url: `${origin}/k/admin/app/index` });
  const run = 'outputs/kintone-env-steward/configuration', target = { origin, environment_id: 'dev', system_id: 'formula_balance', space_id: '20', thread_id: '21', credential_ref: { method: 'password', usernameEnv: 'TEST_USERNAME', passwordEnv: 'TEST_PASSWORD' } };
  const stable = { id: '20', defaultThread: '21', name: definition.name, isGuest: false, isPrivate: true, createApp: 'ADMIN' };
  save(`${run}/configuration.json`, compiled);
  const preview = { schema_version: '0.1', kind: 'subsystem-development-preview', target, sources: { catalog: sha('catalog.json'), bindings: sha('bindings.json'), capacityEvidence: sha('capacity.json') }, source_paths: Object.fromEntries([['catalog', 'catalog.json'], ['bindings', 'bindings.json'], ['capacityEvidence', 'capacity.json']].map(([key, path]) => [key, join(workspace, path)])), configuration_sha256: subsystemDigest(compiled), space: stable, existing_apps: [], apps: compiled.apps.map(({ id, name }) => ({ id, name })) };
  save(`${run}/preview.json`, preview);
  const previewHash = sha(`${run}/preview.json`), manifest = { schema_version: '0.1', kind: 'configuration-verified', target, preview_sha256: previewHash, apps: [] }, events = [{ event: 'run-started', target, preview_sha256: previewHash }], live = new Map();
  for (const [position, app] of compiled.apps.entries()) {
    const appId = String(100 + position), defaults = { properties: Object.fromEntries(systemTypes.map((type, index) => [`sys_${index}`, { type, code: `sys_${index}`, label: type, ...(['STATUS', 'STATUS_ASSIGNEE', 'CATEGORY'].includes(type) ? { enabled: false } : {}) }])), layout: [] };
    const initial = { fields: { properties: defaults.properties, revision: '1' }, layout: { layout: [], revision: '1' } };
    const final = { app_id: appId, metadata: { appId, name: app.name, spaceId: '20', threadId: '21' }, native: { fields: { properties: { ...defaults.properties, ...app.properties }, revision: '3' }, layout: { layout: app.layout, revision: '3' } } };
    manifest.apps.push({ id: app.id, name: app.name, app_id: appId, revision: '3', phase: 'verified', native: defaults });
    const writes = configurationWrites(target, app, appId, defaults); events.push(...writes.slice(0, 2));
    for (const [prefix, event, data] of [['initial', 'initial-observed', initial], ['verified', 'app-verified', final], ['final', 'final-app-verified', final]]) { const path = `${run}/${prefix}-${appId}.json`; save(path, data); if (prefix !== 'final') events.push({ event, app_id: appId, evidence_sha256: sha(path), target }); if (prefix === 'initial') events.push(...writes.slice(2)); }
    live.set(appId, structuredClone(final));
  }
  save(`${run}/manifest.json`, manifest);
  const attached = manifest.apps.map((app) => ({ appId: app.app_id, threadId: '21' }));
  save(`${run}/verification.json`, { status: 'configuration-verified', target, apps: manifest.apps.map((app) => ({ id: app.id, app_id: app.app_id, evidence_sha256: sha(`${run}/final-${app.app_id}.json`) })), space: { stable, attached } });
  events.push(...manifest.apps.map((app) => ({ event: 'final-app-verified', app_id: app.app_id, evidence_sha256: sha(`${run}/final-${app.app_id}.json`), target })), { event: 'configuration-verified', target });
  writeFileSync(join(workspace, run, 'journal.jsonl'), `${events.map((event) => JSON.stringify(event)).join('\n')}\n`);
  const claim = `.kintone-env-steward/subsystem-deployments/${subsystemDigest({ origin, system_id: definition.id })}.json`;
  save(claim, { run: join(workspace, run), target, preview_sha256: previewHash });
  const calls = [], space = { ...stable, permissions: { createApp: 'ADMIN' }, attachedApps: attached };
  const client = async (endpoint, body) => { calls.push({ endpoint, body }); if (endpoint === 'space') return structuredClone(space); const app = live.get(body.id ?? body.app); assert.ok(app); return structuredClone(endpoint === 'metadata' ? app.metadata : app.native[endpoint]); };
  return { workspace, save, read, sha, run, live, client, calls, space, claim, environmentPath, args: { workspace, environmentId: 'dev', expectedOrigin: origin, blueprintPath: 'blueprint.json', configurationRun: run }, load(options = {}) { return loadBinding(this.args, { env: credentials, ...options }); } };
}

test('binding proves the exact creation mapping and binds all raw input bytes without serializing authentication', async (t) => {
  const f = fixture(t), loaded = await f.load({ write: true });
  assert.deepEqual(loaded.scope, { origin, environment_id: 'dev', system_id: 'formula_balance', space_id: '20', thread_id: '21', apps: [{ id: 'formulas', app_id: '100' }, { id: 'operation_audit', app_id: '101' }] });
  assert.equal(loaded.authentication.username, credentials.TEST_USERNAME);
  assert.equal(JSON.stringify(loaded).includes(credentials.TEST_PASSWORD), false);
  assert.equal(JSON.stringify(loaded.authentication), undefined);
  for (const path of ['blueprint.json', 'study.json', 'index.json', 'selection.json', 'rereads.json', 'outputs/synthetic-source/rule.txt', 'catalog.json', 'bindings.json', 'capacity.json', f.environmentPath, f.claim, ...['preview.json', 'configuration.json', 'manifest.json', 'verification.json', 'journal.jsonl', 'initial-100.json', 'verified-100.json', 'final-100.json'].map((file) => `${f.run}/${file}`)]) assert.equal(loaded.sourceHashes[join(f.workspace, path)], f.sha(path), path);
  f.live.get('100').native.fields.properties.product.defaultValue = '';
  const first = await verifyBinding(f.client, loaded), second = await verifyBinding(f.client, loaded);
  assert.equal(first.fingerprint, second.fingerprint);
  f.live.get('100').native.fields.revision = '4'; f.live.get('100').native.layout.revision = '4';
  assert.notEqual((await verifyBinding(f.client, loaded)).fingerprint, first.fingerprint);
  assert.deepEqual(new Set(f.calls.map((call) => call.endpoint)), new Set(['space', 'metadata', 'fields', 'layout']));
});

test('changed final evidence and altered manifest default fields fail original provenance', async (t) => {
  const f = fixture(t), evidence = f.read(`${f.run}/final-100.json`); evidence.metadata.name = 'Retarget'; f.save(`${f.run}/final-100.json`, evidence);
  await assert.rejects(f.load(), { code: 'configuration-evidence-journal-mismatch' });
  const g = fixture(t), manifest = g.read(`${g.run}/manifest.json`); manifest.apps[0].native.properties.sys_0.label = 'Changed'; g.save(`${g.run}/manifest.json`, manifest);
  await assert.rejects(g.load(), { code: 'configuration-initial-defaults-mismatch' });
  const h = fixture(t), revised = h.read(`${h.run}/manifest.json`); revised.apps[0].revision = '99'; h.save(`${h.run}/manifest.json`, revised);
  await assert.rejects(h.load(), { code: 'configuration-write-revision-mismatch' });
});

test('same-name same-schema replacement App cannot take over the original configuration mapping', async (t) => {
  const f = fixture(t), manifest = f.read(`${f.run}/manifest.json`), verification = f.read(`${f.run}/verification.json`);
  manifest.apps[0].app_id = '999'; verification.apps[0].app_id = '999';
  const replacement = f.read(`${f.run}/final-100.json`); replacement.app_id = '999'; replacement.metadata.appId = '999'; f.save(`${f.run}/final-999.json`, replacement);
  verification.apps[0].evidence_sha256 = f.sha(`${f.run}/final-999.json`);
  f.save(`${f.run}/manifest.json`, manifest); f.save(`${f.run}/verification.json`, verification);
  await assert.rejects(f.load(), { code: 'configuration-create-mapping-mismatch' });
});

test('claim, original catalog, and source evidence cannot be rebound by editing current files', async (t) => {
  const f = fixture(t), claim = f.read(f.claim); claim.run = join(f.workspace, 'outputs/kintone-env-steward/other'); f.save(f.claim, claim);
  await assert.rejects(f.load(), { code: 'configuration-claim-mismatch' });
  const g = fixture(t), catalog = g.read('catalog.json'); catalog.systems[0].apps[0].name = 'Other'; g.save('catalog.json', catalog);
  await assert.rejects(g.load(), { code: 'configuration-source-changed' });
  const h = fixture(t); writeFileSync(join(h.workspace, 'outputs/synthetic-source/rule.txt'), 'Changed raw source.\n');
  await assert.rejects(h.load(), { code: 'raw-source-changed' });
});

test('injected complete credentials, active exact HTTPS origin, write mode, and TLS verification are mandatory', async (t) => {
  const f = fixture(t);
  for (const env of [{}, { TEST_USERNAME: 'user' }, { ...credentials, KINTONE_BASE_URL: 'https://other.cybozu.com' }]) await assert.rejects(f.load({ env }), { code: 'credential-injection-unavailable' });
  await assert.rejects(f.load({ env: { ...credentials, NODE_TLS_REJECT_UNAUTHORIZED: '0' } }), { code: 'tls-verification-required' });
  await assert.rejects(loadBinding({ ...f.args, expectedOrigin: `${origin}/` }, { env: credentials }), { code: 'binding-origin-mismatch' });
  const path = join(f.workspace, f.environmentPath), text = readFileSync(path, 'utf8');
  writeFileSync(path, text.replace('accessMode: read-write', 'accessMode: read-only'));
  await f.load(); await assert.rejects(f.load({ write: true }), { code: 'read-write-required' });
  writeFileSync(path, text.replace('activeEnvironmentId: dev', 'activeEnvironmentId: absent'));
  await assert.rejects(f.load(), { code: 'invalid-environment' });
});

test('live readback rejects wrong App identity, Space membership, fields, and inconsistent revisions', async (t) => {
  const f = fixture(t), loaded = await f.load();
  f.live.get('100').metadata.appId = '999'; await assert.rejects(verifyBinding(f.client, loaded), { code: 'configuration-app-binding-mismatch' });
  f.live.get('100').metadata.appId = '100'; f.space.attachedApps.push({ appId: '999', threadId: '21' }); await assert.rejects(verifyBinding(f.client, loaded), { code: 'configuration-space-membership-mismatch' });
  f.space.attachedApps.pop(); f.live.get('100').native.fields.revision = '5'; await assert.rejects(verifyBinding(f.client, loaded), { code: 'configuration-revision-mismatch' });
  f.live.get('100').native.fields.revision = '3'; f.live.get('100').native.fields.properties.product.label = 'Changed'; await assert.rejects(verifyBinding(f.client, loaded), { code: 'field-value-mismatch' });
});

test('every reload observes current environment and configuration evidence bytes', async (t) => {
  const f = fixture(t), before = await f.load();
  writeFileSync(join(f.workspace, f.environmentPath), `${readFileSync(join(f.workspace, f.environmentPath), 'utf8')}\n`);
  const after = await f.load(); assert.notEqual(before.sourceHashes[before.environmentPath], after.sourceHashes[after.environmentPath]);
  const manifest = f.read(`${f.run}/manifest.json`); manifest.apps.reverse(); f.save(`${f.run}/manifest.json`, manifest);
  await assert.rejects(f.load(), { code: 'configuration-logical-mapping-mismatch' });
});


test('independent reread bytes, truncation, and source range coverage are mandatory', async (t) => {
  const f = fixture(t), changed = f.read('rereads.json'); changed.files[0].repository = 'changed'; f.save('rereads.json', changed);
  await assert.rejects(f.load(), { code: 'research-evidence-changed' });
  for (const mutate of [(entry) => { entry.truncation = true; }, (entry) => { entry.line_ranges = [[2, 2]]; }]) {
    const g = fixture(t), rereads = g.read('rereads.json'); mutate(rereads.files[0]); g.save('rereads.json', rereads);
    const blueprint = g.read('blueprint.json'); blueprint.provenance.reread_sha256 = g.sha('rereads.json'); g.save('blueprint.json', blueprint);
    await assert.rejects(g.load(), { code: 'source-chain-not-independently-read' });
  }
});

function addRecoveryEvidence(f) {
  const manifest = f.read(`${f.run}/manifest.json`), preview = f.read(`${f.run}/preview.json`), compiled = f.read(`${f.run}/configuration.json`);
  const path = (name) => `${f.run}/${name}`, target = manifest.target, first = manifest.apps[0], second = manifest.apps[1];
  const original = { ...structuredClone(manifest), kind: 'stopped', reason: 'unexpected-field-property', outcome_unknown: false, apps: [{ ...structuredClone(first), phase: 'deploy-requested' }] };
  f.save(path('recovery-original-manifest.json'), original);
  const event = (event, extra = {}) => ({ schema_version: '0.1', event, target, ...extra }), firstWrites = configurationWrites(target, compiled.apps[0], first.app_id, first.native);
  const prefix = [event('run-started', { preview_sha256: manifest.preview_sha256 }), ...firstWrites.slice(0, 2), event('initial-observed', { app_id: first.app_id, evidence_sha256: f.sha(path(`initial-${first.app_id}.json`)) }), ...firstWrites.slice(2), event('stopped', { reason: original.reason, outcome_unknown: false })];
  writeFileSync(join(f.workspace, path('recovery-original-journal.jsonl')), `${prefix.map((value) => JSON.stringify(value)).join('\n')}\n`);
  const capacityPath = 'recovery-capacity.json', capacity = f.read('capacity.json');
  f.save(capacityPath, { ...capacity, captured_at: '2026-11-15T00:00:00Z', app_count: capacity.app_count + 1, app_ids: [...capacity.app_ids, first.app_id] });
  const readbacks = { space: { stable: preview.space, attached: [{ appId: first.app_id, threadId: target.thread_id }] }, status: { apps: [{ app: first.app_id, status: 'SUCCESS' }] }, verified: f.read(path(`verified-${first.app_id}.json`)) };
  f.save(path('recovery-readbacks.json'), readbacks);
  const recovery = { schema_version: '0.1', kind: 'subsystem-configuration-recovery-preview', created_at: '2026-11-15T00:01:00Z', target, published_app: { id: first.id, app_id: first.app_id }, remaining_apps: compiled.apps.slice(1).map(({ id, name }) => ({ id, name })), writes: 4, recovery_capacity_path: join(f.workspace, capacityPath), evidence: { original_preview: f.sha(path('preview.json')), configuration: f.sha(path('configuration.json')), manifest: f.sha(path('recovery-original-manifest.json')), journal: f.sha(path('recovery-original-journal.jsonl')), claim: f.sha(f.claim), initial: f.sha(path(`initial-${first.app_id}.json`)), recovery_capacity: f.sha(capacityPath), implementation: 'a'.repeat(64), space: subsystemDigest(readbacks.space), status: subsystemDigest(readbacks.status), verified: subsystemDigest(readbacks.verified) } };
  f.save(path('recovery-preview.json'), recovery);
  manifest.recovery = { preview_sha256: f.sha(path('recovery-preview.json')), capacity_path: recovery.recovery_capacity_path }; f.save(path('manifest.json'), manifest);
  const secondWrites = configurationWrites(target, compiled.apps[1], second.app_id, second.native);
  const suffix = [event('recovery-started', { recovery_preview_sha256: manifest.recovery.preview_sha256 }), event('app-verified', { app_id: first.app_id, evidence_sha256: f.sha(path(`verified-${first.app_id}.json`)) }), ...secondWrites.slice(0, 2), event('initial-observed', { app_id: second.app_id, evidence_sha256: f.sha(path(`initial-${second.app_id}.json`)) }), ...secondWrites.slice(2), event('app-verified', { app_id: second.app_id, evidence_sha256: f.sha(path(`verified-${second.app_id}.json`)) }), ...manifest.apps.map((app) => event('final-app-verified', { app_id: app.app_id, evidence_sha256: f.sha(path(`final-${app.app_id}.json`)) })), event('configuration-verified')];
  writeFileSync(join(f.workspace, path('journal.jsonl')), `${[...prefix, ...suffix].map((value) => JSON.stringify(value)).join('\n')}\n`);
}

test('recovered configuration binds the preserved stopped evidence, fresh continuation and original creation mapping', async (t) => {
  const f = fixture(t); addRecoveryEvidence(f); const loaded = await f.load({ write: true });
  for (const file of ['recovery-preview.json', 'recovery-readbacks.json', 'recovery-original-manifest.json', 'recovery-original-journal.jsonl']) assert.equal(loaded.sourceHashes[join(f.workspace, f.run, file)], f.sha(`${f.run}/${file}`));
  assert.equal(loaded.sourceHashes[join(f.workspace, 'recovery-capacity.json')], f.sha('recovery-capacity.json'));
});

test('recovered configuration refuses missing recovery metadata and tampered original snapshots or readbacks', async (t) => {
  const f = fixture(t); addRecoveryEvidence(f); const manifest = f.read(`${f.run}/manifest.json`); delete manifest.recovery; f.save(`${f.run}/manifest.json`, manifest);
  await assert.rejects(f.load(), { code: 'configuration-recovery-binding-mismatch' });
  const g = fixture(t); addRecoveryEvidence(g); const original = g.read(`${g.run}/recovery-original-manifest.json`); original.apps[0].app_id = '999'; g.save(`${g.run}/recovery-original-manifest.json`, original);
  await assert.rejects(g.load(), { code: 'configuration-recovery-prefix-mismatch' });
  const h = fixture(t); addRecoveryEvidence(h); const readbacks = h.read(`${h.run}/recovery-readbacks.json`); readbacks.verified.metadata.appId = '999'; h.save(`${h.run}/recovery-readbacks.json`, readbacks);
  await assert.rejects(h.load(), { code: 'configuration-recovery-readback-mismatch' });
});

test('rehashed recovery evidence cannot legitimize missing or altered native write intents and results', async (t) => {
  for (const mutation of ['missing-endpoint', 'changed-request', 'missing-create-intent', 'changed-result-revision']) {
    const f = fixture(t); addRecoveryEvidence(f);
    const journalPath = join(f.workspace, f.run, 'journal.jsonl'), events = readFileSync(journalPath, 'utf8').trim().split('\n').map(JSON.parse);
    if (mutation === 'missing-endpoint') delete events[1].endpoint;
    if (mutation === 'changed-request') events[4].request_sha256 = 'f'.repeat(64);
    if (mutation === 'missing-create-intent') events.splice(events.findIndex((event, index) => index > 11 && event.event === 'write-intent' && event.endpoint === 'create'), 1);
    if (mutation === 'changed-result-revision') { events[5].result.revision = '99'; events[5].result_sha256 = subsystemDigest(events[5].result); }
    writeFileSync(journalPath, `${events.map(JSON.stringify).join('\n')}\n`);
    const old = events.slice(0, 11); writeFileSync(join(f.workspace, f.run, 'recovery-original-journal.jsonl'), `${old.map(JSON.stringify).join('\n')}\n`);
    const recovery = f.read(`${f.run}/recovery-preview.json`); recovery.evidence.journal = f.sha(`${f.run}/recovery-original-journal.jsonl`); f.save(`${f.run}/recovery-preview.json`, recovery);
    const manifest = f.read(`${f.run}/manifest.json`); manifest.recovery.preview_sha256 = f.sha(`${f.run}/recovery-preview.json`); f.save(`${f.run}/manifest.json`, manifest);
    const recoveryEvent = events.find((event) => event.event === 'recovery-started'); recoveryEvent.recovery_preview_sha256 = manifest.recovery.preview_sha256;
    writeFileSync(journalPath, `${events.map(JSON.stringify).join('\n')}\n`);
    await assert.rejects(f.load({ write: true }), (error) => ['configuration-write-journal-mismatch', 'configuration-write-revision-mismatch'].includes(error.code), mutation);
  }
});

test('recovery refuses reordered initial observation even when write-pair sequence and all hashes are retained', async (t) => {
  const f = fixture(t); addRecoveryEvidence(f); const path = join(f.workspace, f.run, 'journal.jsonl');
  const events = readFileSync(path, 'utf8').trim().split('\n').map(JSON.parse), index = events.findIndex((event) => event.event === 'initial-observed' && event.app_id === '101');
  const [initial] = events.splice(index, 1); events.splice(index - 2, 0, initial);
  writeFileSync(path, `${events.map(JSON.stringify).join('\n')}\n`);
  await assert.rejects(f.load({ write: true }), { code: 'configuration-journal-order-mismatch' });
});
