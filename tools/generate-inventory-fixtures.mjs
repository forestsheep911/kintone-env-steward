import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { blueprintSha256 } from './blueprint-plan-validation.mjs';
import { inventoryApps, inventorySlots, inventoryKeys, inventoryReferences, inventoryLimits, businessOperationSchema } from './inventory-profile.mjs';
import { canonicalizeInventoryPayload } from './inventory-payload.mjs';

const directory = new URL('../tests/fixtures/inventory/', import.meta.url);
const schemaPath = new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/business-operation.schema.json', import.meta.url);
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const layout = (fields) => Object.keys(fields).reduce((rows, name, index) => {
  if (index % 3 === 0) rows.push({ fields: [] });
  rows.at(-1).fields.push(name);
  return rows;
}, []);
const leaf = (name, spec, table) => {
  const { values, ...properties } = spec;
  return { ...properties, code: table ? `${table}_${name}` : name, label: name, ...(values ? { options: values.map((value) => ({ value, label: value })) } : {}) };
};
export function generateInventoryArtifacts() {
  const blueprint = { schema_version: '0.2', blueprint_id: 'inventory_sample', description: 'Complete synthetic six-App inventory configuration; no execution capability.', apps: {} };
  for (const [role, definition] of Object.entries(inventoryApps)) {
    const fields = Object.fromEntries(Object.entries(definition.root).map(([name, spec]) => [name, leaf(name, spec)]));
    for (const [table, spec] of Object.entries(definition.tables)) {
      const children = Object.fromEntries(Object.entries(spec.fields).map(([name, value]) => [name, leaf(name, value, table)]));
      fields[table] = { type: 'table', code: table, label: table, min_rows: 1, max_rows: 20, row_identity: spec.identity, fields: children, layout: layout(children) };
    }
    blueprint.apps[role] = { name: role, purpose: `Synthetic ${role} in the approved inventory design.`, fields, layout: layout(fields), keys: {}, references: {}, acceptance: {
      configuration: { criterion: 'Read back all bound fields, tables, keys, ownership mapping and references after authorized implementation.', method: 'manual-synthetic-scenario' },
      business_behavior: { criterion: 'Run the applicable approved quantity, concurrency, retry, reversal and actor scenarios after a bounded executor exists.', method: 'manual-synthetic-scenario' },
    } };
  }
  const contract = { schema_version: '0.1', contract_id: 'inventory_operations', profile: 'inventory-six-app/0.1', blueprint: { blueprint_id: blueprint.blueprint_id, sha256: '' },
    apps: Object.fromEntries(Object.keys(inventoryApps).map((role) => [role, role])),
    slots: Object.fromEntries(Object.entries(inventorySlots).map(([role, { spec, ...path }]) => [role, path])), keys: {}, references: {}, limits: inventoryLimits };
  for (const [role, { app, name, ...key }] of Object.entries(inventoryKeys)) {
    blueprint.apps[app].keys[name] = key;
    contract.keys[role] = { app, key: name };
  }
  for (const [role, { app, name, target, targets, ...reference }] of Object.entries(inventoryReferences)) {
    const binding = (keyRole) => ({ app: contract.keys[keyRole].app, key: contract.keys[keyRole].key });
    blueprint.apps[app].references[name] = { ...reference, ...(target ? { to: binding(target) } : { targets: Object.fromEntries(Object.entries(targets).map(([value, keyRole]) => [value, binding(keyRole)])) }) };
    contract.references[role] = { app, reference: name };
  }
  const bytes = Buffer.from(json(blueprint));
  contract.blueprint.sha256 = blueprintSha256(bytes);
  const plan = JSON.parse(readFileSync(new URL('../tests/fixtures/blueprint-plan/plan.synthetic.json', import.meta.url), 'utf8'));
  plan.plan_id = 'inventory_synthetic_creation';
  plan.blueprint = { ...contract.blueprint };
  plan.target.environment_origin = 'https://inventory.synthetic.invalid';
  plan.baseline = { status: 'absent' };
  plan.capacity = { status: 'absent' };
  plan.system.system_id = 'inventory_sample';
  plan.system.apps = Object.keys(inventoryApps).map((app) => ({ blueprint_app: app, created_by: `create_${app}` }));
  plan.steps = Object.keys(inventoryApps).flatMap((app) => ['create_app', 'add_fields', 'apply_layout', 'deploy_app'].map((action, index) => {
    const names = ['create', 'fields', 'layout', 'deploy'];
    return { id: `${names[index]}_${app}`, action, ...(index === 0 ? { blueprint_app: app } : { target: { created_by: `create_${app}` } }), depends_on: index === 0 ? [] : [`${names[index - 1]}_${app}`] };
  }));
  plan.verification.acceptance = Object.entries(blueprint.apps).flatMap(([app, value]) => Object.keys(value.acceptance).map((criterion) => ({ blueprint_app: app, criterion })));
  const vectors = [];
  for (const source_type of ['receipt', 'issue']) {
    const source_id = '00000000-0000-0000-0000-000000000001';
    const product_id = '11111111-1111-1111-1111-111111111111';
    const po_id = '22222222-2222-2222-2222-222222222222';
    const source = { business_date: '2026-11-11', maker: 'synthetic.maker', note: '合成业务内容',
      ...(source_type === 'receipt' ? { po_id, po_no_snap: 'PO-SYNTHETIC' } : { recipient: 'Synthetic recipient', purpose: 'Synthetic issue' }),
      lines: ['00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000002'].map((line_id, index) => ({
        line_id, product_id, product_code_snap: 'P-SYNTHETIC', product_name_snap: '合成商品', unit_snap: '件', lot_code: `L${index + 1}`,
        lot_key: createHash('sha256').update(JSON.stringify(['main', product_id, `L${index + 1}`]), 'utf8').digest('hex'), qty: index === 0 ? '2.125' : '3',
        ...(source_type === 'receipt' ? { po_line_id: '33333333-3333-3333-3333-333333333333', supplier_lot_label: null } : {}),
      })),
    };
    for (const action of ['post', 'reverse']) {
      const payload = { schema_version: '0.1', source_type, source_id, source_no: `${source_type}-SYNTHETIC`, action,
        business_date: action === 'post' ? '2026-11-11' : '2026-11-12', confirmed_at: action === 'post' ? '2026-11-11T01:00:00Z' : '2026-11-12T01:00:00Z',
        actor: action === 'post' ? 'synthetic.confirmer' : 'synthetic.supervisor', reason: action === 'post' ? null : 'Synthetic correction',
        original_posting_key: action === 'post' ? null : JSON.stringify([source_type, source_id, 'post']), source };
      const result = canonicalizeInventoryPayload(payload);
      if (result.errors.length) throw new Error('Bundled payload vector violates its contract.');
      vectors.push({ name: `${source_type}.${action}`, payload, canonical: result.canonical, sha256: result.sha256 });
    }
  }
  return { blueprint: bytes.toString(), operations: json(contract), plan: json(plan), payloadVectors: json(vectors), schema: json(businessOperationSchema) };
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  mkdirSync(directory, { recursive: true });
  const artifacts = generateInventoryArtifacts();
  for (const name of ['blueprint', 'operations', 'plan']) writeFileSync(new URL(`${name}.synthetic.json`, directory), artifacts[name]);
  writeFileSync(new URL('payload-vectors.synthetic.json', directory), artifacts.payloadVectors);
  writeFileSync(schemaPath, artifacts.schema);
}
