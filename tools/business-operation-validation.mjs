import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import Ajv2020 from 'ajv/dist/2020.js';
import { blueprintSha256, validateBlueprint } from './blueprint-plan-validation.mjs';
import { ownValue, resolveBlueprintField } from './blueprint-v02-validation.mjs';
import { schemaDiagnostics } from './strict-json.mjs';
import { inventoryApps, inventorySlots, inventoryKeys, inventoryReferences } from './inventory-profile.mjs';

const schema = JSON.parse(readFileSync(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/business-operation.schema.json', import.meta.url), 'utf8'));
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
const token = (path) => JSON.stringify([path.app, path.table ?? null, path.field]);

export function validateBusinessOperations(contract, blueprint, blueprintBytes) {
  const errors = validateBlueprint(blueprint).map((error) => `Blueprint ${error}`);
  if (!validate(contract)) errors.push(...schemaDiagnostics(validate.errors));
  if (errors.length) return errors;
  if (blueprint.schema_version !== '0.2') return ['/blueprint: inventory-profile-version constraint failed.'];
  if (contract.blueprint.blueprint_id !== blueprint.blueprint_id) errors.push('/blueprint/blueprint_id: blueprint-identity constraint failed.');
  if (contract.blueprint.sha256 !== blueprintSha256(blueprintBytes)) errors.push('/blueprint/sha256: blueprint-byte-binding constraint failed.');
  const appIds = Object.values(contract.apps);
  if (new Set(appIds).size !== Object.keys(inventoryApps).length
    || !isDeepStrictEqual([...appIds].sort(), Object.keys(blueprint.apps).sort())) errors.push('/apps: six-distinct-apps constraint failed.');
  if (appIds.some((app) => !Object.hasOwn(blueprint.apps, app))) return [...errors, '/apps: app-binding constraint failed.'];

  const seen = new Set();
  const tables = new Map();
  for (const [role, definition] of Object.entries(inventorySlots)) {
    const path = contract.slots[role];
    const leaf = resolveBlueprintField(blueprint, path);
    const prefix = `/slots/${role}`;
    if (path.app !== contract.apps[definition.app] || Boolean(path.table) !== Boolean(definition.table)) errors.push(`${prefix}: field-owner-scope constraint failed.`);
    if (seen.has(token(path))) errors.push(`${prefix}: field-alias constraint failed.`);
    seen.add(token(path));
    if (definition.table) {
      const tableRole = `${definition.app}__${definition.table}`;
      if (tables.has(tableRole) && tables.get(tableRole) !== path.table) errors.push(`${prefix}: table-role constraint failed.`);
      else tables.set(tableRole, path.table);
    }
    if (!leaf) {
      errors.push(`${prefix}: leaf-binding constraint failed.`);
      continue;
    }
    const { values, ...spec } = definition.spec;
    const actual = Object.fromEntries(Object.keys(spec).map((key) => [key, leaf[key]]));
    if (!isDeepStrictEqual(actual, spec) || leaf.format !== spec.format || leaf.max_length !== spec.max_length
      || (values && !isDeepStrictEqual(leaf.options?.map((option) => option.value).sort(), [...values].sort()))) errors.push(`${prefix}: field-profile constraint failed.`);
  }
  for (const [appRole, definition] of Object.entries(inventoryApps)) {
    const appId = contract.apps[appRole];
    const app = blueprint.apps[appId];
    const allLeaves = [];
    for (const [fieldId, value] of Object.entries(app.fields)) {
      if (value.type === 'table') allLeaves.push(...Object.keys(value.fields).map((child) => token({ app: appId, table: fieldId, field: child })));
      else allLeaves.push(token({ app: appId, field: fieldId }));
    }
    if (allLeaves.some((leaf) => !seen.has(leaf))) errors.push(`/apps/${appRole}: exhaustive-field-bindings constraint failed.`);
    const expectedTables = Object.keys(definition.tables).map((table) => tables.get(`${appRole}__${table}`));
    const actualTables = Object.entries(app.fields).filter(([, value]) => value.type === 'table').map(([name]) => name);
    if (!isDeepStrictEqual([...expectedTables].sort(), actualTables.sort())) errors.push(`/apps/${appRole}: exhaustive-table-bindings constraint failed.`);
    for (const [tableRole, spec] of Object.entries(definition.tables)) {
      const tableId = tables.get(`${appRole}__${tableRole}`);
      const table = ownValue(app.fields, tableId);
      const identity = contract.slots[`${appRole}__${tableRole}__${spec.identity}`];
      if (!table || table.type !== 'table' || table.min_rows !== 1 || table.max_rows !== 20 || table.row_identity !== identity.field) errors.push(`/apps/${appRole}: table-profile constraint failed.`);
    }
  }
  const local = (appRole, path) => {
    const binding = contract.slots[`${appRole}__${path.table ? `${path.table}__` : ''}${path.field}`];
    return path.table ? { table: binding.table, field: binding.field } : { field: binding.field };
  };
  function validateGraphBindings(registry, bindings, collection, constraint) {
    const aliases = new Set();
    for (const [role, definition] of Object.entries(registry)) {
      const binding = bindings[role];
      const id = binding[collection === 'keys' ? 'key' : 'reference'];
      const alias = JSON.stringify([binding.app, id]);
      if (aliases.has(alias)) errors.push(`/${collection}/${role}: graph-alias constraint failed.`);
      aliases.add(alias);
      if (binding.app !== contract.apps[definition.app] || !Object.hasOwn(ownValue(blueprint.apps, binding.app)?.[collection] ?? {}, id)) errors.push(`/${collection}/${role}: ${constraint} constraint failed.`);
    }
    for (const [appRole, appId] of Object.entries(contract.apps)) {
      const count = Object.values(bindings).filter((binding) => binding.app === appId).length;
      if (count !== Object.keys(blueprint.apps[appId][collection]).length) errors.push(`/apps/${appRole}: exhaustive-${collection}-bindings constraint failed.`);
    }
  }
  validateGraphBindings(inventoryKeys, contract.keys, 'keys', 'key-owner');
  validateGraphBindings(inventoryReferences, contract.references, 'references', 'reference-owner');
  for (const [role, definition] of Object.entries(inventoryKeys)) {
    const binding = contract.keys[role];
    const { app, name, ...key } = definition;
    const expected = { ...key, fields: key.fields.map((path) => local(app, path)), ...(key.table ? { table: tables.get(`${app}__${key.table}`) } : {}) };
    if (!isDeepStrictEqual(ownValue(ownValue(blueprint.apps, binding.app)?.keys, binding.key), expected)) errors.push(`/keys/${role}: key-profile constraint failed.`);
  }
  for (const [role, definition] of Object.entries(inventoryReferences)) {
    const binding = contract.references[role];
    const expected = {
      scope: definition.scope.table ? { table: tables.get(`${definition.app}__${definition.scope.table}`) } : { record: true },
      from: definition.from.map((path) => local(definition.app, path)),
    };
    const target = (keyRole) => ({ app: contract.keys[keyRole].app, key: contract.keys[keyRole].key });
    if (definition.target) expected.to = target(definition.target);
    else {
      expected.discriminator = local(definition.app, definition.discriminator);
      expected.targets = Object.fromEntries(Object.entries(definition.targets).map(([value, keyRole]) => [value, target(keyRole)]));
    }
    if (!isDeepStrictEqual(ownValue(ownValue(blueprint.apps, binding.app)?.references, binding.reference), expected)) errors.push(`/references/${role}: reference-profile constraint failed.`);
  }
  return errors;
}
