import { businessDate, requireBusiness } from '../source-business/pure.mjs';
import { parseStrictJson } from '../strict-json.mjs';

export const metrics = Object.freeze([
  'viscosity', 'ph', 'hardness', 'l_value', 'turbidity', 'appearance', 'odor', 'remark',
]);

export const periods = Object.freeze([1, 3, 6, 12, 36, 60]);
export const tracks = Object.freeze(['final', 'pilot']);

export function parseObservationInput({ action, measured_date, readings_json, reason }) {
  requireBusiness(['observation.record', 'observation.revise'].includes(action), 'stability-action');
  businessDate(measured_date);
  requireBusiness(typeof reason === 'string' && [...reason].length <= 128 &&
    (action === 'observation.revise' ? reason.trim() === reason && reason.length > 0 : reason === ''), 'stability-revision-reason');
  requireBusiness(typeof readings_json === 'string' && readings_json.length <= 4096, 'stability-readings-format');
  const { value: raw, errors } = parseStrictJson(readings_json);
  requireBusiness(errors.length === 0, 'stability-readings-format');
  requireBusiness(Array.isArray(raw) && raw.length === metrics.length, 'stability-metric-set');
  const readings = metrics.map((metric, index) => {
    const row = raw[index];
    requireBusiness(row?.metric === metric && ['missing', 'present'].includes(row.presence), 'stability-metric-set');
    if (row.presence === 'missing') {
      requireBusiness(Object.keys(row).length === 2, 'stability-missing-value');
      return { metric, presence: 'missing' };
    }
    const isNumeric = index < 5;
    const key = isNumeric ? 'numeric_value' : 'text_value';
    const value = row[key];
    requireBusiness(Object.keys(row).length === 3 && typeof value === 'string', 'stability-reading-value');
    requireBusiness(isNumeric
      ? /^-?(0|[1-9][0-9]{0,8})\.[0-9]{3}$/.test(value) && value !== '-0.000' &&
        (Math.abs(Number(value)) <= 999999999)
      : value.trim() === value && value.length > 0 && [...value].length <= 128, 'stability-reading-value');
    return { metric, presence: 'present', [key]: value };
  });
  requireBusiness(readings.some(({ presence }) => presence === 'present'), 'stability-all-readings-missing');
  return { measured_date, readings, ...(reason ? { reason } : {}) };
}
