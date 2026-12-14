import { existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseStrictJson } from '../strict-json.mjs';
import { atomic, readJson, secureDirectory } from './store.mjs';

const endpoints = Object.freeze({
  space: { method: 'GET', path: '/k/v1/space.json', keys: ['id'], required: ['id'] },
  metadata: { method: 'GET', path: '/k/v1/app.json', keys: ['id'], required: ['id'] },
  fields: { method: 'GET', path: '/k/v1/app/form/fields.json', keys: ['app', 'lang'], required: ['app'] },
  layout: { method: 'GET', path: '/k/v1/app/form/layout.json', keys: ['app'], required: ['app'] },
  records: { method: 'GET', path: '/k/v1/records.json', keys: ['app', 'query', 'fields', 'totalCount'], required: ['app'] },
  users: { method: 'GET', path: '/v1/users.json', keys: ['codes', 'offset', 'size'], required: ['codes'] },
  appPermissions: { method: 'GET', path: '/k/v1/app/acl.json', keys: ['app'], required: ['app'] },
  recordPermissions: { method: 'GET', path: '/k/v1/record/acl.json', keys: ['app'], required: ['app'] },
  fieldPermissions: { method: 'GET', path: '/k/v1/field/acl.json', keys: ['app'], required: ['app'] },
  spaceMembers: { method: 'GET', path: '/k/v1/space/members.json', keys: ['id'], required: ['id'] },
  bulk: { method: 'POST', path: '/k/v1/bulkRequest.json', keys: ['requests'] },
});
const entryEndpoints = Object.freeze({
  entryCreate: { method: 'POST', path: '/k/v1/preview/app.json', keys: ['name', 'space', 'thread'] },
  entryAddFields: { method: 'POST', path: '/k/v1/preview/app/form/fields.json', keys: ['app', 'properties', 'revision'] },
  entrySetLayout: { method: 'PUT', path: '/k/v1/preview/app/form/layout.json', keys: ['app', 'layout', 'revision'] },
  entryAppPermissions: { method: 'PUT', path: '/k/v1/preview/app/acl.json', keys: ['app', 'rights', 'revision'] },
  entryRecordPermissions: { method: 'PUT', path: '/k/v1/preview/record/acl.json', keys: ['app', 'rights', 'revision'] },
  entryFieldPermissions: { method: 'PUT', path: '/k/v1/preview/field/acl.json', keys: ['app', 'rights', 'revision'] },
  entryDeploy: { method: 'POST', path: '/k/v1/preview/app/deploy.json', keys: ['apps'] },
  entryDeployStatus: { method: 'GET', path: '/k/v1/preview/app/deploy.json', keys: ['apps'] },
  entryPreviewFields: { method: 'GET', path: '/k/v1/preview/app/form/fields.json', keys: ['app', 'lang'] },
  entryPreviewLayout: { method: 'GET', path: '/k/v1/preview/app/form/layout.json', keys: ['app'] },
  entryPreviewAppPermissions: { method: 'GET', path: '/k/v1/preview/app/acl.json', keys: ['app'] },
  entryPreviewRecordPermissions: { method: 'GET', path: '/k/v1/preview/record/acl.json', keys: ['app'] },
  entryPreviewFieldPermissions: { method: 'GET', path: '/k/v1/preview/field/acl.json', keys: ['app'] },
});
const queues = new Map();
const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
export class TransportFailure extends Error {
  constructor(code, { sent = false, httpStatus, response } = {}) {
    super(code); this.name = 'TransportFailure'; this.code = code; this.sent = sent;
    if (httpStatus !== undefined) this.httpStatus = httpStatus;
    if (response !== undefined) Object.defineProperty(this, 'response', { value: response, enumerable: false });
  }
}
const positiveId = (value) => typeof value === 'string' && /^[1-9][0-9]*$/.test(value) || typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const fail = (condition, code) => { if (!condition) throw new TransportFailure(code); };
function validateBody(endpoint, body) {
  fail(plain(body) && Object.keys(body).every((key) => endpoint.keys.includes(key)) && (endpoint.required ?? []).every((key) => Object.hasOwn(body, key)), 'invalid-endpoint-body');
  if (endpoint.path === '/k/v1/bulkRequest.json') {
    fail(Array.isArray(body.requests) && body.requests.length > 0 && body.requests.length <= 20, 'invalid-bulk-request');
    for (const request of body.requests) {
      fail(plain(request) && Object.keys(request).length === 3 && ['method', 'api', 'payload'].every((key) => Object.hasOwn(request, key)) && ['POST', 'PUT'].includes(request.method) && request.api === '/k/v1/records.json', 'unsupported-bulk-operation');
      fail(plain(request.payload) && Object.keys(request.payload).length === 2 && Object.hasOwn(request.payload, 'app') && Object.hasOwn(request.payload, 'records') && /^[1-9][0-9]*$/.test(String(request.payload.app)) && Array.isArray(request.payload.records) && request.payload.records.length > 0 && request.payload.records.length <= 100, 'invalid-bulk-payload');
    }
    fail(Buffer.byteLength(JSON.stringify(body)) <= 2 * 1024 * 1024, 'request-too-large');
  } else for (const [key, value] of Object.entries(body)) {
    if (['fields', 'codes'].includes(key)) {
      fail(Array.isArray(value) && value.length > 0 && value.length <= 100 && value.every((item) => typeof item === 'string' && item.length > 0 && item.length <= 128) && new Set(value).size === value.length, 'invalid-query-array');
    } else if (['id', 'app'].includes(key)) fail(positiveId(value), 'invalid-query-value');
    else if (key === 'query') fail(typeof value === 'string', 'invalid-query-value');
    else if (key === 'totalCount') fail(typeof value === 'boolean', 'invalid-query-value');
    else if (key === 'lang') fail(value === 'default', 'invalid-query-value');
    else if (key === 'offset') fail(Number.isSafeInteger(value) && value >= 0, 'invalid-query-value');
    else if (key === 'size') fail(Number.isSafeInteger(value) && value > 0 && value <= 100, 'invalid-query-value');
    else fail(false, 'invalid-query-value');
  }
}
function validateEntry(name, endpoint, body, entryApp, createSent) {
  fail(plain(body) && Object.keys(body).length === endpoint.keys.length && endpoint.keys.every((key) => Object.hasOwn(body, key)), 'invalid-endpoint-body');
  if (name === 'entryCreate') {
    fail(!createSent && body.name === '询价协作请求' && body.space === 17 && body.thread === 17, 'invalid-entry-scope');
    return;
  }
  fail(entryApp !== null, 'entry-app-unbound');
  if (name === 'entryDeploy' || name === 'entryDeployStatus') {
    fail(Array.isArray(body.apps) && body.apps.length === 1, 'invalid-entry-scope');
    const item = body.apps[0];
    if (name === 'entryDeploy') fail(plain(item) && Object.keys(item).length === 2 && positiveId(item.app) && String(item.app) === entryApp && positiveId(item.revision), 'invalid-entry-scope');
    else fail(positiveId(item) && String(item) === entryApp, 'invalid-entry-scope');
  } else {
    fail(positiveId(body.app) && String(body.app) === entryApp, 'invalid-entry-scope');
    if (Object.hasOwn(body, 'revision')) fail(positiveId(body.revision), 'invalid-entry-revision');
    if (Object.hasOwn(body, 'properties')) fail(plain(body.properties) && Object.keys(body.properties).length > 0, 'invalid-entry-body');
    if (Object.hasOwn(body, 'layout')) fail(Array.isArray(body.layout), 'invalid-entry-body');
    if (Object.hasOwn(body, 'rights')) fail(Array.isArray(body.rights), 'invalid-entry-body');
    if (Object.hasOwn(body, 'lang')) fail(body.lang === 'default', 'invalid-entry-body');
  }
  fail(Buffer.byteLength(JSON.stringify(body)) <= 2 * 1024 * 1024, 'request-too-large');
}
async function responseBytes(response) {
  const limit = 2 * 1024 * 1024;
  const length = response.headers?.get('content-length');
  if (length !== null && length !== undefined && /^[0-9]+$/.test(length) && BigInt(length) > BigInt(limit)) {
    await response.body?.cancel().catch(() => {}); throw new TransportFailure('response-too-large', { sent: true, httpStatus: response.status });
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader(), chunks = []; let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) { await reader.cancel().catch(() => {}); throw new TransportFailure('response-too-large', { sent: true, httpStatus: response.status }); }
      chunks.push(Buffer.from(chunk.value));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, size);
}
export function createTransport({ origin, username, password, stateRoot, clock = { now: Date.now, sleep: (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)) }, fetcher = globalThis.fetch, beforeWrite = async () => {}, profile, entryOrigin }) {
  let parsedOrigin;
  try { parsedOrigin = new URL(origin); } catch { throw new TransportFailure('invalid-origin'); }
  fail(typeof origin === 'string' && parsedOrigin.protocol === 'https:' && parsedOrigin.origin === origin && !parsedOrigin.username && !parsedOrigin.password && !parsedOrigin.port, 'invalid-origin');
  fail(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'tls-verification-required');
  fail(typeof username === 'string' && username.length > 0 && !username.includes(':') && typeof password === 'string' && password.length > 0, 'invalid-credentials');
  fail(typeof stateRoot === 'string' && typeof fetcher === 'function' && typeof clock.now === 'function' && typeof clock.sleep === 'function' && typeof beforeWrite === 'function', 'invalid-transport-options');
  fail(profile === undefined || profile === 'rfq-entry-configuration/0.2' && entryOrigin === origin, 'invalid-transport-profile');
  let root;
  try { root = secureDirectory(resolve(stateRoot)); } catch { throw new TransportFailure('invalid-state-root'); }
  const clockPath = join(root, 'request-clock.json');
  let allClosed = false, writesClosed = false, entryApp = null, createSent = false;
  const created = new WeakMap();
  const authorization = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
  async function request(name, body) {
    const isEntry = profile === 'rfq-entry-configuration/0.2' && Object.hasOwn(entryEndpoints, name);
    const endpoint = isEntry ? entryEndpoints[name] : Object.hasOwn(endpoints, name) ? endpoints[name] : null;
    fail(endpoint && !(profile === 'rfq-entry-configuration/0.2' && name === 'bulk'), 'unsupported-endpoint');
    fail(!allClosed && !(writesClosed && endpoint.method !== 'GET'), 'transport-stopped');
    try { if (isEntry) validateEntry(name, endpoint, body, entryApp, createSent); else validateBody(endpoint, body); } catch (error) {
      if (error instanceof TransportFailure) throw error;
      throw new TransportFailure('invalid-endpoint-body');
    }
    try {
      if (existsSync(clockPath)) fail(realpathSync(clockPath) === clockPath, 'request-clock-symlink');
      const persisted = existsSync(clockPath) ? readJson(clockPath) : null;
      fail(persisted === null || plain(persisted) && Object.keys(persisted).every((key) => ['laststart_ms', 'blocked_until_ms'].includes(key)) && Number.isSafeInteger(persisted.laststart_ms) && persisted.laststart_ms >= 0 && (persisted.blocked_until_ms === undefined || Number.isSafeInteger(persisted.blocked_until_ms) && persisted.blocked_until_ms >= 0), 'invalid-request-clock');
      for (;;) {
        const now = clock.now();
        fail(Number.isSafeInteger(now) && now >= 0, 'invalid-clock');
        fail(persisted?.blocked_until_ms === undefined || now >= persisted.blocked_until_ms, 'rate-limit-blocked');
        const remaining = persisted === null ? 0 : Math.max(0, persisted.laststart_ms + 1000 - now);
        if (!remaining) break;
        await clock.sleep(remaining);
      }
      if (endpoint.method !== 'GET') await beforeWrite();
      const started = clock.now(); fail(Number.isSafeInteger(started) && started >= 0, 'invalid-clock');
      atomic(clockPath, { laststart_ms: started });
    } catch (error) {
      if (error instanceof TransportFailure) throw error;
      throw new TransportFailure('request-preflight-failed');
    }
    const url = new URL(endpoint.path, origin), headers = { 'X-Cybozu-Authorization': authorization, Accept: 'application/json' };
    let requestBody;
    if (endpoint.method === 'GET') for (const [key, value] of Object.entries(body)) {
      if (Array.isArray(value)) value.forEach((item, index) => url.searchParams.set(`${key}[${index}]`, item));
      else url.searchParams.set(key, String(value));
    } else { headers['Content-Type'] = 'application/json'; requestBody = JSON.stringify(body); }
    if (name === 'entryCreate') createSent = true;
    const controller = new AbortController(); let timeout;
    try {
      const deadline = new Promise((_, reject) => { timeout = setTimeout(() => { controller.abort(); reject(new TransportFailure('request-timeout', { sent: true })); }, 30000); });
      const result = await Promise.race([deadline, (async () => {
        const response = await fetcher(url.toString(), { method: endpoint.method, headers, ...(requestBody === undefined ? {} : { body: requestBody }), redirect: 'error', signal: controller.signal });
        if (response.redirected || response.status >= 300 && response.status < 400) throw new TransportFailure('redirect-refused', { sent: true, httpStatus: response.status });
        if (response.status === 429) {
          allClosed = true;
          const now = clock.now(), retry = response.headers?.get('retry-after');
          const computedDelay = typeof retry === 'string' && /^[0-9]+$/.test(retry) ? Number(retry) * 1000 : typeof retry === 'string' ? Date.parse(retry) - now : 60000;
          const delay = Number.isNaN(computedDelay) ? 60000 : computedDelay;
          const blockedUntil = Number.isFinite(delay) ? Math.min(Number.MAX_SAFE_INTEGER, now + Math.max(1000, Math.ceil(delay))) : Number.MAX_SAFE_INTEGER;
          const persisted = readJson(clockPath);
          atomic(clockPath, { laststart_ms: persisted.laststart_ms, blocked_until_ms: blockedUntil });
        }
        const bytes = await responseBytes(response), parsed = parseStrictJson(bytes);
        if (!response.ok) {
          if (response.status === 429) allClosed = true;
          else if (response.status >= 400 && response.status < 500) writesClosed = true;
          else allClosed = true;
          throw new TransportFailure(response.status === 429 ? 'rate-limited' : 'http-failure', { sent: true, httpStatus: response.status, ...(!parsed.errors.length ? { response: parsed.value } : {}) });
        }
        if (parsed.errors.length || !plain(parsed.value)) throw new TransportFailure('invalid-json-response', { sent: true, httpStatus: response.status });
        return parsed.value;
      })()]);
      if (name === 'entryCreate' && Object.keys(result).length === 2 && positiveId(result.app) && positiveId(result.revision)) created.set(result, { app: result.app, revision: result.revision });
      return result;
    } catch (error) {
      if (!(error instanceof TransportFailure && error.code === 'http-failure' && error.httpStatus >= 400 && error.httpStatus < 500)) allClosed = true;
      if (error instanceof TransportFailure) throw error;
      throw new TransportFailure(error?.name === 'AbortError' ? 'request-timeout' : 'transport-failure', { sent: true });
    } finally { clearTimeout(timeout); }
  }
  function call(endpointName, body) {
    let captured;
    try { captured = structuredClone(body); } catch { return Promise.reject(new TransportFailure('invalid-endpoint-body')); }
    const result = (queues.get(root) ?? Promise.resolve()).then(() => request(endpointName, captured));
    const settled = result.catch(() => {});
    queues.set(root, settled);
    void settled.then(() => { if (queues.get(root) === settled) queues.delete(root); });
    return result;
  }
  if (profile === 'rfq-entry-configuration/0.2') call.bindEntryApp = (result) => {
    const saved = result && typeof result === 'object' ? created.get(result) : null;
    fail(entryApp === null && saved && Object.keys(result).length === 2 && result.app === saved.app && result.revision === saved.revision, 'invalid-created-app');
    entryApp = String(saved.app);
  };
  return call;
}
