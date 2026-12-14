import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import Ajv2020 from 'ajv/dist/2020.js';
import { blueprintSha256 } from '../tools/blueprint-plan-validation.mjs';
import { compileInventoryConfiguration } from '../tools/inventory-configuration.mjs';
import { inventoryConfigurationSchema } from '../tools/inventory-configuration-schema.mjs';
import { inventorySlots, inventoryKeys, inventoryReferences, inventoryOperations, inventoryRequirements } from '../tools/inventory-profile.mjs';

const fixture = (name) => readFileSync(new URL(`./fixtures/inventory/${name}.synthetic.json`, import.meta.url));
const blueprintBytes = fixture('blueprint');
const operationBytes = fixture('operations');
const fresh = () => [JSON.parse(blueprintBytes), JSON.parse(operationBytes)];
const compile = (blueprint, contract) => {
  const bytes = Buffer.from(JSON.stringify(blueprint));
  contract.blueprint.sha256 = blueprintSha256(bytes);
  return compileInventoryConfiguration(bytes, Buffer.from(JSON.stringify(contract)));
};
const reference = (name) => JSON.parse(readFileSync(new URL(`../plugins/kintone-env-steward/skills/kintone-env-steward/references/${name}.schema.json`, import.meta.url)));
const schema = reference('inventory-configuration');
const validate = new Ajv2020({ strict: true, allErrors: true }).addSchema(reference('blueprint-v0.2')).addSchema(reference('business-operation')).compile(schema);

test('compiler returns a closed versioned six-app preview bound to both exact byte hashes', () => {
  const result = compileInventoryConfiguration(blueprintBytes, operationBytes);
  assert.deepEqual(result.errors, []);
  const bundle = result.bundle;
  assert.equal(bundle.schema_version, '0.2');
  assert.equal(bundle.native_mapping_profile, 'kintone-inventory-native/0.2');
  assert.equal(bundle.apps.length, 6);
  assert.equal(bundle.constraints.fields.length, 107);
  assert.equal(bundle.configuration_only, true);
  assert.equal(bundle.business_execution_ready, false);
  assert.equal(bundle.declared_projection_only, true);
  assert.equal(bundle.inputs.blueprint.sha256, blueprintSha256(blueprintBytes));
  assert.equal(bundle.inputs.operations.sha256, blueprintSha256(operationBytes));
  assert.deepEqual(schema, inventoryConfigurationSchema);
  assert.ok(validate(bundle), JSON.stringify(validate.errors));
  assert.deepEqual(compileInventoryConfiguration(blueprintBytes, operationBytes), result);
  bundle.destination = { app_id: 999 };
  assert.equal(validate(bundle), false);
  delete bundle.destination; bundle.business_execution_ready = true;
  assert.equal(validate(bundle), false);
});

test('native fields use outward integer bounds and preserve integer precision', () => {
  const { bundle } = compileInventoryConfiguration(blueprintBytes, operationBytes);
  const types = new Set(bundle.apps.flatMap((app) => Object.values(app.properties).flatMap((field) => [field.type, ...Object.values(field.fields ?? {}).map((child) => child.type)])));
  assert.deepEqual([...types].sort(), ['SINGLE_LINE_TEXT', 'MULTI_LINE_TEXT', 'NUMBER', 'DROP_DOWN', 'DATE', 'DATETIME', 'USER_SELECT', 'SUBTABLE'].sort());
  const posting = bundle.apps.find((app) => app.role === 'inventory_postings');
  assert.equal(posting.properties.source_revision.minValue, '1');
  assert.equal(posting.properties.source_revision.maxValue, '9007199254740991');
  assert.equal(posting.properties.source_revision.displayScale, 0);
  assert.equal(posting.properties.movements.fields.movements_stock_delta.minValue, '-1000000000');
  assert.equal(posting.properties.movements.fields.movements_stock_delta.maxValue, '1000000000');
  assert.equal(posting.properties.movements.fields.movements_stock_delta.displayScale, 3);
  const receipt = bundle.apps.find((app) => app.role === 'receipts');
  assert.equal(receipt.properties.business_date.required, false);
  assert.equal(receipt.properties.maker.required, true);
  assert.deepEqual(receipt.properties.business_state.options.pending, { label: 'pending', index: 1 });
});

