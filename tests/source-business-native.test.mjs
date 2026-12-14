import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeRecord, encodeRecord, decodeRecord, readRole } from '../tools/source-business/native.mjs';
import { createTransport, TransportFailure } from '../tools/source-business/transport.mjs';
import { keyField, lineField, textField, numberField, choiceField, tableField, digest } from '../tools/source-business/pure.mjs';

const app = { id: 'examples', fields: [keyField(), textField('title', 'Title', { required: true, maxLength: 6 }), numberField('amount', 'Amount', 2, { required: true, minValue: '-100', maxValue: '100' }), numberField('count', 'Count', 0, { minValue: '0', maxValue: '9' }), choiceField('status', 'Status', ['draft', 'done']), { code: 'date', type: 'DATE' }, { code: 'time', type: 'DATETIME' }, { code: 'users', type: 'USER_SELECT' }, tableField('lines', 'Lines', [lineField(), numberField('quantity', 'Quantity', 3, { required: true })])] };
const logical = (key = 'sample') => ({ record_key: key, title: 'test', amount: '1.2', status: 'draft', lines: [{ line_key: 'a', quantity: '2' }, { line_key: 'b', quantity: '3' }] });
function native(record = logical(), id = '1', revision = '1') {
  const normalized = normalizeRecord(app, record);
  const fields = (spec, values) => Object.fromEntries(spec.map((field) => [field.code, { type: field.type, value: field.type === 'SUBTABLE' ? values[field.code].map((row, index) => ({ id: String(10 + index), value: fields(field.fields, row) })) : field.type === 'USER_SELECT' ? values[field.code].map((code) => ({ code, name: 'Synthetic' })) : values[field.code] }]));
  return { ...fields(app.fields, normalized), $id: { type: '__ID__', value: id }, $revision: { type: '__REVISION__', value: revision } };
}
const rejects = (work, code) => assert.throws(work, (error) => error.code === code);
const rejectsAsync = (work, code) => assert.rejects(work, (error) => error.code === code);

test('logical values are closed and full records fill optional defaults with exact decimal precision', () => {
  const record = normalizeRecord(app, logical());
  assert.equal(record.amount, '1.20'); assert.equal(record.lines[0].quantity, '2.000');
  assert.deepEqual({ count: record.count, date: record.date, time: record.time, users: record.users }, { count: '', date: '', time: '', users: [] });
  assert.deepEqual(normalizeRecord(app, { amount: '-0.00' }, { partial: true }), { amount: '0.00' });
  const noLines = logical(); delete noLines.lines;
  assert.deepEqual(normalizeRecord(app, noLines).lines, []);
});

test('logical boundary refuses unknown fields, missing or empty required fields, precision, ranges and choices', () => {
  rejects(() => normalizeRecord(app, { ...logical(), extra: 'x' }), 'unknown-logical-field');
  const missing = logical(); delete missing.title;
  rejects(() => normalizeRecord(app, missing), 'required-field-missing');
  for (const value of ['', null, 12]) rejects(() => normalizeRecord(app, { ...logical(), title: value }), value === '' ? 'required-field-empty' : 'invalid-field-value');
  rejects(() => normalizeRecord(app, { ...logical(), title: '1234567' }), 'text-too-long');
  rejects(() => normalizeRecord(app, { ...logical(), amount: '1.001' }), 'decimal-scale-or-range');
  rejects(() => normalizeRecord(app, { ...logical(), amount: '1e0' }), 'invalid-decimal');
  rejects(() => normalizeRecord(app, { ...logical(), amount: '100.01' }), 'number-above-maximum');
  rejects(() => normalizeRecord(app, { ...logical(), count: '1.5' }), 'decimal-scale-or-range');
  rejects(() => normalizeRecord(app, { ...logical(), count: '-1' }), 'number-below-minimum');
  rejects(() => normalizeRecord(app, { ...logical(), status: 'other' }), 'unknown-choice');
  rejects(() => normalizeRecord(app, { ...logical(), record_key: 'a'.repeat(65) }), 'text-too-long');
  rejects(() => normalizeRecord(app, { ...logical(), date: '2026-02-29' }), 'invalid-business-date');
  rejects(() => normalizeRecord(app, { ...logical(), time: '2026-01-01T25:00:00Z' }), 'invalid-datetime');
  rejects(() => normalizeRecord(app, { ...logical(), users: ['same', 'same'] }), 'duplicate-user-selection');
  rejects(() => normalizeRecord(app, { ...logical(), lines: [{ line_key: 'a', quantity: '1' }, { line_key: 'a', quantity: '2' }] }), 'duplicate-line-key');
  rejects(() => normalizeRecord(app, { ...logical(), lines: [{ line_key: 'a', quantity: '1', hidden: 'x' }] }), 'unknown-logical-field');
});

