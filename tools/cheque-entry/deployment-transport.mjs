import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { parseStrictJson } from '../strict-json.mjs';
import { atomic, readJson } from '../source-business/store.mjs';
import { digest, requireBusiness } from '../source-business/pure.mjs';
import { target } from './configuration.mjs';

const routes = Object.freeze({
  create: ['POST', '/k/v1/preview/app.json'],
  fields: ['POST', '/k/v1/preview/app/form/fields.json'],
  layout: ['PUT', '/k/v1/preview/app/form/layout.json'],
  appAcl: ['PUT', '/k/v1/preview/app/acl.json'],
  recordAcl: ['PUT', '/k/v1/preview/record/acl.json'],
  fieldAcl: ['PUT', '/k/v1/preview/field/acl.json'],
  upload: ['POST', '/k/v1/file.json'],
  customize: ['PUT', '/k/v1/preview/app/customize.json'],
  deploy: ['POST', '/k/v1/preview/app/deploy.json'],
});
const limit = 2 * 1024 * 1024;
const id = (value) => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
const validTime = (value) => Number.isSafeInteger(value) && value >= 0;
const plain = (value) => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

async function responseBytes(response) {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        requireBusiness(false, 'cheque-stage-response-too-large');
      }
      parts.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(parts, size);
}

export function createDeploymentWriter({ username, password, stateRoot, lock, fetcher = globalThis.fetch,
  clock = { now: Date.now, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }, log }) {
  requireBusiness(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'tls-verification-required');
  requireBusiness(typeof username === 'string' && username.length > 0 && !username.includes(':') && typeof password === 'string' && password.length > 0, 'cheque-stage-credentials');
  const authorization = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
  const clockPath = join(stateRoot, 'request-clock.json');
  let stopped = false;
  let newApp;
  let created = false;
  let uploaded = false;
  let deployed = false;
  const legacyApps = target.apps.map(({ app_id }) => app_id);

  async function write(operation, payload) {
    requireBusiness(!stopped && Object.hasOwn(routes, operation), 'cheque-stage-write-closed');
    lock.assertHeld();
    if (operation === 'create') {
      requireBusiness(!created && payload?.space === Number(target.space_id) && payload.thread === Number(target.thread_id), 'cheque-stage-create-scope');
      created = true;
    } else if (operation === 'upload') {
      requireBusiness(newApp && !uploaded && Buffer.isBuffer(payload) && payload.length > 0 && payload.length < limit, 'cheque-stage-upload');
      uploaded = true;
    } else if (operation === 'deploy') {
      requireBusiness(!deployed && newApp && Array.isArray(payload?.apps) && payload.apps.length === legacyApps.length + 1
        && payload.apps.every(({ revision }) => id(revision))
        && JSON.stringify(payload.apps.map(({ app }) => app)) === JSON.stringify([...legacyApps, newApp]), 'cheque-stage-deploy-scope');
      deployed = true;
    } else {
      requireBusiness(newApp && !deployed && id(payload?.revision) && (payload.app === newApp || operation === 'appAcl' && legacyApps.includes(payload.app)), 'cheque-stage-app-scope');
    }

    if (existsSync(clockPath)) requireBusiness(realpathSync(clockPath) === clockPath, 'request-clock-symlink');
    const prior = existsSync(clockPath) ? readJson(clockPath) : null;
    requireBusiness(prior === null || plain(prior) && validTime(prior.laststart_ms) &&
      Object.keys(prior).every((key) => ['laststart_ms', 'blocked_until_ms'].includes(key)) &&
      (prior.blocked_until_ms === undefined || validTime(prior.blocked_until_ms)), 'invalid-request-clock');
    for (;;) {
      const now = clock.now();
      requireBusiness(validTime(now), 'invalid-clock');
      requireBusiness(prior?.blocked_until_ms === undefined || now >= prior.blocked_until_ms, 'rate-limit-blocked');
      const remaining = (prior?.laststart_ms ?? -1000) + 1000 - now;
      if (remaining <= 0) break;
      await clock.sleep(remaining);
    }
    const multipart = operation === 'upload';
    const body = multipart ? new FormData() : JSON.stringify(payload);
    if (multipart) body.append('file', new Blob([payload], { type: 'text/javascript' }), 'entry.js');
    else requireBusiness(Buffer.byteLength(body) <= limit, 'cheque-stage-request-too-large');
    const intent = multipart ? { app: newApp, filename: 'entry.js', sha256: digest(payload), size: payload.length } : payload;
    log('intent', { operation, request: intent });
    lock.assertHeld();
    const started = clock.now();
    requireBusiness(validTime(started), 'invalid-clock');
    atomic(clockPath, { laststart_ms: started });
    lock.assertHeld();

    const [method, path] = routes[operation];
    try {
      const response = await fetcher(new URL(path, target.origin), {
        method, body, redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { 'X-Cybozu-Authorization': authorization, Accept: 'application/json', ...(multipart ? {} : { 'Content-Type': 'application/json' }) },
      });
      requireBusiness(!response.redirected && !(response.status >= 300 && response.status < 400), 'cheque-stage-redirect');
      if (response.status === 429) {
        const now = clock.now();
        requireBusiness(validTime(now), 'invalid-clock');
        const retry = response.headers.get('retry-after');
        const value = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry ? Date.parse(retry) - now : NaN;
        const delay = Number.isNaN(value) ? 60000 : Math.max(1000, value);
        atomic(clockPath, { laststart_ms: started, blocked_until_ms: Math.min(Number.MAX_SAFE_INTEGER, now + delay) });
        log('http-failure', { operation, status: response.status });
        void response.body?.cancel().catch(() => {});
        requireBusiness(false, 'rate-limited');
      }
      const parsed = parseStrictJson((await responseBytes(response)).toString('utf8'));
      if (!response.ok) {
        const code = parsed.value?.code;
        log('http-failure', { operation, status: response.status, ...(typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? { api_code: code } : {}) });
        requireBusiness(false, 'cheque-stage-http-failure');
      }
      requireBusiness(parsed.errors.length === 0 && plain(parsed.value), 'cheque-stage-invalid-response');
      const result = parsed.value;
      log('response', { operation, response: result });
      if (operation === 'create') {
        requireBusiness(Object.keys(result).length === 2 && id(result.app) && id(result.revision) && !legacyApps.includes(result.app), 'cheque-stage-create-response');
        newApp = result.app;
      }
      return result;
    } catch (error) {
      stopped = true;
      throw error;
    }
  }
  return write;
}
