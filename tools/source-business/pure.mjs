import { createHash } from 'node:crypto';

export class BusinessRefusal extends Error {
  constructor(code) { super(code); this.code = code; }
}
export function requireBusiness(condition, code) { if (!condition) throw new BusinessRefusal(code); }
export function decide(work) {
  try { return { kind: 'planned', changes: work() }; }
  catch (error) { if (error instanceof BusinessRefusal) return { kind: 'refused', code: error.code, changes: [] }; throw error; }
}
export function canonical(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') { requireBusiness(Number.isFinite(value), 'non-json-number'); return JSON.stringify(value); }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  requireBusiness(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype, 'non-json-value');
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}
export const digest = (value) => createHash('sha256').update(Buffer.isBuffer(value) ? value : canonical(value)).digest('hex');
export function decimal(value, scale) {
  requireBusiness(typeof value === 'string' && /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value), 'invalid-decimal');
  const negative = value.startsWith('-'), unsigned = negative ? value.slice(1) : value;
  const [whole, fraction = ''] = unsigned.split('.');
  requireBusiness(fraction.length <= scale && whole.length <= 12, 'decimal-scale-or-range');
  return BigInt(`${whole}${fraction.padEnd(scale, '0')}`) * (negative ? -1n : 1n);
}
export function formatted(value, scale) {
  requireBusiness(typeof value === 'bigint', 'integer-minor-units-required');
  const negative = value < 0n, raw = (negative ? -value : value).toString().padStart(scale + 1, '0');
  return `${negative ? '-' : ''}${scale ? `${raw.slice(0, -scale)}.${raw.slice(-scale)}` : raw}`;
}
export const normalizedDecimal = (value, scale) => formatted(decimal(value, scale), scale);
export function businessDate(value) {
  requireBusiness(typeof value === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value), 'invalid-business-date');
  const date = new Date(`${value}T00:00:00.000Z`);
  requireBusiness(Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value && value >= '1900-01-01' && value <= '2200-12-31', 'invalid-business-date');
  return value;
}
export function addMonths(value, months) {
  businessDate(value); requireBusiness(Number.isSafeInteger(months) && months >= 0 && months <= 1200, 'invalid-month-offset');
  const [year, month, day] = value.split('-').map(Number), end = new Date(Date.UTC(year, month - 1 + months + 1, 0));
  const result = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), Math.min(day, end.getUTCDate()))).toISOString().slice(0, 10);
  return businessDate(result);
}
export function facts(context, role) { requireBusiness(Array.isArray(context[role]), 'missing-context-role'); return context[role]; }
export function uniqueFact(context, role, key) {
  const found = facts(context, role).filter((entity) => entity.record.record_key === key);
  requireBusiness(found.length === 1, found.length ? 'ambiguous-business-key' : 'missing-business-key');
  return found[0];
}
export function uniqueValues(items, code = 'duplicate-business-identity') { requireBusiness(new Set(items).size === items.length, code); }
export function update(role, entity, record) { return { kind: 'update', role, id: entity.id, revision: entity.revision, key: entity.record.record_key, record: structuredClone(record) }; }
export function create(role, record) { return { kind: 'create', role, key: record.record_key, record: structuredClone(record) }; }
export const closedObject = (properties, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, properties, required });
export const keySchema = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:#-]{0,63}$' };
export const decimalSchema = (scale, signed = false) => ({ type: 'string', pattern: `^${signed ? '-?' : ''}(0|[1-9][0-9]{0,11})${scale ? `\\.[0-9]{${scale}}` : ''}$`, ...(signed ? { not: { const: `-0${scale ? `.${'0'.repeat(scale)}` : ''}` } } : {}) });
export const textField = (code, label, options = {}) => ({ code, label, type: 'SINGLE_LINE_TEXT', maxLength: 255, ...options });
export const keyField = () => textField('record_key', '业务编号', { required: true, unique: true, maxLength: 64 });
export const lineField = () => textField('line_key', '明细编号', { required: true, maxLength: 64 });
export const numberField = (code, label, scale = 0, options = {}) => ({ code, label, type: 'NUMBER', displayScale: scale, ...options });
export const choiceField = (code, label, options, required = true) => ({ code, label, type: 'DROP_DOWN', options, required });
export const tableField = (code, label, fields) => ({ code, label, type: 'SUBTABLE', fields });
export function freezeDeep(value) { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const child of Object.values(value)) freezeDeep(child); } return value; }