test('native round trip validates exact field membership, types and stable subtable identities', () => {
  const input = native({ ...logical(), users: ['synthetic-user'], date: '2024-02-29', time: '2026-01-01T01:02:03Z' });
  const entity = decodeRecord(app, input);
  assert.equal(entity.record.amount, '1.20'); assert.deepEqual(entity.record.users, ['synthetic-user']);
  assert.deepEqual(entity.table_ids, { lines: { a: '10', b: '11' } });
  const patch = { lines: [{ line_key: 'b', quantity: '4' }, { line_key: 'a', quantity: '5' }, { line_key: 'c', quantity: '6' }] };
  const encoded = encodeRecord(app, patch, entity);
  assert.deepEqual(Object.keys(encoded), ['lines']);
  assert.deepEqual(encoded.lines.value.map((row) => row.id), ['11', '10', undefined]);
  assert.equal(encoded.lines.value[0].value.quantity.value, '4.000');
  assert.equal(encodeRecord(app, logical()).lines.value[0].id, undefined);
  const optionalEmpty = native(); optionalEmpty.date.value = null; optionalEmpty.time.value = null;
  assert.equal(decodeRecord(app, optionalEmpty).record.date, '');
  const variants = [
    [(row) => { row.extra = { type: 'SINGLE_LINE_TEXT', value: '' }; }, 'native-record-membership'],
    [(row) => { delete row.title; }, 'native-record-membership'],
    [(row) => { row.amount.type = 'SINGLE_LINE_TEXT'; }, 'native-type-mismatch'],
    [(row) => { row.amount.value = '1.001'; }, 'decimal-scale-or-range'],
    [(row) => { row.amount.value = 1; }, 'invalid-field-value'],
    [(row) => { row.$id.value = '0'; }, 'invalid-native-id'],
    [(row) => { row.$revision.type = 'NUMBER'; }, 'invalid-native-revision'],
    [(row) => { row.lines.value[0].id = '0'; }, 'invalid-native-row-id'],
    [(row) => { row.lines.value[1].id = '10'; }, 'duplicate-native-row-id'],
    [(row) => { row.lines.value[1].value.line_key.value = 'a'; }, 'duplicate-or-invalid-line-key'],
  ];
  for (const [mutate, code] of variants) { const row = structuredClone(input); mutate(row); rejects(() => decodeRecord(app, row), code); }
});

test('complete query uses bounded deterministic pages and hashes the decoded identities', async () => {
  const calls = [], rows = Array.from({ length: 101 }, (_, index) => native(logical(`key${index}`), String(index + 1)));
  const result = await readRole(async (name, body) => { calls.push({ name, body }); const offset = calls.length === 1 ? 0 : 100; return { records: rows.slice(offset, offset + 100), totalCount: '101' }; }, app, '123');
  assert.equal(result.entities.length, 101); assert.equal(result.manifest.complete, true);
  assert.deepEqual(calls.map((call) => call.body.query), ['order by $id asc limit 100 offset 0', 'order by $id asc limit 100 offset 100']);
  assert.ok(calls.every((call) => call.name === 'records' && call.body.app === '123' && call.body.totalCount === true));
  assert.deepEqual(calls[0].body.fields, [...app.fields.map((field) => field.code), '$id', '$revision']);
  assert.deepEqual(result.manifest.pages, [{ offset: 0, count: 100, first_id: '1', last_id: '100' }, { offset: 100, count: 1, first_id: '101', last_id: '101' }]);
  assert.equal(result.manifest.result_sha256, digest(result.entities));
  const exact = await readRole(async () => ({ records: rows.slice(0, 100), totalCount: '100' }), app, '123');
  assert.equal(exact.manifest.pages.length, 1);
  const empty = await readRole(async () => ({ records: [], totalCount: '0' }), app, '123');
  assert.deepEqual(empty.manifest.pages, [{ offset: 0, count: 0, first_id: null, last_id: null }]);
});