test('root uniqueness uses native text settings while row identities and composite keys remain operation rules', () => {
  const { bundle } = compileInventoryConfiguration(blueprintBytes, operationBytes);
  const po = bundle.apps.find((app) => app.role === 'purchase_orders');
  assert.equal(po.properties.po_id.unique, true); assert.equal(po.properties.po_id.maxLength, 36);
  assert.equal(po.properties.po_no.unique, true); assert.equal(po.properties.po_no.maxLength, 64);
  assert.equal(po.properties.po_lines.fields.po_lines_line_id.unique, false);
  const balance = bundle.apps.find((app) => app.role === 'lot_balances');
  assert.equal(balance.properties.lot_key.unique, true); assert.equal(balance.properties.lot_key.maxLength, 64);
  for (const key of bundle.constraints.keys) assert.equal(key.implementation, key.definition.enforcement === 'platform_unique' ? 'NATIVE_CONFIGURATION' : 'NOT IMPLEMENTED');
});

test('constraint ledger covers every bound field, table, key, reference and operation without claiming execution', () => {
  const { bundle } = compileInventoryConfiguration(blueprintBytes, operationBytes);
  const constraints = bundle.constraints;
  assert.deepEqual(constraints.fields.map((entry) => entry.role), Object.keys(inventorySlots));
  for (const entry of constraints.fields) {
    const spec = inventorySlots[entry.role].spec;
    assert.equal(entry.operation_required.ownership, spec.ownership);
    assert.equal(entry.operation_required.implementation, 'NOT IMPLEMENTED');
    assert.equal(entry.operation_required.format, spec.format);
    if (spec.type === 'number') {
      assert.equal(entry.operation_required.scale, spec.scale);
      assert.equal(entry.operation_required.minimum, spec.minimum);
      assert.equal(entry.operation_required.maximum, spec.maximum);
    }
    if (spec.type === 'user') assert.equal(entry.operation_required.maximum_users, 1);
  }
  assert.equal(constraints.tables.length, 4);
  for (const entry of constraints.tables) {
    assert.equal(entry.min_rows, 1); assert.equal(entry.max_rows, 20);
    assert.equal(entry.implementation, 'NOT IMPLEMENTED');
    assert.equal(entry.stable_nonreused_identity, true); assert.equal(entry.retain_platform_row_ids, true);
    assert.ok(constraints.fields.some((field) => field.binding.app === entry.row_identity.app && field.binding.table === entry.row_identity.table && field.binding.field === entry.row_identity.field));
  }
  assert.deepEqual(constraints.keys.map((entry) => entry.role), Object.keys(inventoryKeys));
  assert.deepEqual(constraints.references.map((entry) => entry.role), Object.keys(inventoryReferences));
  assert.ok(constraints.references.every((entry) => entry.implementation === 'NOT IMPLEMENTED'));
  assert.deepEqual(constraints.operations, inventoryOperations);
  assert.equal(Object.keys(constraints.operations).length, 15);
  assert.deepEqual(constraints.profile_requirements, inventoryRequirements);
});

test('mixed root rows split around a table and child rows become flat ordered columns without losing fields', () => {
  const [blueprint, contract] = fresh();
  const app = blueprint.apps.receipts;
  const roots = Object.keys(app.fields).filter((name) => name !== 'lines');
  app.layout = [{ fields: [roots[0], 'lines', roots[1]] }, { fields: roots.slice(2) }];
  const table = app.fields.lines;
  const children = Object.keys(table.fields).reverse();
  table.layout = [{ fields: children.slice(0, 2) }, { fields: children.slice(2) }];
  const { errors, bundle } = compile(blueprint, contract);
  assert.deepEqual(errors, []);
  const native = bundle.apps.find((entry) => entry.role === 'receipts');
  assert.deepEqual(native.layout.map((row) => row.type), ['ROW', 'SUBTABLE', 'ROW', 'ROW']);
  assert.equal(native.layout[0].fields[0].code, app.fields[roots[0]].code);
  assert.equal(native.layout[2].fields[0].code, app.fields[roots[1]].code);
  assert.deepEqual(native.layout[1].fields.map((field) => field.code), children.map((name) => table.fields[name].code));
  assert.ok(native.layout[1].fields.every((field) => !['ROW', 'SUBTABLE'].includes(field.type)));
  assert.deepEqual(bundle.transformations.filter((entry) => entry.app === 'receipts'), [
    { app: 'receipts', kind: 'split-root-row-around-table', source_row: 0 },
    { app: 'receipts', table: 'lines', kind: 'flatten-table-rows-to-columns', source_rows: table.layout.map((row) => row.fields) },
  ]);
  assert.match(bundle.layout_projection, /grouping-changes/);
});

