import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTransport } from '../tools/source-business/transport.mjs';

test('entry permission reads use closed GET endpoints and share the existing limiter', async (t) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'rfq-transport-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let now = 1000; const calls = [];
  const client = createTransport({ origin: 'https://example.cybozu.com', username: 'admin', password: 'synthetic', stateRoot: root,
    clock: { now: () => now, sleep: async (ms) => { now += ms; } },
    fetcher: async (url, options) => { calls.push({ url: new URL(url), method: options.method, at: now }); return new Response('{"rights":[],"revision":"1"}'); },
    beforeWrite: () => assert.fail('read called write hook'),
  });
  const expected = [
    ['appPermissions', '/k/v1/app/acl.json', { app: '99' }],
    ['recordPermissions', '/k/v1/record/acl.json', { app: '99' }],
    ['fieldPermissions', '/k/v1/field/acl.json', { app: '99' }],
    ['spaceMembers', '/k/v1/space/members.json', { id: '17' }],
  ];
  for (const [endpoint, path, body] of expected) {
    await client(endpoint, body); const call = calls.at(-1);
    assert.equal(call.method, 'GET'); assert.equal(call.url.pathname, path);
    assert.deepEqual(Object.fromEntries(call.url.searchParams), body);
  }
  assert.deepEqual(calls.map((call) => call.at), [1000, 2000, 3000, 4000]);
  for (const [endpoint] of expected) {
    await assert.rejects(client(endpoint, { app: '99', id: '17', rights: [] }), { code: 'invalid-endpoint-body' });
    await assert.rejects(client(endpoint, {}), { code: 'invalid-endpoint-body' });
  }
  assert.equal(calls.length, 4);
});


test('configuration is opt-in and binds writes to the actual created app', async (t) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'rfq-transport-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let now = 1000, writes = 0; const calls = [];
  const opts = { origin: 'https://example.cybozu.com', username: 'admin', password: 'synthetic-secret', stateRoot: root,
    clock: { now: () => now, sleep: async (ms) => { now += ms; } },
    fetcher: async (url, options) => { calls.push({ url: new URL(url), ...options, at: now }); return new Response(options.method === 'POST' && new URL(url).pathname === '/k/v1/preview/app.json' ? '{"app":"123","revision":"1"}' : '{}'); },
    beforeWrite: async () => { writes++; },
  };
  const ordinary = createTransport(opts);
  await assert.rejects(ordinary('entryCreate', { name: '询价协作请求', space: 17, thread: 17 }), { code: 'unsupported-endpoint' });
  assert.throws(() => createTransport({ ...opts, profile: 'rfq-entry-configuration/0.2', entryOrigin: 'https://other.cybozu.com' }), { code: 'invalid-transport-profile' });
  const client = createTransport({ ...opts, profile: 'rfq-entry-configuration/0.2', entryOrigin: opts.origin });
  await assert.rejects(client('entryCreate', { name: '询价协作请求', space: 17, thread: 18 }), { code: 'invalid-entry-scope' });
  assert.throws(() => client.bindEntryApp({ app: '123', revision: '1' }), { code: 'invalid-created-app' });
  await assert.rejects(client('entryPreviewLayout', { app: '123' }), { code: 'entry-app-unbound' });
  const created = await client('entryCreate', { name: '询价协作请求', space: 17, thread: 17 });
  client.bindEntryApp(created);
  assert.throws(() => client.bindEntryApp(created), { code: 'invalid-created-app' });
  await assert.rejects(client('entrySetLayout', { app: '99', layout: [], revision: '1' }), { code: 'invalid-entry-scope' });
  await client('entrySetLayout', { app: '123', layout: [], revision: '1' });
  const methods = [
    ['entryAddFields', { app: '123', properties: { title: { type: 'SINGLE_LINE_TEXT' } }, revision: '1' }, 'POST', '/k/v1/preview/app/form/fields.json'],
    ['entryAppPermissions', { app: '123', rights: [], revision: '1' }, 'PUT', '/k/v1/preview/app/acl.json'],
    ['entryRecordPermissions', { app: '123', rights: [], revision: '1' }, 'PUT', '/k/v1/preview/record/acl.json'],
    ['entryFieldPermissions', { app: '123', rights: [], revision: '1' }, 'PUT', '/k/v1/preview/field/acl.json'],
    ['entryDeploy', { apps: [{ app: '123', revision: '1' }] }, 'POST', '/k/v1/preview/app/deploy.json'],
    ['entryPreviewFields', { app: '123', lang: 'default' }, 'GET', '/k/v1/preview/app/form/fields.json'],
    ['entryPreviewLayout', { app: '123' }, 'GET', '/k/v1/preview/app/form/layout.json'],
    ['entryPreviewAppPermissions', { app: '123' }, 'GET', '/k/v1/preview/app/acl.json'],
    ['entryPreviewRecordPermissions', { app: '123' }, 'GET', '/k/v1/preview/record/acl.json'],
    ['entryPreviewFieldPermissions', { app: '123' }, 'GET', '/k/v1/preview/field/acl.json'],
  ];
  for (const [name, body, method, path] of methods) {
    await client(name, body);
    assert.equal(calls.at(-1).method, method);
    assert.equal(calls.at(-1).url.pathname, path);
    await assert.rejects(client(name, { ...body, extra: true }), { code: 'invalid-endpoint-body' });
  }
  await client('entryDeployStatus', { apps: ['123'] });
  assert.equal(writes, 7);
  assert.deepEqual(calls.map((x) => x.at), calls.map((_, index) => 1000 * (index + 1)));
  assert.equal(calls.at(-1).url.searchParams.get('apps[0]'), '123');
  assert.equal(JSON.stringify(calls.map(({ headers, ...rest }) => rest)).includes('synthetic-secret'), false);
  await assert.rejects(client('bulk', { requests: [] }), { code: 'unsupported-endpoint' });
});

test('malformed create result cannot be bound and create is never retried', async (t) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'rfq-transport-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const client = createTransport({ origin: 'https://example.cybozu.com', entryOrigin: 'https://example.cybozu.com', profile: 'rfq-entry-configuration/0.2', username: 'u', password: 'secret', stateRoot: root,
    fetcher: async () => new Response('{"app":"123"}'),
  });
  const result = await client('entryCreate', { name: '询价协作请求', space: 17, thread: 17 });
  assert.throws(() => client.bindEntryApp(result), { code: 'invalid-created-app' });
  await assert.rejects(client('entryCreate', { name: '询价协作请求', space: 17, thread: 17 }), { code: 'invalid-entry-scope' });
  await assert.rejects(client('entryDeploy', { apps: [{ app: '123', revision: '1' }] }), { code: 'entry-app-unbound' });
});