test('query refuses incomplete pages, count drift, overflow, duplicate identities and business keys', async () => {
  await rejectsAsync(() => readRole(async () => ({ records: [], totalCount: '1001' }), app, '1'), 'query-record-limit');
  await rejectsAsync(() => readRole(async () => ({ records: [native()], totalCount: '2' }), app, '1'), 'incomplete-query-page');
  await rejectsAsync(() => readRole(async () => ({ records: [], totalCount: 0 }), app, '1'), 'invalid-query-count');
  await rejectsAsync(() => readRole(async () => ({ records: [], totalCount: '0', next: true }), app, '1'), 'invalid-records-response');
  await rejectsAsync(() => readRole(async () => ({ records: [native(logical('a'), '2'), native(logical('b'), '2')], totalCount: '2' }), app, '1'), 'query-row-order-or-identity');
  await rejectsAsync(() => readRole(async () => ({ records: [native(logical('a'), '2'), native(logical('b'), '1')], totalCount: '2' }), app, '1'), 'query-row-order-or-identity');
  await rejectsAsync(() => readRole(async () => ({ records: [native(logical('a'), '1'), native(logical('a'), '2')], totalCount: '2' }), app, '1'), 'duplicate-business-key');
  let page = 0;
  await rejectsAsync(() => readRole(async () => ({ records: page++ ? [native(logical('last'), '101')] : Array.from({ length: 100 }, (_, index) => native(logical(`key${index}`), String(index + 1))), totalCount: page === 1 ? '101' : '102' }), app, '1'), 'query-total-count-drift');
});

function harness(t, fetcher, extra = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'source-native-'))); t.after(() => rmSync(root, { recursive: true, force: true }));
  let now = 10000; const waits = [], clock = { now: () => now, sleep: async (ms) => { assert.ok(ms >= 0); waits.push(ms); now += ms; } };
  const options = { origin: 'https://synthetic.cybozu.com', username: 'synthetic-user', password: 'synthetic-password', stateRoot: root, clock, fetcher, ...extra };
  return { root, waits, clock, options, client: createTransport(options), advance: (ms) => { now += ms; } };
}
const response = (value = {}, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers });
const bulk = { requests: [{ method: 'POST', api: '/k/v1/records.json', payload: { app: '1', records: [{ record_key: { value: 'synthetic' } }] } }] };

test('transport shares a serial read/write rate and persisted starts, encodes GET arrays and calls write hook', async (t) => {
  const starts = [], calls = [], events = []; let h;
  h = harness(t, async (url, options) => { starts.push(h.clock.now()); calls.push({ url, options }); events.push('fetch'); return response(); }, { beforeWrite: async () => { events.push('hook'); } });
  await Promise.all([h.client('records', { app: '1', query: 'order by $id asc limit 100 offset 0', fields: ['record_key', '$id'], totalCount: true }), h.client('bulk', bulk), h.client('users', { codes: ['synthetic-user'] })]);
  assert.deepEqual(starts, [10000, 11000, 12000]); assert.deepEqual(h.waits, [1000, 1000]);
  assert.deepEqual(events, ['fetch', 'hook', 'fetch', 'fetch']);
  assert.equal(new URL(calls[0].url).searchParams.get('fields[1]'), '$id');
  assert.equal(new URL(calls[0].url).searchParams.get('totalCount'), 'true');
  assert.equal(new URL(calls[2].url).searchParams.get('codes[0]'), 'synthetic-user');
  assert.equal(calls[0].options.redirect, 'error'); assert.ok(calls[0].options.signal instanceof AbortSignal);
  assert.equal(calls[0].options.headers['X-Cybozu-Authorization'], Buffer.from('synthetic-user:synthetic-password').toString('base64'));
  const fresh = createTransport(h.options); await fresh('metadata', { id: '1' }); assert.equal(starts.at(-1), 13000);
  assert.deepEqual(JSON.parse(readFileSync(join(h.root, 'request-clock.json'), 'utf8')), { laststart_ms: 13000 });
});

test('rate limiter uses one remaining-time reading across the interval boundary', async (t) => {
  let h; h = harness(t, async () => response()); await h.client('space', { id: '1' });
  const times = [10999, 11000, 11000]; h.options.clock = { now: () => times.shift() ?? 11000, sleep: async (ms) => { assert.equal(ms, 1); } };
  await createTransport(h.options)('space', { id: '1' });
});

