import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import { schemaDiagnostics } from './strict-json.mjs';

const schema = JSON.parse(readFileSync(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/inventory-payload.schema.json', import.meta.url), 'utf8'));
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
const ordered = (value, fields) => Object.fromEntries(fields.map((field) => [field, value[field]]));
const lineFields = ['line_id', 'product_id', 'product_code_snap', 'product_name_snap', 'unit_snap', 'lot_code', 'lot_key', 'qty'];
function validDate(value) {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function wellFormedStrings(value) {
  if (typeof value === 'string') return value.isWellFormed();
  if (Array.isArray(value)) return value.every(wellFormedStrings);
  return value === null || typeof value !== 'object' || Object.values(value).every(wellFormedStrings);
}

export function canonicalizeInventoryPayload(payload) {
  const invalid = (errors) => ({ errors, canonical: null, sha256: null });
  if (!validate(payload)) return invalid(schemaDiagnostics(validate.errors));
  const errors = [];
  if (!wellFormedStrings(payload)) errors.push('/: payload-unicode constraint failed.');
  if (!validDate(payload.business_date) || !validDate(payload.source.business_date)) errors.push('/: payload-calendar-date constraint failed.');
  const timestamp = new Date(payload.confirmed_at);
  if (!Number.isFinite(timestamp.getTime()) || timestamp.toISOString().replace('.000Z', 'Z') !== payload.confirmed_at) errors.push('/confirmed_at: payload-utc-time constraint failed.');
  if (payload.action === 'post' && payload.business_date !== payload.source.business_date) errors.push('/business_date: payload-post-date constraint failed.');
  if (payload.action === 'reverse' && payload.original_posting_key !== JSON.stringify([payload.source_type, payload.source_id, 'post'])) errors.push('/original_posting_key: payload-original-post-key constraint failed.');
  const ids = new Set();
  const lots = new Set();
  for (const [index, line] of payload.source.lines.entries()) {
    const path = `/source/lines/${index}`;
    if (ids.has(line.line_id)) errors.push(`${path}: payload-line-identity constraint failed.`);
    ids.add(line.line_id);
    const [whole, fraction = ''] = line.qty.split('.');
    const quantity = BigInt(whole + fraction.padEnd(3, '0'));
    if (quantity <= 0n || quantity > 999999999999n) errors.push(`${path}/qty: payload-positive-quantity constraint failed.`);
    if (line.lot_key !== createHash('sha256').update(JSON.stringify(['main', line.product_id, line.lot_code]), 'utf8').digest('hex')) errors.push(`${path}/lot_key: payload-lot-identity constraint failed.`);
    lots.add(line.lot_key);
  }
  if (lots.size > 10) errors.push('/source/lines: payload-lot-limit constraint failed.');
  if (errors.length) return invalid(errors);
  const sourceFields = ['business_date', 'maker', 'note', ...(payload.source_type === 'receipt' ? ['po_id', 'po_no_snap'] : ['recipient', 'purpose'])];
  const fields = [...lineFields, ...(payload.source_type === 'receipt' ? ['po_line_id', 'supplier_lot_label'] : [])];
  const source = { ...ordered(payload.source, sourceFields), lines: [...payload.source.lines].sort((left, right) => left.line_id < right.line_id ? -1 : left.line_id > right.line_id ? 1 : 0).map((line) => ordered(line, fields)) };
  const canonical = JSON.stringify({ ...ordered(payload, ['schema_version', 'source_type', 'source_id', 'source_no', 'action', 'business_date', 'confirmed_at', 'actor', 'reason', 'original_posting_key']), source });
  return { errors: [], canonical, sha256: createHash('sha256').update(canonical, 'utf8').digest('hex') };
}