for (const [name, mutate, expected] of [
  ['unequal enum value and label', (b) => { b.apps.products.fields.product_state.options[0].label = 'secret-MARKER'; }, /native-enum-value-label/],
  ['oversized field label', (b) => { b.apps.products.fields.product_id.label = '界'.repeat(129); }, /unsupported-native-field/],
  ['oversized app name', (b) => { b.apps.products.name = '界'.repeat(65); }, /native-app-name/],
  ['ill-formed Unicode field label', (b) => { b.apps.products.fields.product_id.label = '\ud800'; }, /unsupported-native-field/],
  ['unknown blueprint field mapping', (b) => { b.apps.products.fields.product_id.type = 'FILE'; }, /const/],
  ['weakened profile ownership', (b) => { b.apps.products.fields.product_id.ownership = 'draft'; }, /field-profile/],
]) test(`compiler fails closed for ${name}`, () => {
  const [blueprint, contract] = fresh(); mutate(blueprint);
  const result = compile(blueprint, contract);
  assert.equal(result.bundle, null);
  assert.match(result.errors.join('\n'), expected);
  assert.doesNotMatch(result.errors.join('\n'), /secret-MARKER/);
});

test('compiler rejects byte digest mismatch and duplicate JSON keys before mapping', () => {
  const whitespace = compileInventoryConfiguration(Buffer.concat([blueprintBytes, Buffer.from('\n')]), operationBytes);
  assert.equal(whitespace.bundle, null); assert.match(whitespace.errors.join('\n'), /byte-binding/);
  for (const duplicate of [Buffer.from('{"schema_version":"0.2","schema_version":"secret-MARKER"}'), Buffer.from('{"apps":{"constructor":{},"constructor":{}}}')]) {
    const result = compileInventoryConfiguration(duplicate, operationBytes);
    assert.equal(result.bundle, null); assert.match(result.errors.join('\n'), /Duplicate object key/); assert.doesNotMatch(result.errors.join('\n'), /secret-MARKER/);
  }
  assert.equal(compileInventoryConfiguration(blueprintBytes, Buffer.from('{"profile":1,"profile":2}')).bundle, null);
});

test('own logical and native constructor properties survive compilation without prototype aliases', () => {
  const [blueprint, contract] = fresh();
  const app = blueprint.apps.products;
  blueprint.apps = Object.fromEntries(Object.entries(blueprint.apps).map(([key, value]) => [key === 'products' ? 'constructor' : key, value]));
  app.fields = Object.fromEntries(Object.entries(app.fields).map(([key, value]) => [key === 'product_id' ? 'constructor' : key, key === 'product_id' ? { ...value, code: 'constructor' } : value]));
  app.layout = app.layout.map((row) => ({ fields: row.fields.map((field) => field === 'product_id' ? 'constructor' : field) }));
  app.keys.identity.fields[0].field = 'constructor';
  for (const value of Object.values(blueprint.apps)) for (const reference of Object.values(value.references)) if (reference.to?.app === 'products') reference.to.app = 'constructor';
  contract.apps.products = 'constructor';
  for (const path of Object.values(contract.slots)) if (path.app === 'products') { path.app = 'constructor'; if (path.field === 'product_id') path.field = 'constructor'; }
  for (const binding of Object.values(contract.keys)) if (binding.app === 'products') binding.app = 'constructor';
  const result = compile(blueprint, contract);
  assert.deepEqual(result.errors, []);
  const native = result.bundle.apps.find((entry) => entry.role === 'products');
  assert.equal(native.blueprint_app, 'constructor');
  assert.equal(Object.hasOwn(native.properties, 'constructor'), true);
  assert.equal(native.properties.constructor.code, 'constructor');
  assert.equal(native.properties.constructor.unique, true);
});

