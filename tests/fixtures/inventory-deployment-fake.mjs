import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
export function fakeInventoryPlatform({ now = () => 0, runDirectory, mutate = () => {}, scenario, calls = [], firstAppId = 100 } = {}) {
  const apps = new Map();
  const system = { '记录编号': { type: 'RECORD_NUMBER', code: '记录编号', label: '记录编号', noLabel: false }, '创建时间': { type: 'CREATED_TIME', code: '创建时间', label: '创建时间', noLabel: false }, '状态': { type: 'STATUS', code: '状态', label: '状态', enabled: false } };
  for (const [type, code] of [['CREATOR', '创建人'], ['MODIFIER', '更新人'], ['UPDATED_TIME', '更新时间']]) system[code] = { type, code, label: code, noLabel: false };
  system['分类'] = { type: 'CATEGORY', code: '分类', label: '分类', enabled: false };
  system['处理人'] = { type: 'STATUS_ASSIGNEE', code: '处理人', label: '处理人' };
  const systemLayout = [{ type: 'ROW', fields: [{ type: 'RECORD_NUMBER', code: '记录编号', size: { width: '180' } }] }];
  const fetch = async (url, options) => {
    const endpoint = url.pathname, method = options.method;
    assert.ok(new Set(['GET /k/v1/space.json', 'GET /k/v1/app.json', 'GET /k/v1/preview/app/settings.json', 'POST /k/v1/preview/app.json', 'GET /k/v1/preview/app/form/fields.json', 'GET /k/v1/preview/app/form/layout.json', 'POST /k/v1/preview/app/form/fields.json', 'PUT /k/v1/preview/app/form/layout.json', 'POST /k/v1/preview/app/deploy.json', 'GET /k/v1/preview/app/deploy.json', 'GET /k/v1/app/form/fields.json', 'GET /k/v1/app/form/layout.json']).has(`${method} ${endpoint}`));
    const body = options.body ? JSON.parse(options.body) : Object.fromEntries(url.searchParams);
    calls.push({ endpoint, method, body, time: now() });
    assert.equal(options.redirect, 'error');
    assert.equal(url.origin, 'https://inventory.synthetic.invalid');
    assert.ok(options.headers['X-Cybozu-Authorization']);
    if (method !== 'GET') {
      const directory = typeof runDirectory === 'function' ? runDirectory() : runDirectory;
      assert.ok(existsSync(`${directory}/journal.jsonl`));
      const records = readFileSync(`${directory}/journal.jsonl`, 'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(records.at(-1).event, 'write-intent');
      if (scenario === '429') return new Response('secret-password', { status: 429, headers: { 'Retry-After': '2' } });
      if (scenario === 'redirect') return new Response('', { status: 302 });
    }
    if (scenario === 'drop-create' && endpoint === '/k/v1/preview/app.json') throw Error('secret-password');
    let response;
    if (endpoint === '/k/v1/space.json') response = { id: '11', defaultThread: '22', isGuest: false, isPrivate: true, permissions: { createApp: 'ADMIN' }, name: 'Private Test', body: 'excluded private HTML', attachedApps: [{ appId: '90', threadId: '22' }, ...[...apps].filter(([, app]) => app.live).map(([appId]) => ({ appId, threadId: '22' }))] };
    else if (endpoint === '/k/v1/preview/app.json') {
      assert.deepEqual(Object.keys(body).sort(), ['name', 'space', 'thread']);
      assert.equal(body.space, 11); assert.equal(body.thread, 22);
      const id = String(firstAppId + apps.size);
      apps.set(id, { name: body.name, spaceId: String(body.space), threadId: String(body.thread), revision: 1, properties: structuredClone(system), layout: structuredClone(systemLayout), live: false });
      response = { app: scenario === 'existing-id' ? '90' : scenario === 'duplicate-id' ? '100' : id, revision: '1' };
    } else if (endpoint === '/k/v1/app.json') {
      const app = apps.get(body.id); assert.ok(app?.live);
      response = { appId: body.id, name: app.name, spaceId: app.spaceId, threadId: app.threadId };
    } else if (endpoint === '/k/v1/preview/app/settings.json') {
      const app = apps.get(body.app); assert.ok(app); assert.deepEqual(Object.keys(body).sort(), ['app', 'lang']);
      response = { name: app.name, revision: String(app.revision) };
    } else if (endpoint === '/k/v1/preview/app/deploy.json') {
      if (method === 'POST') { assert.equal(body.apps.length, 1); const app = apps.get(body.apps[0].app); assert.equal(body.apps[0].revision, String(app.revision)); app.live = true; response = {}; }
      else response = { apps: [{ app: body['apps[0]'], status: scenario === 'deploy-fail' ? 'FAIL' : scenario === 'poll-timeout' ? 'PROCESSING' : 'SUCCESS' }] };
    } else {
      const app = apps.get(body.app); assert.ok(app);
      assert.deepEqual(Object.keys(body).sort(), method === 'GET' ? endpoint.endsWith('/fields.json') ? ['app', 'lang'] : ['app'] : endpoint.endsWith('/fields.json') ? ['app', 'properties', 'revision'] : ['app', 'layout', 'revision']);
      if (method === 'GET') {
        if (!endpoint.includes('/preview/')) assert.ok(app.live);
        response = endpoint.endsWith('/fields.json') ? { properties: structuredClone(app.properties), revision: String(app.revision) } : { layout: structuredClone(app.layout), revision: String(app.revision) };
        if (!endpoint.includes('/preview/') && endpoint.endsWith('/fields.json')) {
          function defaults(fields) {
            for (const field of Object.values(fields)) {
              if (field.type === 'SUBTABLE') { defaults(field.fields); continue; }
              if (Object.hasOwn(field, 'required')) { field.noLabel = false; field.defaultValue = field.type === 'USER_SELECT' ? [] : ''; }
              if (field.type === 'SINGLE_LINE_TEXT') { field.maxLength = field.maxLength === undefined ? '' : String(field.maxLength); field.minLength = ''; field.expression = ''; field.hideExpression = false; }
              if (field.type === 'NUMBER') { field.expression = ''; field.digit = false; field.unit = ''; field.unitPosition = 'BEFORE'; }
              if (field.type === 'USER_SELECT') field.entities = [];
              if (['DATE', 'DATETIME'].includes(field.type)) { field.defaultNowValue = false; field.unique = false; }
              if (field.displayScale !== undefined) field.displayScale = String(field.displayScale);
              if (field.options) for (const option of Object.values(field.options)) option.index = String(option.index);
            }
          }
          defaults(response.properties);
        }
      } else {
        assert.equal(body.revision, String(app.revision));
        if (endpoint.endsWith('/fields.json')) { assert.equal(method, 'POST'); Object.assign(app.properties, structuredClone(body.properties)); }
        else { assert.equal(method, 'PUT'); app.layout = structuredClone(body.layout); }
        app.revision++;
        response = { revision: String(app.revision) };
      }
    }
    mutate(response, { endpoint, method, body, calls, apps });
    return new Response(JSON.stringify(response), { headers: { 'content-type': 'application/json' } });
  };
  return { fetch, calls, apps };
}
