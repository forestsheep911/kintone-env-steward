import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { blueprintSha256 } from './blueprint-plan-validation.mjs';
import { validateBusinessOperations } from './business-operation-validation.mjs';
import { resolveBlueprintField } from './blueprint-v02-validation.mjs';
import { parseStrictJson } from './strict-json.mjs';
import { inventoryApps, inventorySlots, inventoryKeys, inventoryReferences, inventoryOperations, inventoryRequirements } from './inventory-profile.mjs';

const reference = (name) => JSON.parse(readFileSync(new URL(`../plugins/kintone-env-steward/skills/kintone-env-steward/references/${name}.schema.json`, import.meta.url), 'utf8'));
const validateBundle = new Ajv2020({ strict: true, allErrors: true })
  .addSchema(reference('blueprint-v0.2')).addSchema(reference('business-operation')).compile(reference('inventory-configuration'));
const types = { text: 'SINGLE_LINE_TEXT', multiline_text: 'MULTI_LINE_TEXT', number: 'NUMBER', enum: 'DROP_DOWN', date: 'DATE', datetime: 'DATETIME', user: 'USER_SELECT', table: 'SUBTABLE' };
const patterns = {
  uuid: '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$',
  sha256: '^[a-f0-9]{64}$', lot_code: '^[A-Z0-9_-]{1,40}$',
};
const textMaximum = (field) => field.max_length ?? ({ uuid: 36, sha256: 64, lot_code: 40 })[field.format];
const copy = (value) => structuredClone(value);
const validName = (value, maximum) => value.isWellFormed() && [...value].length <= maximum && !/[\u0000-\u001f\u007f]/u.test(value);

function nativeIntegerBound(value, lower) {
  const [whole, fraction = ''] = value.split('.');
  const truncated = BigInt(whole);
  if (!/[1-9]/.test(fraction)) return truncated.toString();
  const adjustment = lower && value.startsWith('-') ? -1n : !lower && !value.startsWith('-') ? 1n : 0n;
  return (truncated + adjustment).toString();
}

function nativeLeaf(field, unique) {
  const result = { type: types[field.type], code: field.code, label: field.label, required: field.required };
  if (field.type === 'text') return { ...result, unique, ...(textMaximum(field) === undefined ? {} : { maxLength: textMaximum(field) }) };
  if (field.type === 'number') return { ...result, unique: false, minValue: nativeIntegerBound(field.minimum, true), maxValue: nativeIntegerBound(field.maximum, false), displayScale: field.scale };
  if (field.type === 'enum') return { ...result, options: Object.fromEntries(field.options.map(({ value, label }, index) => [value, { label, index }])) };
  return result;
}

function nativeLayout(appId, app, transformations) {
  const view = (field) => ({ type: types[field.type], code: field.code });
  const layout = [];
  for (const [index, row] of app.layout.entries()) {
    if (row.fields.length > 1 && row.fields.some((id) => app.fields[id].type === 'table')) transformations.push({ app: appId, kind: 'split-root-row-around-table', source_row: index });
    let fields = [];
    const flush = () => {
      if (fields.length) layout.push({ type: 'ROW', fields });
      fields = [];
    };
    for (const id of row.fields) {
      const field = app.fields[id];
      if (field.type !== 'table') fields.push(view(field));
      else {
        flush();
        layout.push({ type: 'SUBTABLE', code: field.code, fields: field.layout.flatMap((childRow) => childRow.fields.map((child) => view(field.fields[child]))) });
        transformations.push({ app: appId, table: id, kind: 'flatten-table-rows-to-columns', source_rows: field.layout.map((childRow) => [...childRow.fields]) });
      }
    }
    flush();
  }
  return layout;
}

