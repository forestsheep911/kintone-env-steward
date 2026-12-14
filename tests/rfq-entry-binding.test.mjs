import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRfqEntryDeployer } from '../tools/rfq-entry/deploy.mjs';
import { loadEntryBinding, verifyEntryBinding } from '../tools/rfq-entry/binding.mjs';
import { verifyBinding } from '../tools/source-business/binding.mjs';
import { definition } from '../tools/source-business/domains/nonstandard-rfq.mjs';
import { catalogFor } from '../tools/source-business/model.mjs';
import { compileSubsystemCatalog } from '../tools/subsystem-configuration.mjs';
import { RFQ_ENTRY_CONFIGURATION, desiredPermissions } from '../tools/rfq-entry/configuration.mjs';
import { digest } from '../tools/source-business/pure.mjs';

const executor = 'moreish337@tutamail.com';
const ordinary = ['steward_test_requester', 'steward_test_operator', 'steward_test_reviewer'];
const systemTypes = ['RECORD_NUMBER', 'CREATOR', 'CREATED_TIME', 'MODIFIER', 'UPDATED_TIME', 'STATUS', 'STATUS_ASSIGNEE', 'CATEGORY'];
const clone = structuredClone;
function appRight(entity, view = false, write = false) {
  return { entity, includeSubs: false, appEditable: write, recordViewable: view, recordAddable: write, recordEditable: write, recordDeletable: write, recordImportable: write, recordExportable: write };
}
async function fixture(t, options = {}) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'entry-binding-')));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  mkdirSync(join(workspace, 'outputs/kintone-env-steward'), { recursive: true });
  const save = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
  const now = Date.parse('2026-11-15T00:00:00Z');
  const originalSource = join(workspace, 'original-source.txt');
  writeFileSync(originalSource, 'Frozen synthetic base evidence.\n');
  const compiled = compileSubsystemCatalog(catalogFor(definition))[0];
  const properties = Object.fromEntries(systemTypes.map((type, i) => [`sys${i}`, { type, code: `sys${i}`, label: `sys${i}`, ...(['STATUS', 'CATEGORY'].includes(type) ? { enabled: false } : {}) }]));
  const initial = { fields: { properties, revision: '1' }, layout: { layout: [], revision: '1' } };
  const scope = { origin: 'https://ndxlpzp2vhiq.cybozu.com', environment_id: 'dev', system_id: definition.id, space_id: '17', thread_id: '17', apps: compiled.apps.map((app, i) => ({ id: app.id, app_id: String(61 + i) })) };
  const loaded = { workspace, scope, model: definition, authentication: { username: executor, password: 'synthetic' }, sourceHashes: { [originalSource]: digest(readFileSync(originalSource)) }, compiledApps: compiled.apps.map((app) => ({ id: app.id, compiled: app, native: { properties, layout: [] } })) };
  const space = { id: '17', defaultThread: '17', name: definition.name, isGuest: false, isPrivate: true, permissions: { createApp: 'ADMIN' }, attachedApps: scope.apps.map(({ app_id }) => ({ appId: app_id, threadId: '17' })) };
  const members = { members: [{ entity: { type: 'USER', code: executor }, isAdmin: true }, ...ordinary.map((code) => ({ entity: { type: 'USER', code }, isAdmin: false }))] };
  const apps = new Map(compiled.apps.map((app, i) => [String(61 + i), {
    metadata: { appId: String(61 + i), name: app.name, spaceId: '17', threadId: '17' },
    fields: { properties: { ...properties, ...clone(app.properties) }, revision: '3' }, layout: { layout: clone(app.layout), revision: '3' },
    appPermissions: { revision: '3', rights: [appRight({ type: 'CREATOR', code: null }, true, true), ...(app.id === 'operation_audit' ? [] : ordinary.map((code) => appRight({ type: 'USER', code }, true))), appRight({ type: 'GROUP', code: 'everyone' })] },
    recordPermissions: { revision: '3', rights: [] }, fieldPermissions: { revision: '3', rights: [] },
  }]));
  const rights = desiredPermissions('sys1');
  let revision = 1;
  const writes = [];
  const client = async (endpoint, body) => {
    if (endpoint.startsWith('entry') && !['entryPreviewFields', 'entryPreviewLayout', 'entryDeployStatus'].includes(endpoint)) writes.push(endpoint);
    if (endpoint === 'users') return { users: [{ code: executor, valid: true }] };
    if (endpoint === 'space') return clone(space);
    if (endpoint === 'spaceMembers') return clone(members);
    if (endpoint === 'entryCreate') { space.attachedApps.push({ appId: '100', threadId: '17' }); return { app: '100', revision: '1' }; }
    if (endpoint === 'entryPreviewFields') return clone(initial.fields);
    if (endpoint === 'entryPreviewLayout') return clone(initial.layout);
    if (['entryAddFields', 'entrySetLayout', 'entryAppPermissions', 'entryRecordPermissions', 'entryFieldPermissions'].includes(endpoint)) {
      options.afterWrite?.(endpoint, { apps, members, space });
      return { revision: String(++revision) };
    }
    if (endpoint === 'entryDeploy') {
      apps.set('100', { metadata: { appId: '100', name: RFQ_ENTRY_CONFIGURATION.name, spaceId: '17', threadId: '17' }, fields: { properties: { ...properties, ...clone(RFQ_ENTRY_CONFIGURATION.properties) }, revision: String(revision) }, layout: { layout: clone(RFQ_ENTRY_CONFIGURATION.layout), revision: String(revision) }, ...Object.fromEntries(['app', 'record', 'field'].map((key) => [`${key}Permissions`, { revision: String(revision), rights: clone(rights[key]) }])) });
      return {};
    }
    if (endpoint === 'entryDeployStatus') return { apps: [{ app: '100', status: 'SUCCESS' }] };
    const app = apps.get(body.app ?? body.id);
    assert.ok(app, `unknown App in ${endpoint}`);
    assert.ok(Object.hasOwn(app, endpoint), `unexpected endpoint ${endpoint}`);
    return clone(app[endpoint]);
  };
  client.bindEntryApp = (result) => assert.deepEqual(result, { app: '100', revision: '1' });
  const capacityPath = join(workspace, 'capacity.json');
  save(capacityPath, { schema_version: '0.1', origin: scope.origin, captured_at: new Date(now).toISOString(), app_limit: 1000, app_count: 3, coverage: 'complete-including-undeployed', source_url: `${scope.origin}/k/admin/app/index`, app_ids: ['61', '62', '63'] });
  const deployer = createRfqEntryDeployer({ stateRoot: join(workspace, 'state'), now: () => now, loadBinding: async () => loaded, transport: () => client });
  const sources = { blueprint: 'synthetic', configurationRun: 'synthetic', capacityEvidence: capacityPath };
  const preview = await deployer.preview({}, sources, join(workspace, 'outputs/kintone-env-steward/entry'));
  assert.equal(preview.kind, 'previewed', JSON.stringify(preview));
  options.beforeExecute?.({ apps, members, space });
  const deployed = await deployer.execute({}, sources, preview.run, preview.previewSha256);
  assert.equal(deployed.kind, options.expectedKind ?? 'configuration-verified', JSON.stringify(deployed));
  const args = { entryBinding: deployed.binding, policy: deployed.policy };
  const load = () => loadEntryBinding(loaded, args);
  const rehash = () => { const evidencePath = join(deployed.run, 'evidence.json'), evidence = read(evidencePath); evidence.journal_sha = digest(readFileSync(join(deployed.run, 'journal.jsonl'))); evidence.readback_sha = digest(readFileSync(join(deployed.run, 'readback.json'))); save(evidencePath, evidence); };
  return { workspace, loaded, space, members, apps, client, deployed, args, load, read, save, rehash, capacityPath, writes };
}

