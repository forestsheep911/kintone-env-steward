import { parseStrictJson } from '../strict-json.mjs';
import { requireBusiness } from '../source-business/pure.mjs';
import { employees, lines, month } from './configuration.mjs';

export const identity = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const rate = /^(?:(?:0|[1-9][0-9]?)\.[0-9]{3}|100\.000)$/;

export function parseRows(value, allowEmpty) {
  const parsed = parseStrictJson(value);
  const rows = parsed.value;
  requireBusiness(!parsed.errors.length && Array.isArray(rows) && (allowEmpty || rows.length > 0) &&
    rows.length <= lines.length, 'allocation-entry-rows');
  requireBusiness(rows.every(row => row && Object.keys(row).length === 3 && lines.includes(row.line_key) &&
    typeof row.employee_key === 'string' && Object.hasOwn(employees, row.employee_key) &&
    typeof row.allocation_rate === 'string' && rate.test(row.allocation_rate)) &&
    new Set(rows.map(row => row.line_key)).size === rows.length, 'allocation-entry-invalid-row');
  return rows.map(row => ({ ...row, employee_label: employees[row.employee_key] }));
}

export function parseBasis(value) {
  const { value: basis, errors } = parseStrictJson(value);
  requireBusiness(!errors.length && Array.isArray(basis) && basis.length === Object.keys(employees).length &&
    basis.every(item => item === '' || typeof item === 'string' && /^[1-9][0-9]{0,19}:[1-9][0-9]{0,19}$/.test(item)),
  'allocation-entry-summary-basis');
  return basis;
}

export function currentBasis(before) {
  return Object.entries(employees).map(([key, label]) => {
    const rows = before.roles.employee_month.filter(({ record }) => record.employee_key === key && record.month === month);
    requireBusiness(rows.length <= 1 && rows.every(({ id, revision, record }) => identity(id) && identity(revision) &&
      record.employee_label === label), 'allocation-entry-ambiguous-summary');
    return rows.length ? rows[0].id + ':' + rows[0].revision : '';
  });
}