export function compileInventoryConfiguration(blueprintBytes, operationBytes) {
  const invalid = (errors) => ({ errors, bundle: null });
  const blueprintInput = parseStrictJson(blueprintBytes);
  const operationInput = parseStrictJson(operationBytes);
  const parseErrors = [...blueprintInput.errors.map((error) => `Blueprint ${error}`), ...operationInput.errors.map((error) => `Operations ${error}`)];
  if (parseErrors.length) return invalid(parseErrors);
  const blueprint = blueprintInput.value;
  const contract = operationInput.value;
  const errors = validateBusinessOperations(contract, blueprint, blueprintBytes);
  if (errors.length) return invalid(errors);

  const uniqueFields = new Map(Object.keys(blueprint.apps).map((app) => [app, new Set()]));
  for (const role of Object.keys(inventoryKeys)) {
    const binding = contract.keys[role];
    const key = blueprint.apps[binding.app].keys[binding.key];
    if (key.enforcement !== 'platform_unique') continue;
    const field = resolveBlueprintField(blueprint, { app: binding.app, ...key.fields[0] });
    if (key.scope !== 'record' || key.fields.length !== 1 || key.fields[0].table !== undefined || field.type !== 'text') errors.push('/keys: unsupported-native-unique-mapping constraint failed.');
    else if (textMaximum(field) === undefined || textMaximum(field) > 64) errors.push('/keys: native-unique-text-length constraint failed.');
    else uniqueFields.get(binding.app).add(key.fields[0].field);
  }
  for (const app of Object.values(blueprint.apps)) {
    if (!validName(app.name, 64)) errors.push('/apps: native-app-name constraint failed.');
    for (const field of Object.values(app.fields)) for (const candidate of [field, ...(field.type === 'table' ? Object.values(field.fields) : [])]) {
      if (!Object.hasOwn(types, candidate.type) || !validName(candidate.label, 128)) errors.push('/fields: unsupported-native-field constraint failed.');
      if (candidate.type === 'enum' && candidate.options.some((option) => option.value !== option.label || !validName(option.label, 128))) errors.push('/fields: native-enum-value-label constraint failed.');
    }
  }
  if (errors.length) return invalid(errors);

  const transformations = [];
  const appRoles = new Map(Object.entries(contract.apps).map(([role, id]) => [id, role]));
  const apps = Object.entries(blueprint.apps).map(([id, app]) => ({ role: appRoles.get(id), blueprint_app: id, name: app.name,
    properties: Object.fromEntries(Object.entries(app.fields).map(([name, field]) => [field.code, field.type === 'table'
      ? { type: 'SUBTABLE', code: field.code, label: field.label, fields: Object.fromEntries(Object.values(field.fields).map((child) => [child.code, nativeLeaf(child, false)])) }
      : nativeLeaf(field, uniqueFields.get(id).has(name))])),
    layout: nativeLayout(id, app, transformations), acceptance: copy(app.acceptance),
  }));
  const fields = Object.entries(inventorySlots).map(([role]) => {
    const binding = contract.slots[role];
    const field = resolveBlueprintField(blueprint, binding);
    const native = nativeLeaf(field, !binding.table && uniqueFields.get(binding.app).has(binding.field));
    return { role, binding: copy(binding), native: { code: field.code, type: types[field.type] },
      native_configured: Object.keys(native).filter((key) => !['type', 'code', 'label'].includes(key)),
      operation_required: { implementation: 'NOT IMPLEMENTED', ownership: field.ownership,
        ...(field.format ? { format: field.format, ...(patterns[field.format] ? { pattern: patterns[field.format] } : {}) } : {}),
        ...(field.type === 'number' ? { minimum: field.minimum, maximum: field.maximum, scale: field.scale } : {}), ...(field.type === 'user' ? { maximum_users: 1 } : {}),
      } };
  });
  const tables = Object.entries(inventoryApps).flatMap(([appRole, definition]) => Object.entries(definition.tables).map(([tableRole, spec]) => {
    const identity = contract.slots[`${appRole}__${tableRole}__${spec.identity}`];
    const field = blueprint.apps[identity.app].fields[identity.table];
    return { role: `${appRole}__${tableRole}`, binding: { app: identity.app, field: identity.table }, native_code: field.code,
      implementation: 'NOT IMPLEMENTED', min_rows: field.min_rows, max_rows: field.max_rows, row_identity: copy(identity), stable_nonreused_identity: true, retain_platform_row_ids: true };
  }));
  const graph = (registry, collection, name) => Object.keys(registry).map((role) => {
    const binding = contract[collection][role];
    const definition = blueprint.apps[binding.app][collection][binding[name]];
    return { role, binding: copy(binding), definition: copy(definition), implementation: definition.enforcement === 'platform_unique' ? 'NATIVE_CONFIGURATION' : 'NOT IMPLEMENTED' };
  });
  const bundle = { schema_version: '0.2', kind: 'inventory-configuration-preview', profile: contract.profile, native_mapping_profile: 'kintone-inventory-native/0.2',
    configuration_only: true, business_execution_ready: false, declared_projection_only: true,
    system_fields_policy: 'future-writer-must-preserve-observed-system-fields-and-compare-declared-projection', layout_projection: 'table-child-rows-become-columns-and-grouping-changes',
    inputs: { blueprint: { blueprint_id: blueprint.blueprint_id, sha256: blueprintSha256(blueprintBytes) }, operations: { contract_id: contract.contract_id, sha256: blueprintSha256(operationBytes) } },
    apps, transformations, constraints: { fields, tables, keys: graph(inventoryKeys, 'keys', 'key'), references: graph(inventoryReferences, 'references', 'reference'),
      operations: copy(inventoryOperations), profile_requirements: copy(inventoryRequirements) },
  };
  if (!validateBundle(bundle)) return invalid(['/bundle: native-configuration-schema constraint failed.']);
  return { errors: [], bundle };
}