test('429 poisons the queue without retries and persists Retry-After for fresh clients', async (t) => {
  let count = 0; const h = harness(t, async () => { count++; return response({ code: 'LIMIT' }, 429, { 'Retry-After': '5' }); });
  const outcomes = await Promise.allSettled([h.client('space', { id: '1' }), h.client('space', { id: '1' })]);
  assert.equal(outcomes[0].reason.code, 'rate-limited'); assert.equal(outcomes[0].reason.httpStatus, 429); assert.equal(outcomes[0].reason.sent, true);
  assert.equal(outcomes[1].reason.code, 'transport-stopped'); assert.equal(count, 1);
  assert.equal(JSON.parse(readFileSync(join(h.root, 'request-clock.json'), 'utf8')).blocked_until_ms, 15000);
  await rejectsAsync(() => createTransport(h.options)('space', { id: '1' }), 'rate-limit-blocked'); assert.equal(count, 1);
  h.advance(5000); await rejectsAsync(() => createTransport(h.options)('space', { id: '1' }), 'rate-limited'); assert.equal(count, 2);
});

test('terminal 400 closes writes while allowing complete readback and keeps error body out of messages', async (t) => {
  let count = 0; const h = harness(t, async () => ++count === 1 ? response({ detail: 'synthetic-password' }, 400) : response({ records: [], totalCount: '0' }));
  let failure; try { await h.client('bulk', bulk); } catch (error) { failure = error; }
  assert.ok(failure instanceof TransportFailure); assert.equal(failure.code, 'http-failure'); assert.equal(failure.sent, true);
  assert.equal(failure.response.detail, 'synthetic-password'); assert.ok(!String(failure).includes('synthetic-password')); assert.ok(!JSON.stringify(failure).includes('synthetic-password'));
  await rejectsAsync(() => h.client('bulk', bulk), 'transport-stopped');
  assert.deepEqual(await h.client('records', { app: '1', totalCount: true }), { records: [], totalCount: '0' }); assert.equal(count, 2);
});

test('network failure, timeout, redirect and malformed success stop all subsequent calls', async (t) => {
  for (const [fetcher, code] of [
    [async () => { throw new Error('synthetic-password'); }, 'transport-failure'],
    [async () => { throw Object.assign(new Error('synthetic-password'), { name: 'AbortError' }); }, 'request-timeout'],
    [async () => response({}, 302), 'redirect-refused'],
    [async () => new Response('{"duplicate":1,"duplicate":2}'), 'invalid-json-response'],
    [async () => new Response(new Uint8Array([0xff])), 'invalid-json-response'],
    [async () => response([]), 'invalid-json-response'],
  ]) {
    let calls = 0; const h = harness(t, async (...args) => { calls++; return fetcher(...args); });
    await assert.rejects(() => h.client('space', { id: '1' }), (error) => error.code === code && error.sent === true && !String(error).includes('synthetic-password'));
    await rejectsAsync(() => h.client('space', { id: '1' }), 'transport-stopped'); assert.equal(calls, 1);
  }
});

test('transport bounds response bytes using streaming size as well as Content-Length', async (t) => {
  for (const fetcher of [async () => new Response('x'.repeat(2 * 1024 * 1024 + 1)), async () => response({}, 200, { 'Content-Length': String(2 * 1024 * 1024 + 1) })]) {
    const h = harness(t, fetcher); await rejectsAsync(() => h.client('space', { id: '1' }), 'response-too-large');
    await rejectsAsync(() => h.client('space', { id: '1' }), 'transport-stopped');
  }
});

test('fixed endpoint and bulk boundary rejects unsupported targets before sending', async (t) => {
  let calls = 0; const h = harness(t, async () => { calls++; return response(); });
  await rejectsAsync(() => h.client('/k/v1/record.json', {}), 'unsupported-endpoint');
  await rejectsAsync(() => h.client('records', { app: '1', url: 'https://example.com' }), 'invalid-endpoint-body');
  await rejectsAsync(() => h.client('records', { app: '1', fields: [1] }), 'invalid-query-array');
  await rejectsAsync(() => h.client('bulk', { requests: [{ method: 'DELETE', api: '/k/v1/records.json', payload: { app: '1', records: [{}] } }] }), 'unsupported-bulk-operation');
  await rejectsAsync(() => h.client('bulk', { requests: [{ method: 'POST', api: 'https://example.com', payload: { app: '1', records: [{}] } }] }), 'unsupported-bulk-operation');
  await rejectsAsync(() => h.client('bulk', { requests: Array.from({ length: 21 }, () => bulk.requests[0]) }), 'invalid-bulk-request');
  await rejectsAsync(() => h.client('bulk', { requests: [{ ...bulk.requests[0], payload: { app: '1', records: Array.from({ length: 101 }, () => ({})) } }] }), 'invalid-bulk-payload');
  rejects(() => createTransport({ ...h.options, origin: 'http://synthetic.cybozu.com' }), 'invalid-origin');
  rejects(() => createTransport({ ...h.options, origin: 'https://synthetic.cybozu.com/path' }), 'invalid-origin');
  assert.equal(calls, 0);
  await h.client('space', { id: '1' }); assert.equal(calls, 1);
});