test('local CLI produces a preview, refuses overwrite and execution, and writes nothing for invalid input', () => {
  const directory = mkdtempSync(join(tmpdir(), 'inventory-preview-'));
  const cli = new URL('../tools/preview-inventory.mjs', import.meta.url).pathname;
  const blueprint = join(directory, 'blueprint.json'); const operations = join(directory, 'operations.json'); const output = join(directory, 'preview.json');
  writeFileSync(blueprint, blueprintBytes); writeFileSync(operations, operationBytes);
  const args = [blueprint, '--operations', operations, '--output', output];
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, KINTONE_BASE_URL: 'https://secret-MARKER.invalid' } });
  try {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /Configuration preview only/); assert.match(result.stdout, /Business execution NOT IMPLEMENTED/);
    const bytes = readFileSync(output); assert.ok(validate(JSON.parse(bytes)));
    assert.equal(run(...args).status, 2); assert.deepEqual(readFileSync(output), bytes);
    rmSync(output);
    assert.equal(run(...args, '--execute').status, 2); assert.equal(existsSync(output), false);
    assert.equal(run('--help').status, 0); assert.equal(run(blueprint).status, 2);
    writeFileSync(blueprint, '{"schema_version":"secret-MARKER"}');
    const invalid = run(...args); assert.equal(invalid.status, 1); assert.equal(existsSync(output), false); assert.doesNotMatch(invalid.stderr, /secret-MARKER/);
    writeFileSync(blueprint, blueprintBytes);
    const mismatch = JSON.parse(operationBytes); mismatch.blueprint.sha256 = '0'.repeat(64); writeFileSync(operations, JSON.stringify(mismatch));
    assert.equal(run(...args).status, 1); assert.equal(existsSync(output), false);
    const missing = run(join(directory, 'secret-MARKER'), '--operations', operations, '--output', output);
    assert.equal(missing.status, 2); assert.doesNotMatch(missing.stderr, /secret-MARKER/); assert.equal(existsSync(output), false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('native integer envelopes do not claim exact decimal business acceptance', () => {
  const { bundle } = compileInventoryConfiguration(blueprintBytes, operationBytes);
  const po = bundle.apps.find((app) => app.role === 'purchase_orders');
  assert.equal(po.properties.po_lines.fields.po_lines_ordered_qty.minValue, '0');
  assert.equal(po.properties.po_lines.fields.po_lines_ordered_qty.maxValue, '1000000000');
  const quantity = bundle.constraints.fields.find((field) => field.native.code === 'po_lines_ordered_qty');
  assert.equal(quantity.operation_required.minimum, '0');
  assert.equal(quantity.operation_required.maximum, '999999999.999');
  assert.equal(quantity.operation_required.scale, 3);
  assert.equal(quantity.operation_required.implementation, 'NOT IMPLEMENTED');
  const movement = bundle.constraints.fields.find((field) => field.native.code === 'movements_stock_delta');
  assert.equal(movement.operation_required.minimum, '-999999999.999');
  assert.equal(movement.operation_required.maximum, '999999999.999');
  assert.equal(movement.operation_required.implementation, 'NOT IMPLEMENTED');
  assert.equal(bundle.business_execution_ready, false);
});

test('configuration schema rejects decimal native bounds and missing exact operation bounds', () => {
  const { bundle } = compileInventoryConfiguration(blueprintBytes, operationBytes);
  const posting = bundle.apps.find((app) => app.role === 'inventory_postings');
  for (const invalid of ['999999999.999', '-0.001', '01', '-0', '1e9']) {
    const changed = structuredClone(bundle);
    changed.apps.find((app) => app.role === posting.role).properties.source_revision.maxValue = invalid;
    assert.equal(validate(changed), false, invalid);
  }
  for (const key of ['minimum', 'maximum', 'scale']) {
    const changed = structuredClone(bundle);
    delete changed.constraints.fields.find((field) => field.native.type === 'NUMBER').operation_required[key];
    assert.equal(validate(changed), false, key);
  }
});
