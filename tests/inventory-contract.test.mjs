import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { blueprintSha256, validateBlueprint, validateChangePlan, assessPlanCapacity } from '../tools/blueprint-plan-validation.mjs';
import { validateBusinessOperations } from '../tools/business-operation-validation.mjs';
import { inventoryApps, inventorySlots, inventoryKeys, inventoryReferences, inventoryOperations, inventoryRequirements, businessOperationSchema } from '../tools/inventory-profile.mjs';
import { generateInventoryArtifacts } from '../tools/generate-inventory-fixtures.mjs';

const fixture = (name) => readFileSync(new URL(`./fixtures/inventory/${name}.synthetic.json`, import.meta.url));
const blueprintBytes = fixture('blueprint');
const original = JSON.parse(blueprintBytes);
const operations = JSON.parse(fixture('operations'));
const plan = JSON.parse(fixture('plan'));
const copy = (value) => structuredClone(value);
function bound(blueprint, contract = copy(operations)) {
  const bytes = Buffer.from(JSON.stringify(blueprint));
  contract.blueprint = { blueprint_id: blueprint.blueprint_id, sha256: blueprintSha256(bytes) };
  return validateBusinessOperations(contract, blueprint, bytes);
}
function rejectBlueprint(name, mutate, diagnostic) {
  test(name, () => {
    const blueprint = copy(original);
    mutate(blueprint);
    assert.match(validateBlueprint(blueprint).join('\n'), diagnostic);
  });
}
function rejectContract(name, mutate, diagnostic) {
  test(name, () => {
    const blueprint = copy(original);
    const contract = copy(operations);
    mutate(blueprint, contract);
    assert.match(bound(blueprint, contract).join('\n'), diagnostic);
  });
}

