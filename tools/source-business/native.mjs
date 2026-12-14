import { businessDate, decimal, formatted, digest, requireBusiness, uniqueValues } from './pure.mjs';

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const keyPattern = /^[A-Za-z0-9][A-Za-z0-9_.:#-]{0,63}$/;
const nativeId = (value) => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
function members(value, expected, code) {
  requireBusiness(object(value) && Object.keys(value).length === expected.length && expected.every((key) => Object.hasOwn(value, key)), code);
}
function leaf(field, value) {
  requireBusiness(['SINGLE_LINE_TEXT', 'MULTI_LINE_TEXT', 'NUMBER', 'DROP_DOWN', 'DATE', 'DATETIME', 'USER_SELECT'].includes(field.type), 'unsupported-field-type');
  if (field.type === 'USER_SELECT') {
    requireBusiness(Array.isArray(value) && value.every((code) => typeof code === 'string' && code.length > 0 && code.length <= 128), 'invalid-user-selection');
    uniqueValues(value, 'duplicate-user-selection');
    requireBusiness(!field.required || value.length > 0, 'required-field-empty');
    return [...value];
  }
  requireBusiness(typeof value === 'string', 'invalid-field-value');
  requireBusiness(!field.required || value.length > 0, 'required-field-empty');
  if (value === '') return '';
  switch (field.type) {
    case 'SINGLE_LINE_TEXT':
    case 'MULTI_LINE_TEXT':
      requireBusiness([...value].length <= (field.maxLength ?? (field.type === 'SINGLE_LINE_TEXT' ? 255 : 65535)), 'text-too-long');
      if (field.type === 'SINGLE_LINE_TEXT') requireBusiness(!/[\r\n]/.test(value), 'invalid-single-line-text');
      if (field.unique) requireBusiness([...value].length <= 64, 'unique-text-too-long');
      if (field.code === 'record_key' || field.code === 'line_key') requireBusiness(keyPattern.test(value), 'invalid-business-key');
      return value;
    case 'NUMBER': {
      const scale = field.displayScale ?? 0, amount = decimal(value, scale);
      if (field.minValue !== undefined) requireBusiness(amount >= decimal(field.minValue, scale), 'number-below-minimum');
      if (field.maxValue !== undefined) requireBusiness(amount <= decimal(field.maxValue, scale), 'number-above-maximum');
      return formatted(amount, scale);
    }
    case 'DROP_DOWN': requireBusiness(field.options.includes(value), 'unknown-choice'); return value;
    case 'DATE': return businessDate(value);
    case 'DATETIME': {
      requireBusiness(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/.test(value), 'invalid-datetime');
      businessDate(value.slice(0, 10));
      const parsed = new Date(value);
      requireBusiness(Number.isFinite(parsed.getTime()) && parsed.toISOString() === value.replace('Z', '.000Z'), 'invalid-datetime');
      return value;
    }
    default: requireBusiness(false, 'unsupported-field-type');
  }
}
function normalizedFields(fields, record, partial) {
  requireBusiness(object(record), 'invalid-logical-record');
  const codes = new Set(fields.map((field) => field.code));
  requireBusiness(Object.keys(record).every((code) => codes.has(code)), 'unknown-logical-field');
  const normalized = {};
  for (const field of fields) {
    if (partial && !Object.hasOwn(record, field.code)) continue;
    requireBusiness(Object.hasOwn(record, field.code) || !field.required, 'required-field-missing');
    const value = Object.hasOwn(record, field.code) ? record[field.code] : ['SUBTABLE', 'USER_SELECT'].includes(field.type) ? [] : '';
    if (field.type === 'SUBTABLE') {
      requireBusiness(Array.isArray(value) && value.length <= 1000, 'invalid-subtable');
      const rows = value.map((row) => normalizedFields(field.fields, row, false));
      requireBusiness(field.fields.some((child) => child.code === 'line_key' && child.required), 'missing-line-key-model');
      requireBusiness(rows.every((row) => keyPattern.test(row.line_key)), 'invalid-line-key');
      uniqueValues(rows.map((row) => row.line_key), 'duplicate-line-key');
      normalized[field.code] = rows;
    } else normalized[field.code] = leaf(field, value);
  }
  return normalized;
}
export function normalizeRecord(app, record, { partial = false } = {}) {
  const normalized = normalizedFields(app.fields, record, partial);
  requireBusiness(app.fields.some((field) => field.code === 'record_key' && field.required && field.unique && field.maxLength <= 64), 'invalid-record-key-model');
  return normalized;
}
export function encodeRecord(app, record, priorEntity = null) {
  const normalized = normalizeRecord(app, record, { partial: priorEntity !== null }), result = {};
  for (const field of app.fields) {
    if (!Object.hasOwn(normalized, field.code)) continue;
    const value = normalized[field.code];
    if (field.type === 'SUBTABLE') {
      const prior = priorEntity?.table_ids?.[field.code] ?? {};
      requireBusiness(object(prior), 'invalid-prior-table-ids');
      const priorIds = Object.values(prior);
      requireBusiness(priorIds.every(nativeId), 'invalid-prior-line-id');
      uniqueValues(priorIds, 'duplicate-prior-line-id');
      if (priorEntity !== null) {
        requireBusiness(Array.isArray(priorEntity.record?.[field.code]) && priorEntity.record[field.code].every((row) => Object.hasOwn(prior, row.line_key)), 'missing-prior-line-id');
      }
      result[field.code] = { value: value.map((row) => {
        const native = {};
        for (const child of field.fields) native[child.code] = { value: child.type === 'USER_SELECT' ? row[child.code].map((code) => ({ code })) : row[child.code] };
        const id = Object.hasOwn(prior, row.line_key) ? prior[row.line_key] : null;
        requireBusiness(id === null || nativeId(id), 'invalid-prior-line-id');
        return { ...(id === null ? {} : { id }), value: native };
      }) };
    } else result[field.code] = { value: field.type === 'USER_SELECT' ? value.map((code) => ({ code })) : value };
  }
  return result;
}
function decodeFields(fields, native, tableIds) {
  members(native, fields.map((field) => field.code), 'native-field-membership');
  const record = {};
  for (const field of fields) {
    const entry = native[field.code];
    members(entry, ['type', 'value'], 'invalid-native-field');
    requireBusiness(entry.type === field.type, 'native-type-mismatch');
    if (field.type === 'SUBTABLE') {
      requireBusiness(Array.isArray(entry.value) && entry.value.length <= 1000, 'invalid-native-subtable');
      const ids = {}, seen = [];
      record[field.code] = entry.value.map((row) => {
        members(row, ['id', 'value'], 'invalid-native-row');
        requireBusiness(nativeId(row.id), 'invalid-native-row-id');
        const value = decodeFields(field.fields, row.value, {});
        requireBusiness(keyPattern.test(value.line_key) && !Object.hasOwn(ids, value.line_key), 'duplicate-or-invalid-line-key');
        ids[value.line_key] = row.id; seen.push(row.id); return value;
      });
      uniqueValues(seen, 'duplicate-native-row-id'); tableIds[field.code] = ids;
    } else if (field.type === 'USER_SELECT') {
      requireBusiness(Array.isArray(entry.value), 'invalid-native-users');
      record[field.code] = entry.value.map((user) => {
        requireBusiness(object(user) && Object.hasOwn(user, 'code') && Object.keys(user).every((key) => ['code', 'name'].includes(key)) && (user.name === undefined || typeof user.name === 'string'), 'invalid-native-user');
        return user.code;
      });
    } else record[field.code] = entry.value === null && ['DATE', 'DATETIME', 'DROP_DOWN'].includes(field.type) ? '' : entry.value;
  }
  return record;
}
export function decodeRecord(app, nativeRecord) {
  members(nativeRecord, [...app.fields.map((field) => field.code), '$id', '$revision'], 'native-record-membership');
  const id = nativeRecord.$id, revision = nativeRecord.$revision;
  members(id, ['type', 'value'], 'invalid-native-id'); members(revision, ['type', 'value'], 'invalid-native-revision');
  requireBusiness(id.type === '__ID__' && nativeId(id.value), 'invalid-native-id');
  requireBusiness(revision.type === '__REVISION__' && nativeId(revision.value), 'invalid-native-revision');
  const raw = Object.fromEntries(app.fields.map((field) => [field.code, nativeRecord[field.code]])), table_ids = {};
  return { id: id.value, revision: revision.value, record: normalizeRecord(app, decodeFields(app.fields, raw, table_ids)), table_ids };
}
export async function readRole(client, app, appId) {
  requireBusiness(nativeId(String(appId)), 'invalid-app-id');
  const fields = [...app.fields.map((field) => field.code), '$id', '$revision'], entities = [], pages = [], keys = new Set();
  let total = null, last = 0n;
  for (let offset = 0; ; offset += 100) {
    const response = await client('records', { app: String(appId), query: `order by $id asc limit 100 offset ${offset}`, fields, totalCount: true });
    members(response, ['records', 'totalCount'], 'invalid-records-response');
    requireBusiness(Array.isArray(response.records) && typeof response.totalCount === 'string' && /^(0|[1-9][0-9]*)$/.test(response.totalCount), 'invalid-query-count');
    const count = Number(response.totalCount);
    requireBusiness(Number.isSafeInteger(count) && count <= 1000, 'query-record-limit');
    if (total === null) total = count;
    requireBusiness(total === count, 'query-total-count-drift');
    requireBusiness(response.records.length === Math.min(100, total - offset), 'incomplete-query-page');
    const decoded = response.records.map((row) => decodeRecord(app, row));
    for (const entity of decoded) {
      requireBusiness(BigInt(entity.id) > last, 'query-row-order-or-identity'); last = BigInt(entity.id);
      requireBusiness(!keys.has(entity.record.record_key), 'duplicate-business-key'); keys.add(entity.record.record_key); entities.push(entity);
    }
    pages.push({ offset, count: decoded.length, first_id: decoded[0]?.id ?? null, last_id: decoded.at(-1)?.id ?? null });
    if (entities.length === total) break;
  }
  return { entities, manifest: { role: app.id, query_id: 'all-business-records-v1', parameters: { app: String(appId) }, fields, page_size: 100, pages, total_count: total, complete: true, result_sha256: digest(entities) } };
}