test('a refused write hook is definitely unsent and allows subsequent reads', async (t) => {
  let calls = 0; const h = harness(t, async () => { calls++; return response(); }, { beforeWrite: async () => { throw new Error('synthetic-password'); } });
  await assert.rejects(() => h.client('bulk', bulk), (error) => error.code === 'request-preflight-failed' && error.sent === false && !String(error).includes('synthetic-password'));
  assert.equal(calls, 0); await h.client('space', { id: '1' }); assert.equal(calls, 1);
});


test('the real thirty-second transport deadline aborts the request once without retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let announce, signal, calls = 0;
  const started = new Promise((resolve) => { announce = resolve; });
  const h = harness(t, async (_url, options) => { calls++; signal = options.signal; announce(); return new Promise(() => {}); });
  const pending = h.client('space', { id: '1' });
  const rejection = rejectsAsync(() => pending, 'request-timeout');
  await started;
  t.mock.timers.tick(29999); assert.equal(signal.aborted, false);
  t.mock.timers.tick(1); await rejection; assert.equal(signal.aborted, true);
  await rejectsAsync(() => h.client('space', { id: '1' }), 'transport-stopped'); assert.equal(calls, 1);
});


test('multiple client instances for one state directory still share one serial limiter', async (t) => {
  let h; const starts = [];
  h = harness(t, async () => { starts.push(h.clock.now()); await Promise.resolve(); return response(); });
  const second = createTransport(h.options);
  await Promise.all([h.client('space', { id: '1' }), second('space', { id: '1' }), h.client('space', { id: '1' })]);
  assert.deepEqual(starts, [10000, 11000, 12000]);
});

test('HTTP date Retry-After is honored and malformed headers use a bounded conservative delay', async (t) => {
  for (const [header, expected] of [['Thu, 01 Jan 1970 00:00:20 GMT', 20000], ['invalid-date', 70000]]) {
    const h = harness(t, async () => response({}, 429, { 'Retry-After': header }));
    await rejectsAsync(() => h.client('space', { id: '1' }), 'rate-limited');
    assert.equal(JSON.parse(readFileSync(join(h.root, 'request-clock.json'), 'utf8')).blocked_until_ms, expected);
  }
});


test('binding-shaped metadata and configuration calls use exact fixed endpoint parameters', async (t) => {
  const urls = [];
  const h = harness(t, async (url) => { urls.push(url); return response(); });
  await h.client('space', { id: '8' });
  await h.client('metadata', { id: '123' });
  await h.client('fields', { app: '123', lang: 'default' });
  await h.client('layout', { app: '123' });
  assert.deepEqual(urls, [
    'https://synthetic.cybozu.com/k/v1/space.json?id=8',
    'https://synthetic.cybozu.com/k/v1/app.json?id=123',
    'https://synthetic.cybozu.com/k/v1/app/form/fields.json?app=123&lang=default',
    'https://synthetic.cybozu.com/k/v1/app/form/layout.json?app=123',
  ]);
});

test('fixed read endpoints refuse missing identifiers and incorrectly typed API parameters before fetching', async (t) => {
  let calls = 0;
  const h = harness(t, async () => { calls++; return response(); });
  for (const name of ['space', 'metadata', 'fields', 'layout', 'records', 'users']) {
    await rejectsAsync(() => h.client(name, {}), 'invalid-endpoint-body');
  }
  await rejectsAsync(() => h.client('metadata', { app: '123' }), 'invalid-endpoint-body');
  for (const [name, body] of [
    ['space', { id: '0' }], ['metadata', { id: '-1' }], ['metadata', { id: true }],
    ['fields', { app: '' }], ['fields', { app: '123', lang: false }], ['layout', { app: 1.5 }],
    ['records', { app: '123', query: false }], ['records', { app: '123', totalCount: 'true' }],
    ['users', { codes: ['synthetic-user'], offset: '-1' }], ['users', { codes: ['synthetic-user'], size: 0 }],
  ]) await rejectsAsync(() => h.client(name, body), 'invalid-query-value');
  for (const [name, body] of [
    ['users', { codes: 'synthetic-user' }], ['users', { codes: [] }],
    ['users', { codes: ['synthetic-user', 'synthetic-user'] }], ['records', { app: '123', fields: [false] }],
  ]) await rejectsAsync(() => h.client(name, body), 'invalid-query-array');
  assert.equal(calls, 0);
});