test('actual deployer artifacts load and exact live ordinary-user binding verifies', async (t) => {
  const f = await fixture(t), entry = f.load();
  assert.equal(entry.binding.inbox_app_id, '100');
  assert.equal((await verifyEntryBinding(f.client, entry, f.loaded)).fingerprint.length, 64);
  await assert.rejects(verifyBinding(f.client, f.loaded), { code: 'configuration-space-membership-mismatch' });
  await verifyBinding(f.client, f.loaded, { additionalApps: ['100'] });
  await assert.rejects(verifyBinding(f.client, f.loaded, { additionalApps: ['100', '101'] }), { code: 'invalid-binding-extension' });
});

test('tampered creation identity and write request fail even after evidence rehash', async (t) => {
  for (const kind of ['identity', 'request']) {
    const f = await fixture(t), path = join(f.deployed.run, 'journal.jsonl');
    const events = readFileSync(path, 'utf8').trim().split('\n').map(JSON.parse);
    if (kind === 'identity') { events[2].result.app = '101'; events[2].result_sha256 = digest(events[2].result); }
    else events.find((event) => event.endpoint === 'entryAppPermissions' && event.event === 'write-intent').request_sha256 = 'a'.repeat(64);
    writeFileSync(path, `${events.map(JSON.stringify).join('\n')}\n`); f.rehash();
    assert.throws(f.load, { code: kind === 'identity' ? 'entry-create-identity-mismatch' : 'entry-deployment-request-mismatch' });
  }
});

