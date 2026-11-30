import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import Ajv2020 from 'ajv/dist/2020.js';
const schema = JSON.parse(readFileSync(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/subsystem-catalog.schema.json', import.meta.url)));
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
export function demand(value, code) { if (!value) throw Object.assign(new Error(code), { code }); }
export const same = isDeepStrictEqual;
export function compileSubsystemCatalog(catalog) {
  demand(validate(catalog), 'invalid-subsystem-catalog');
  const unique = (items) => new Set(items).size === items.length;
  demand(unique(catalog.systems.map((s) => s.id)), 'duplicate-system');
  return catalog.systems.map((system) => {
    demand(unique(system.apps.map((a) => a.id)), 'duplicate-app');
    const apps = system.apps.map((app) => {
      const codes = [];
      function compile(fields, table = false) {
        return Object.fromEntries(fields.map((f) => {
          codes.push(f.code);
          const { code, label, type } = f;
          let native = { code, label, type };
          if (type === 'SUBTABLE') { demand(!table, 'nested-table'); native.fields = compile(f.fields, true); }
          else {
            native.required = f.required ?? false;
            if (type === 'SINGLE_LINE_TEXT') Object.assign(native, { unique: f.unique ?? false, maxLength: String(f.maxLength ?? 255) });
            if (type === 'NUMBER') { native.unique = false; native.displayScale = String(f.displayScale ?? 0); for (const key of ['minValue', 'maxValue']) if (f[key] !== undefined) native[key] = f[key]; demand(f.minValue === undefined || f.maxValue === undefined || BigInt(f.minValue) <= BigInt(f.maxValue), 'invalid-number-bounds'); }
            if (type === 'DROP_DOWN') native.options = Object.fromEntries(f.options.map((label, index) => [label, { label, index: String(index) }]));
          }
          return [code, native];
        }));
      }
      const properties = compile(app.fields);
      for (const field of app.fields) if (field.type === 'SUBTABLE') demand(field.fields.every((f) => f.unique !== true), 'unique-table-field-unsupported');
      demand(unique(codes), 'duplicate-field-code');
      const layout = app.fields.map((f) => f.type === 'SUBTABLE' ? { type: 'SUBTABLE', code: f.code, fields: f.fields.map(({ code, type }) => ({ code, type })) } : { type: 'ROW', fields: [{ code: f.code, type: f.type }] });
      return { id: app.id, name: app.name, description: app.description, properties, layout, acceptance: app.acceptance };
    });
    for (const r of system.relations ?? []) {
      const from = apps.find((a) => a.id === r.from_app), to = apps.find((a) => a.id === r.to_app);
      demand(from?.properties[r.field]?.type === 'SINGLE_LINE_TEXT' && to?.properties[r.target_field]?.type === 'SINGLE_LINE_TEXT' && to.properties[r.target_field].unique === true, 'invalid-logical-relation');
    }
    return { ...system, apps, business_execution: 'NOT_IMPLEMENTED', relation_enforcement: 'NOT_IMPLEMENTED' };
  });
}
const neutral = {
  SINGLE_LINE_TEXT: { defaultValue: [''], minLength: ['', '0', 0], maxLength: [''], expression: [''], hideExpression: [false] },
  MULTI_LINE_TEXT: { defaultValue: [''] }, NUMBER: { defaultValue: [''], expression: [''], digit: [true, false], unit: [''], unitPosition: ['BEFORE', 'AFTER'], minValue: [''], maxValue: [''] }, DROP_DOWN: { defaultValue: [''] },
  DATE: { defaultValue: [''], defaultNowValue: [false], unique: [false] }, DATETIME: { defaultValue: [''], defaultNowValue: [false], unique: [false] }, USER_SELECT: { defaultValue: [[]], entities: [[]] }, SUBTABLE: {},
};
export function compareSubsystemFields(actual, expected) {
  demand(actual && same(Object.keys(actual).sort(), Object.keys(expected).sort()), 'field-membership-mismatch');
  for (const [code, wanted] of Object.entries(expected)) {
    const copy = structuredClone(actual[code]), desired = structuredClone(wanted);
    demand(copy && copy.type === wanted.type, 'field-type-mismatch');
    for (const key of ['maxLength', 'displayScale']) { if (key in copy) copy[key] = String(copy[key]); if (key in desired) desired[key] = String(desired[key]); }
    if (copy.options) for (const option of Object.values(copy.options)) option.index = String(option.index);
    if (desired.options) for (const option of Object.values(desired.options)) option.index = String(option.index);
    for (const [key, value] of Object.entries(copy)) if (!Object.hasOwn(wanted, key)) {
      demand((key === 'noLabel' && typeof value === 'boolean') || (neutral[wanted.type]?.[key] ?? []).some((v) => same(v, value)), 'unexpected-field-property'); delete copy[key];
    }
    if (wanted.type === 'SUBTABLE') { compareSubsystemFields(copy.fields, wanted.fields); copy.fields = desired.fields; }
    demand(same(copy, desired), 'field-value-mismatch');
  }
}
export function normalizeSubsystemLayout(layout) {
  demand(Array.isArray(layout), 'invalid-layout');
  return layout.map((row) => {
    demand(row && ['ROW', 'SUBTABLE'].includes(row.type) && Array.isArray(row.fields) && Object.keys(row).every((key) => ['type', 'fields', ...(row.type === 'SUBTABLE' ? ['code'] : [])].includes(key)), 'invalid-layout');
    return { type: row.type, ...(row.type === 'SUBTABLE' ? { code: row.code } : {}), fields: row.fields.map((f) => {
      demand(f && typeof f.code === 'string' && typeof f.type === 'string' && Object.keys(f).every((key) => ['code', 'type', 'size'].includes(key)), 'invalid-layout-field');
      if (f.size !== undefined) demand(f.size && Object.keys(f.size).every((k) => ['width', 'height', 'innerHeight'].includes(k)) && Object.values(f.size).every((v) => /^\d+$/.test(String(v))), 'invalid-layout-size');
      return { code: f.code, type: f.type };
    }) };
  });
}