test('complete generated artifacts have no role, schema or fixture drift', () => {
  assert.equal(Object.keys(original.apps).length, 6);
  assert.equal(Object.keys(operations.slots).length, 107);
  assert.equal(Object.keys(operations.keys).length, Object.keys(inventoryKeys).length);
  assert.equal(Object.keys(operations.references).length, Object.keys(inventoryReferences).length);
  assert.deepEqual(validateBlueprint(original), []);
  assert.deepEqual(validateBusinessOperations(operations, original, blueprintBytes), []);
  assert.deepEqual(validateChangePlan(plan, original, blueprintBytes), []);
  const generated = generateInventoryArtifacts();
  for (const name of ['blueprint', 'operations', 'plan']) assert.equal(generated[name], fixture(name).toString());
  const schema = JSON.parse(readFileSync(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/business-operation.schema.json', import.meta.url)));
  assert.deepEqual(schema, businessOperationSchema);
  assert.equal(generated.schema, `${JSON.stringify(schema, null, 2)}\n`);
});

test('six-App plan preserves 24 phases, full manifest and acceptance coverage, absent capacity', () => {
  assert.equal(plan.steps.length, 24);
  assert.equal(plan.system.apps.length, 6);
  assert.equal(plan.verification.acceptance.length, 12);
  const assessment = assessPlanCapacity(plan, original, blueprintBytes);
  assert.deepEqual(assessment.errors, []);
  assert.equal(assessment.capacity.required_app_additions, 6);
  assert.equal(assessment.capacity.status, 'unknown');
  assert.equal(assessment.capacity.execution_readiness, 'not-assessed');
  const missing = copy(plan);
  missing.verification.acceptance.pop();
  assert.match(validateChangePlan(missing, original, blueprintBytes).join('\n'), /every blueprint acceptance/);
});

test('profile declares finite state operations and all requirements remain unimplemented', () => {
  assert.equal(Object.keys(inventoryOperations).length, 15);
  for (const descriptor of Object.values(inventoryOperations)) {
    assert.equal(descriptor.implementation, 'NOT IMPLEMENTED');
    assert.equal(descriptor.source_revision, 'required');
    const state = descriptor.app === 'purchase_orders' ? 'po_state' : 'business_state';
    const states = inventoryApps[descriptor.app].root[state].values;
    assert.ok(descriptor.from.every((value) => states.includes(value)));
    assert.ok(states.includes(descriptor.to));
    assert.ok(descriptor.required_slots.every((role) => Object.hasOwn(inventorySlots, role)));
  }
  assert.equal(inventoryRequirements.implementation, 'NOT IMPLEMENTED');
  assert.equal(inventoryRequirements.execution_readiness, 'not-assessed');
  assert.deepEqual(inventoryOperations['receipt.cancel'].actors_by_state, { draft: { actor: 'warehouse_maker', maker_separation: false }, pending: { actor: 'warehouse_confirmer', maker_separation: true } });
  for (const prefix of ['receipt', 'issue']) for (const action of ['post', 'reverse']) {
    const operation = inventoryOperations[`${prefix}.${action}`];
    for (const guard of ['single_atomic_bulk', 'all_existing_record_revisions', 'aggregate_by_lot_and_po_line', 'exact_bounded_arithmetic', 'deterministic_identities', 'frozen_content_retry']) assert.ok(operation.requirements.includes(guard));
    assert.equal(operation.maker_separation, true);
  }
  assert.ok(inventoryOperations['receipt.reverse'].requirements.includes('preserve_closed_po'));
  assert.deepEqual(inventoryOperations['receipt.reverse'].posting, { source_type: 'receipt', posting_kind: 'receipt_reversal', action: 'reverse', stock_sign: -1, po_received_sign: -1, po_fields: 'required' });
  assert.deepEqual(inventoryOperations['issue.post'].posting, { source_type: 'issue', posting_kind: 'issue', action: 'post', stock_sign: -1, po_received_sign: null, po_fields: 'absent' });
  assert.deepEqual(inventoryRequirements.identity.operation_key, ['source_type', 'source_id', 'action']);
  assert.deepEqual(inventoryRequirements.identity.lot_key, ['warehouse_id', 'product_id', 'lot_code']);
});

test('conditional requirements do not make draft or issue-only ledger fields natively required', () => {
  for (const app of ['receipts', 'issues']) {
    assert.equal(original.apps[app].fields.business_date.required, false);
    assert.equal(original.apps[app].fields.lines.fields.qty.required, false);
    assert.equal(original.apps[app].fields.lines.fields.line_id.required, true);
    assert.ok(inventoryOperations[`${app === 'receipts' ? 'receipt' : 'issue'}.submit`].required_slots.includes(`${app}__lines__qty`));
  }
  const movement = original.apps.inventory_postings.fields.movements.fields;
  for (const field of ['po_id', 'po_line_id', 'po_received_delta']) assert.equal(movement[field].required, false);
  assert.equal(movement.stock_delta.required, true);
  assert.equal(original.apps.inventory_postings.fields.movements.row_identity, 'source_line_id');
});

rejectBlueprint('unknown version keeps fixed const diagnostic', (b) => { b.schema_version = '99'; }, /const/);
rejectBlueprint('unknown properties are closed', (b) => { b.apps.receipts.payload = {}; }, /additionalProperties/);
rejectBlueprint('exact field type discriminants reject date number attributes', (b) => { b.apps.receipts.fields.business_date.scale = 3; }, /additionalProperties/);
rejectBlueprint('nested tables are rejected', (b) => { b.apps.receipts.fields.lines.fields.nested = copy(b.apps.receipts.fields.lines); }, /const|additionalProperties/);
rejectBlueprint('root and child field codes share one namespace', (b) => { b.apps.receipts.fields.lines.fields.qty.code = b.apps.receipts.fields.business_date.code; }, /duplicate field code/);
rejectBlueprint('child layout must be exhaustive', (b) => { b.apps.receipts.fields.lines.layout.pop(); }, /every declared field/);
rejectBlueprint('root layout cannot place children', (b) => { b.apps.receipts.layout.push({ fields: ['qty'] }); }, /unknown local/);
rejectBlueprint('repeated child placement is rejected', (b) => { b.apps.receipts.fields.lines.layout.push({ fields: ['qty'] }); }, /repeated field/);
rejectBlueprint('row identity must be fixed required UUID', (b) => { b.apps.receipts.fields.lines.fields.line_id.format = 'sha256'; }, /row-identity/);
rejectBlueprint('row keys include exact parent identity in order', (b) => { b.apps.purchase_orders.keys.line.fields[0] = { field: 'po_no' }; delete b.apps.purchase_orders.keys.number; }, /row-parent-identity/);
rejectBlueprint('record keys cannot use row leaves', (b) => { b.apps.purchase_orders.keys.identity.fields = [{ table: 'po_lines', field: 'line_id' }]; }, /record-key-scope/);
rejectBlueprint('platform unique cannot claim compound enforcement', (b) => { b.apps.lot_balances.keys.tuple.enforcement = 'platform_unique'; }, /platform-unique/);
rejectBlueprint('row references cannot source a different table', (b) => { b.apps.receipts.references.po_line.from[1].table = 'movements'; }, /reference-source-scope|reference-tuple/);
rejectBlueprint('tuple arity is checked', (b) => { b.apps.receipts.references.po_line.from.shift(); }, /reference-tuple/);
rejectBlueprint('tuple order and compatible formats are checked', (b) => { b.apps.inventory_postings.references.source_line.from.reverse(); b.apps.inventory_postings.references.source_line.from[0] = { table: 'movements', field: 'lot_key' }; }, /reference-tuple/);
rejectBlueprint('target must be a declared uniqueness key', (b) => { b.apps.receipts.references.po_line.to.key = 'missing'; }, /reference-target-key/);
rejectBlueprint('inherited App target is rejected without throwing', (b) => { b.apps.receipts.references.po_line.to.app = 'constructor'; }, /reference-target-key/);
rejectBlueprint('inherited key target is rejected without throwing', (b) => { b.apps.receipts.references.po_line.to.key = 'constructor'; }, /reference-target-key/);
rejectBlueprint('inherited source field is rejected without throwing', (b) => { b.apps.receipts.references.po.from[0].field = 'constructor'; }, /reference-tuple/);
rejectBlueprint('row-parent key components must be fixed and required', (b) => { b.apps.purchase_orders.fields.po_id.required = false; b.apps.purchase_orders.fields.po_id.ownership = 'draft'; }, /row-parent-identity/);
rejectBlueprint('repeated key component is rejected', (b) => { b.apps.lot_balances.keys.tuple.fields.push({ field: 'product_id' }); }, /uniqueItems/);
rejectBlueprint('discriminator target coverage is exhaustive', (b) => { delete b.apps.inventory_postings.references.source.targets.issue; }, /discriminator-coverage/);
rejectBlueprint('discriminator must be enum', (b) => { b.apps.inventory_postings.references.source.discriminator.field = 'source_id'; }, /discriminator-coverage/);
rejectBlueprint('enum values cannot repeat under different labels', (b) => { b.apps.products.fields.product_state.options[1].value = 'active'; }, /enum-values/);
for (const value of ['-0', '0.000', '1e3', '1.0001', ' 0', '01', 'NaN']) rejectBlueprint(`noncanonical or inexact decimal bound rejected ${JSON.stringify(value)}`, (b) => { b.apps.receipts.fields.lines.fields.qty.minimum = value; }, /decimal-bounds|pattern/);
rejectBlueprint('reversed decimal bounds are compared without floating rounding', (b) => { const field = b.apps.receipts.fields.lines.fields.qty; field.minimum = '9007199254740991.002'; field.maximum = '9007199254740991.001'; }, /decimal-bounds/);
rejectBlueprint('scale zero forbids fractions', (b) => { b.apps.inventory_postings.fields.source_revision.maximum = '2.001'; }, /decimal-bounds/);

test('large exact ordered decimal bounds do not use floating comparison', () => {
  const blueprint = copy(original);
  const field = blueprint.apps.receipts.fields.lines.fields.qty;
  field.minimum = '9007199254740991.001'; field.maximum = '9007199254740991.002';
  assert.deepEqual(validateBlueprint(blueprint), []);
});

rejectContract('missing field roles fail closed schema', (b, c) => { delete c.slots.receipts__confirmed_by; }, /required/);
rejectContract('unknown profile rejects unsafe operation overrides', (b, c) => { c.profile = 'custom'; c.operations = { 'receipt.post': { bulk: false } }; }, /const|additionalProperties/);
rejectContract('fixed limits cannot be weakened', (b, c) => { c.limits.max_lots_per_operation = 11; }, /const/);
rejectContract('app roles cannot alias', (b, c) => { c.apps.issues = c.apps.receipts; }, /six-distinct-apps/);
rejectContract('field roles cannot alias even if both are text', (b, c) => { c.slots.products__base_unit = c.slots.products__product_code; }, /field-alias/);
rejectContract('quantity cannot bind to text snapshot', (b, c) => { c.slots.receipts__lines__qty = c.slots.receipts__lines__unit_snap; }, /field-profile/);
rejectContract('row roles cannot bind root leaf', (b, c) => { c.slots.receipts__lines__line_id = c.slots.receipts__document_id; }, /field-owner-scope/);
rejectContract('balance ownership cannot be editable', (b) => { b.apps.lot_balances.fields.on_hand_qty.ownership = 'draft'; }, /field-profile/);
rejectContract('ledger facts remain immutable', (b) => { b.apps.inventory_postings.fields.confirmed_by.ownership = 'system'; }, /field-profile/);
rejectContract('protected states and actors must retain ownership', (b) => { b.apps.receipts.fields.business_state.ownership = 'draft'; b.apps.receipts.fields.maker.ownership = 'draft'; }, /field-profile/);
rejectContract('input numeric scale is fixed', (b) => { b.apps.receipts.fields.lines.fields.qty.scale = 0; b.apps.receipts.fields.lines.fields.qty.maximum = '999999999'; }, /field-profile/);
rejectContract('quantity role bounds are fixed', (b) => { b.apps.receipts.fields.lines.fields.qty.maximum = '9999999999.999'; }, /field-profile/);
rejectContract('stage requiredness cannot become unconditional', (b) => { b.apps.receipts.fields.business_date.required = true; }, /field-profile/);
rejectContract('enumeration order is free but semantic members are fixed', (b) => { b.apps.receipts.fields.business_state.options.pop(); }, /field-profile/);
rejectContract('table size limit is fixed', (b) => { b.apps.receipts.fields.lines.max_rows = 21; }, /table-profile/);
rejectContract('same-shaped reference to issue row cannot replace PO line link', (b) => { b.apps.receipts.references.po_line.to = { app: 'issues', key: 'line' }; }, /reference-profile/);
rejectContract('UUID tuple order remains semantic even when structurally compatible', (b) => { b.apps.receipts.references.po_line.from.reverse(); }, /reference-profile/);
rejectContract('receipt cannot join PO lines by product only', (b) => { b.apps.receipts.references.po_line = { scope: { table: 'lines' }, from: [{ table: 'lines', field: 'product_id' }], to: { app: 'products', key: 'identity' } }; }, /reference-profile/);
rejectContract('swapped same-shaped polymorphic receipt and issue targets fail', (b) => { const targets = b.apps.inventory_postings.references.source.targets; [targets.receipt, targets.issue] = [targets.issue, targets.receipt]; }, /reference-profile/);
rejectContract('source-line header uses source identity and cannot use another UUID', (b) => { b.apps.inventory_postings.references.source_line.from[0] = { table: 'movements', field: 'po_id' }; }, /reference-profile/);
rejectContract('same-shaped posting/reversal source roles cannot alias', (b, c) => { c.references.receipts__posting = c.references.receipts__reversal; }, /graph-alias|reference-profile/);
rejectContract('key role cannot point to another same-shaped text key', (b, c) => { c.keys.receipts__posting = c.keys.receipts__reversal; }, /graph-alias|key-profile/);
rejectContract('new unbound fields cannot hide outside exhaustive role manifest', (b) => { b.apps.products.fields.extra = { type: 'text', code: 'extra', label: 'extra', ownership: 'draft', required: false }; b.apps.products.layout.push({ fields: ['extra'] }); }, /exhaustive-field-bindings/);
rejectContract('unbound extra keys fail coverage', (b) => { b.apps.products.keys.extra = copy(b.apps.products.keys.identity); }, /exhaustive-keys-bindings/);
rejectContract('inherited key binding App is rejected without throwing', (b, c) => { c.keys.inventory_postings__identity.app = 'constructor'; }, /key-owner|key-profile/);
rejectContract('inherited reference binding App is rejected without throwing', (b, c) => { c.references.inventory_postings__source.app = 'constructor'; }, /reference-owner|reference-profile/);

test('explicit constructor map members remain valid logical identities', () => {
  const id = { type: 'text', code: 'root_id', label: 'Identity', required: true, ownership: 'fixed', format: 'uuid' };
  const blueprint = { schema_version: '0.2', blueprint_id: 'constructor', description: 'Own property maps.', apps: {
    constructor: { name: 'Own App', purpose: 'Own keys and fields.', fields: {
      record_id: id,
      constructor: { type: 'table', code: 'table_code', label: 'Rows', min_rows: 1, max_rows: 20, row_identity: 'constructor', fields: { constructor: { ...id, code: 'child_id' } }, layout: [{ fields: ['constructor'] }] },
    }, layout: [{ fields: ['record_id', 'constructor'] }], keys: {
      constructor: { scope: 'record', fields: [{ field: 'record_id' }], enforcement: 'platform_unique' },
      row: { scope: 'row', table: 'constructor', fields: [{ field: 'record_id' }, { table: 'constructor', field: 'constructor' }], enforcement: 'operation' },
    }, references: {
      constructor: { scope: { record: true }, from: [{ field: 'record_id' }], to: { app: 'constructor', key: 'constructor' } },
      row: { scope: { table: 'constructor' }, from: [{ field: 'record_id' }, { table: 'constructor', field: 'constructor' }], to: { app: 'constructor', key: 'row' } },
    }, acceptance: { checked: { criterion: 'Own references resolve.', method: 'manual-synthetic-scenario' } } },
  } };
  assert.deepEqual(validateBlueprint(blueprint), []);
});

test('byte binding rejects whitespace changes and unrelated identities', () => {
  assert.match(validateBusinessOperations(operations, original, Buffer.concat([blueprintBytes, Buffer.from('\n')])).join('\n'), /byte-binding/);
  const contract = copy(operations); contract.blueprint.blueprint_id = 'other';
  assert.match(validateBusinessOperations(contract, original, blueprintBytes).join('\n'), /blueprint-identity/);
});

test('all logical IDs, field codes, labels and display order may change consistently', () => {
  const b = copy(original); const c = copy(operations);
  const appMap = Object.fromEntries(Object.keys(b.apps).map((app, index) => [app, `app_${index}`]));
  const fields = {}; const keys = {}; const references = {};
  for (const [app, value] of Object.entries(b.apps)) {
    fields[app] = Object.fromEntries(Object.keys(value.fields).map((name, index) => [name, `root_${index}`]));
    for (const [table, definition] of Object.entries(value.fields)) if (definition.type === 'table') fields[`${app}.${table}`] = Object.fromEntries(Object.keys(definition.fields).map((name, index) => [name, `child_${index}`]));
    keys[app] = Object.fromEntries(Object.keys(value.keys).map((name, index) => [name, `key_${index}`]));
    references[app] = Object.fromEntries(Object.keys(value.references).map((name, index) => [name, `reference_${index}`]));
  }
  const local = (app, path) => path.table ? { table: fields[app][path.table], field: fields[`${app}.${path.table}`][path.field] } : { field: fields[app][path.field] };
  const target = (path) => ({ app: appMap[path.app], key: keys[path.app][path.key] });
  for (const [app, value] of Object.entries(b.apps)) {
    let code = 0;
    const updateLayout = (layout, map) => layout.reverse().map((entry) => ({ fields: entry.fields.reverse().map((name) => map[name]) }));
    for (const [name, definition] of Object.entries(value.fields)) {
      definition.code = `code_${code++}`; definition.label = 'renamed';
      if (definition.options) definition.options.reverse();
      if (definition.type === 'table') {
        definition.row_identity = fields[`${app}.${name}`][definition.row_identity];
        definition.layout = updateLayout(definition.layout, fields[`${app}.${name}`]);
        definition.fields = Object.fromEntries(Object.entries(definition.fields).reverse().map(([child, leaf]) => {
          leaf.code = `code_${code++}`; leaf.label = 'renamed'; return [fields[`${app}.${name}`][child], leaf];
        }));
      }
    }
    value.fields = Object.fromEntries(Object.entries(value.fields).reverse().map(([name, definition]) => [fields[app][name], definition]));
    value.layout = updateLayout(value.layout, fields[app]);
    value.keys = Object.fromEntries(Object.entries(value.keys).map(([name, key]) => [keys[app][name], { ...key, fields: key.fields.map((path) => local(app, path)), ...(key.table ? { table: fields[app][key.table] } : {}) }]));
    value.references = Object.fromEntries(Object.entries(value.references).map(([name, ref]) => [references[app][name], { scope: ref.scope.table ? { table: fields[app][ref.scope.table] } : { record: true }, from: ref.from.map((path) => local(app, path)), ...(ref.to ? { to: target(ref.to) } : { discriminator: local(app, ref.discriminator), targets: Object.fromEntries(Object.entries(ref.targets).map(([tag, path]) => [tag, target(path)])) }) }]));
  }
  b.apps = Object.fromEntries(Object.entries(b.apps).map(([app, value]) => [appMap[app], value])); b.blueprint_id = 'renamed_inventory';
  for (const role of Object.keys(c.apps)) c.apps[role] = appMap[c.apps[role]];
  for (const [role, path] of Object.entries(c.slots)) c.slots[role] = { app: appMap[path.app], ...local(path.app, path) };
  for (const [role, path] of Object.entries(c.keys)) c.keys[role] = target(path);
  for (const [role, path] of Object.entries(c.references)) c.references[role] = { app: appMap[path.app], reference: references[path.app][path.reference] };
  assert.deepEqual(validateBlueprint(b), []);
  assert.deepEqual(bound(b, c), []);
});

test('v0.1 regression is still accepted and cannot masquerade as inventory v0.2', () => {
  const bytes = readFileSync(new URL('./fixtures/blueprint-plan/blueprint.synthetic.json', import.meta.url));
  const blueprint = JSON.parse(bytes);
  assert.deepEqual(validateBlueprint(blueprint), []);
  assert.match(validateBusinessOperations(operations, blueprint, bytes).join('\n'), /inventory-profile-version/);
});

test('operations CLI validates only explicit local files and returns sanitized exits', () => {
  const directory = mkdtempSync(join(tmpdir(), 'inventory-contract-'));
  const cli = new URL('../tools/validate-operations.mjs', import.meta.url).pathname;
  const b = join(directory, 'blueprint.json'); const c = join(directory, 'contract.json');
  writeFileSync(b, blueprintBytes); writeFileSync(c, fixture('operations'));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  try {
    const valid = run(c, '--blueprint', b);
    assert.equal(valid.status, 0); assert.equal(valid.stdout.trim(), 'Business contract valid; execution readiness not assessed.');
    assert.equal(run('--help').status, 0);
    assert.equal(run(c).status, 2);
    assert.equal(run(c, '--blueprint', join(directory, 'secret-MARKER')).status, 2);
    assert.equal(run(c, '--blueprint', 'https://secret-MARKER.invalid/data').status, 2);
    assert.equal(run(c, '--blueprint', b, '--blueprint', b).status, 2);
    writeFileSync(c, '{"profile":"secret-MARKER","profile":"again"}');
    const duplicate = run(c, '--blueprint', b); assert.equal(duplicate.status, 1); assert.doesNotMatch(duplicate.stderr, /secret-MARKER|again/);
    const injected = copy(operations); injected.slots.receipts__lines__qty.field = 'secret-MARKER'; injected.secret = 'secret-MARKER';
    writeFileSync(c, JSON.stringify(injected));
    const schema = run(c, '--blueprint', b); assert.equal(schema.status, 1); assert.doesNotMatch(schema.stderr, /secret-MARKER/);
    injected.slots.receipts__lines__qty.field = 'unknown'; delete injected.secret;
    writeFileSync(c, JSON.stringify(injected));
    const semantic = run(c, '--blueprint', b); assert.equal(semantic.status, 1); assert.match(semantic.stderr, /leaf-binding/);
    const invalidBlueprint = copy(original);
    invalidBlueprint.apps.products.keys.secretmarker = { scope: 'secret-MARKER', fields: [{ field: 'product_id' }], enforcement: 'operation' };
    writeFileSync(c, fixture('operations')); writeFileSync(b, JSON.stringify(invalidBlueprint));
    const blueprintSchema = run(c, '--blueprint', b);
    assert.equal(blueprintSchema.status, 1); assert.doesNotMatch(blueprintSchema.stderr, /secretmarker|secret-MARKER/);
    writeFileSync(c, fixture('operations')); writeFileSync(b, Buffer.from([0xff]));
    assert.equal(run(c, '--blueprint', b).status, 1);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});


rejectContract('unique product code cannot weaken its explicit platform length bound', (b) => { delete b.apps.products.fields.product_code.max_length; }, /field-profile/);
rejectContract('unique PO number cannot exceed platform length bound', (b) => { b.apps.purchase_orders.fields.po_no.max_length = 65; }, /field-profile/);
rejectContract('unique source number cannot exceed platform length bound', (b) => { b.apps.receipts.fields.document_no.max_length = 65; }, /field-profile/);
rejectContract('unrelated text leaves cannot add arbitrary profile length tightening', (b) => { b.apps.products.fields.product_name.max_length = 64; }, /field-profile/);
rejectContract('legacy raw lot tuple format cannot bind to fixed-length hash identity', (b) => { b.apps.lot_balances.fields.lot_key.format = 'json_tuple'; }, /field-profile|reference-tuple/);

test('profile keeps lot identity collision checks and platform text bounds explicit', () => {
  for (const slot of Object.values(inventorySlots)) if (slot.field === 'lot_key') assert.equal(slot.spec.format, 'sha256');
  for (const prefix of ['receipt', 'issue']) for (const action of ['post', 'reverse']) assert.ok(inventoryOperations[`${prefix}.${action}`].requirements.includes('verify_lot_key_components'));
  assert.match(inventoryRequirements.identity.lot_key_lookup, /stop-on-mismatch-never-merge/);
  assert.equal(inventoryRequirements.identity.operation_key_max_length, 60);
  assert.equal(JSON.stringify(['receipt', '00000000-0000-0000-0000-000000000000', 'reverse']).length, 60);
});