test('live binding rejects unexpected or privileged Space members and extra apps', async (t) => {
  for (const mutation of ['extra-member', 'admin', 'group', 'extra-app']) {
    const f = await fixture(t), entry = f.load();
    if (mutation === 'extra-member') f.members.members.push({ entity: { type: 'USER', code: 'outsider' }, isAdmin: false });
    if (mutation === 'admin') f.members.members[1].isAdmin = true;
    if (mutation === 'group') f.members.members[1].entity.type = 'GROUP';
    if (mutation === 'extra-app') f.space.attachedApps.push({ appId: '101', threadId: '17' });
    await assert.rejects(verifyEntryBinding(f.client, entry, f.loaded), { code: mutation === 'extra-app' ? 'configuration-space-membership-mismatch' : 'entry-space-membership-drift' });
  }
});

test('live binding rejects outsider and duplicate ordinary ACL write grants', async (t) => {
  for (const code of ['outsider', ordinary[0]]) {
    const f = await fixture(t), entry = f.load();
    f.apps.get('61').appPermissions.rights.push(appRight({ type: 'USER', code }, true, true));
    await assert.rejects(verifyEntryBinding(f.client, entry, f.loaded));
  }
});

test('initial observation must bind create revision even when all files are rehashed', async (t) => {
  const f = await fixture(t), path = join(f.deployed.run, 'initial.json'), initial = f.read(path);
  initial.fields.revision = initial.layout.revision = '999'; f.save(path, initial);
  const readbackPath = join(f.deployed.run, 'readback.json'), readback = f.read(readbackPath); readback.initial = initial; f.save(readbackPath, readback);
  const journalPath = join(f.deployed.run, 'journal.jsonl'), events = readFileSync(journalPath, 'utf8').trim().split('\n').map(JSON.parse);
  events.find((event) => event.event === 'initial-observed').initial_sha256 = digest(readFileSync(path));
  events.at(-1).readback_sha = digest(readFileSync(readbackPath)); writeFileSync(journalPath, `${events.map(JSON.stringify).join('\n')}\n`); f.rehash();
  assert.throws(f.load);
});

test('historical capacity and original source hashes remain bound at load time', async (t) => {
  const f = await fixture(t);
  const capacity = f.read(f.capacityPath); capacity.app_limit++; f.save(f.capacityPath, capacity);
  assert.throws(f.load, { code: 'entry-capacity-provenance-mismatch' });
  const g = await fixture(t); g.loaded.sourceHashes[Object.keys(g.loaded.sourceHashes)[0]] = 'a'.repeat(64);
  assert.throws(g.load, { code: 'entry-original-sources-mismatch' });
});

test('rehashed native defaults cannot enable process assignee behavior', async (t) => {
  const f = await fixture(t), path = join(f.deployed.run, 'initial.json'), initial = f.read(path);
  initial.fields.properties.sys6.enabled = true; f.save(path, initial);
  const readbackPath = join(f.deployed.run, 'readback.json'), readback = f.read(readbackPath); readback.initial = initial; readback.fields.properties.sys6.enabled = true; f.save(readbackPath, readback);
  const journalPath = join(f.deployed.run, 'journal.jsonl'), events = readFileSync(journalPath, 'utf8').trim().split('\n').map(JSON.parse);
  events.find((event) => event.event === 'initial-observed').initial_sha256 = digest(readFileSync(path));
  events.at(-1).readback_sha = digest(readFileSync(readbackPath)); writeFileSync(journalPath, `${events.map(JSON.stringify).join('\n')}\n`); f.rehash();
  assert.throws(f.load);
});

test('deployer rechecks actual base permissions before create and each subsequent write', async (t) => {
  const weaken = ({ apps }) => { apps.get('61').appPermissions.rights.find((right) => right.entity.code === 'everyone').recordEditable = true; };
  const f = await fixture(t, { beforeExecute: weaken, expectedKind: 'stopped' });
  assert.equal(f.deployed.reason, 'entry-business-permissions-drift');
  assert.deepEqual(f.writes, []);
  const g = await fixture(t, { afterWrite: (endpoint, state) => { if (endpoint === 'entryAddFields') weaken(state); }, expectedKind: 'stopped' });
  assert.equal(g.deployed.reason, 'entry-business-permissions-drift');
  assert.deepEqual(g.writes, ['entryCreate', 'entryAddFields']);
  assert.equal(g.deployed.outcome_unknown, false);
});
