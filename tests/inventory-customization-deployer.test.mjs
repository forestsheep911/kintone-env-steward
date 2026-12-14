import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { buildAsset, customizationBody, equivalentCustomizations } from '../tools/deploy-inventory-customization.mjs';

const roles = ['products', 'purchase_orders', 'receipts', 'issues', 'lot_balances', 'inventory_postings'];
const manifest = () => ({
  status: 'configuration-verified',
  target: { origin: 'https://ndxlpzp2vhiq.cybozu.com', space_id: '3', thread_id: '3' },
  apps: roles.map((role, index) => ({ role, app_id: String(index + 3), phase: 'verified', name: '[sample] Steward · ' + role })),
});
const blueprint = () => JSON.parse(readFileSync(new URL('../tests/fixtures/inventory/blueprint.synthetic.json', import.meta.url)));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const empty = () => ({ js: [], css: [] });

for (const [name, change] of [
  ['origin', value => { value.target.origin = 'https://other.cybozu.com'; }],
  ['Space', value => { value.target.space_id = '4'; }],
  ['thread', value => { value.target.thread_id = '4'; }],
  ['verification', value => { value.status = 'stopped'; }],
  ['App ID', value => { value.apps[0].app_id = '1'; }],
  ['duplicate role', value => { value.apps[1].role = 'products'; }],
  ['missing App', value => { value.apps.pop(); }],
  ['unverified App', value => { value.apps[2].phase = 'created'; }],
]) {
  test('customization asset refuses changed ' + name, () => {
    const value = manifest(); change(value);
    assert.throws(() => buildAsset(value, '', blueprint()), /required|mismatch/i);
  });
}

test('generated asset binds six roles independently of manifest order and preserves script bytes', () => {
  const value = manifest(); value.apps.reverse();
  const script = 'window.loaded = "库存";\n';
  const asset = buildAsset(value, script, blueprint());
  const context = { window: {} };
  vm.runInNewContext(asset, context);
  assert.equal(context.window.loaded, '库存');
  assert.deepEqual(JSON.parse(JSON.stringify(context.window.StewardInventoryConfig.apps)), Object.fromEntries(roles.map((role, index) => [role, String(index + 3)])));
  assert.equal(context.window.StewardInventoryConfig.profile.receipts.root.document_id.format, 'uuid');
  assert(asset.endsWith(script));
  assert.equal(digest(asset), digest(buildAsset(value, script, blueprint())));
  assert.notEqual(digest(asset), digest(buildAsset(value, script + '\n', blueprint())));
});

test('restore body preserves scope, desktop/mobile order and file keys without response metadata', () => {
  const value = {
    scope: 'ADMIN',
    desktop: {
      js: [{ type: 'URL', url: 'https://example.invalid/a.js' }, { type: 'FILE', file: { fileKey: 'desktop-js', name: 'a.js', size: '8', contentType: 'text/javascript' } }],
      css: [{ type: 'FILE', file: { fileKey: 'desktop-css', name: 'a.css' } }],
    },
    mobile: {
      js: [{ type: 'FILE', file: { fileKey: 'mobile-js', name: 'm.js' } }],
      css: [{ type: 'URL', url: 'https://example.invalid/m.css' }],
    },
  };
  const original = structuredClone(value);
  assert.deepEqual(customizationBody(value, '7', '12'), {
    app: '7', revision: '12', scope: 'ADMIN',
    desktop: { js: [{ type: 'URL', url: 'https://example.invalid/a.js' }, { type: 'FILE', file: { fileKey: 'desktop-js' } }], css: [{ type: 'FILE', file: { fileKey: 'desktop-css' } }] },
    mobile: { js: [{ type: 'FILE', file: { fileKey: 'mobile-js' } }], css: [{ type: 'URL', url: 'https://example.invalid/m.css' }] },
  });
  assert.deepEqual(value, original);
});

test('restore to originally empty customization retains disabled scope and explicit empty mobile', () => {
  assert.deepEqual(customizationBody({ scope: 'NONE', desktop: empty(), mobile: empty() }, '3', '5'), {
    app: '3', revision: '5', scope: 'NONE', desktop: empty(), mobile: empty(),
  });
});

test('preview schema rejects target or asset hash tampering and unsupported properties', () => {
  const schema = JSON.parse(readFileSync(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/inventory-customization.schema.json', import.meta.url)));
  const valid = new Ajv2020({ strict: true }).compile(schema);
  const value = {
    schema_version: '0.1', kind: 'inventory-customization-preview', created_at: '2026-11-14T00:00:00Z',
    origin: manifest().target.origin, space: '3', implementation: 'a'.repeat(64),
    assets: { js: 'b'.repeat(64), css: 'c'.repeat(64) },
    baseline: manifest().apps.map(app => ({ role: app.role, app: app.app_id, before: { metadata: {}, customize: {} } })),
    actions: 'upload, apply and deploy', business_execution: 'NOT IMPLEMENTED',
  };
  assert(valid(value));
  for (const change of [
    item => { item.origin = 'https://other.cybozu.com'; },
    item => { item.assets.js = 'invalid'; },
    item => { item.baseline[0].app = '1'; },
    item => { item.business_execution = 'implemented'; },
    item => { item.permission_changes = true; },
  ]) {
    const modified = structuredClone(value); change(modified); assert.equal(valid(modified), false);
  }
});

function fileCustomization(key = 'live-key') {
  return {
    revision: '5', scope: 'ALL',
    desktop: { js: [{ type: 'FILE', file: { fileKey: key, name: 'workbench.js', contentType: 'text/javascript', size: '3' } }], css: [] },
    mobile: empty(),
  };
}

test('different native live and draft file keys require equal downloaded bytes', async () => {
  const calls = [];
  const live = fileCustomization();
  const draft = fileCustomization('draft-key');
  assert.equal(await equivalentCustomizations(live, draft, async key => { calls.push(key); return Buffer.from('abc'); }), true);
  assert.deepEqual(calls, ['live-key', 'draft-key']);
  assert.equal(live.desktop.js[0].file.fileKey, 'live-key');
  assert.equal(draft.desktop.js[0].file.fileKey, 'draft-key');
});

test('equal names, types, sizes and revisions cannot conceal different file content', async () => {
  const live = fileCustomization();
  const draft = fileCustomization('draft-key');
  assert.equal(await equivalentCustomizations(live, draft, async key => Buffer.from(key === 'live-key' ? 'abc' : 'xyz')), false);
});

test('same native file key avoids unnecessary downloads', async () => {
  assert.equal(await equivalentCustomizations(fileCustomization(), fileCustomization(), async () => { throw Error('unexpected download'); }), true);
});

for (const [name, change] of [
  ['revision', value => { value.revision = '6'; }],
  ['scope', value => { value.scope = 'ADMIN'; }],
  ['name', value => { value.desktop.js[0].file.name = 'other.js'; }],
  ['size', value => { value.desktop.js[0].file.size = '4'; }],
  ['content type', value => { value.desktop.js[0].file.contentType = 'text/plain'; }],
  ['mobile', value => { value.mobile.js.push({ type: 'URL', url: 'https://example.invalid/a.js' }); }],
]) {
  test('file-key normalization still refuses changed ' + name, async () => {
    const draft = fileCustomization('draft-key'); change(draft);
    assert.equal(await equivalentCustomizations(fileCustomization(), draft, async () => { throw Error('metadata mismatch should refuse before download'); }), false);
  });
}

test('customization URL and file ordering remain significant', async () => {
  const live = fileCustomization();
  live.desktop.js.push({ type: 'URL', url: 'https://example.invalid/a.js' });
  const changedURL = structuredClone(live); changedURL.desktop.js[1].url = 'https://example.invalid/b.js';
  const changedOrder = structuredClone(live); changedOrder.desktop.js.reverse();
  const unused = async () => { throw Error('unexpected download'); };
  assert.equal(await equivalentCustomizations(live, changedURL, unused), false);
  assert.equal(await equivalentCustomizations(live, changedOrder, unused), false);
});

test('file download failure cannot count as equality', async () => {
  await assert.rejects(equivalentCustomizations(fileCustomization(), fileCustomization('draft-key'), async () => { throw Error('download unavailable'); }), /download unavailable/);
});


test('generated field map includes every root, subtable and prefixed native child field', () => {
  const bp = blueprint();
  const context = { window: {} };
  vm.runInNewContext(buildAsset(manifest(), '', bp), context);
  const config = JSON.parse(JSON.stringify(context.window.StewardInventoryConfig));
  let count = 0;
  for (const role of roles) {
    for (const key of Object.keys(config.profile[role].root)) {
      assert.equal(config.fieldCodes[role].root[key], bp.apps[role].fields[key].code);
      count++;
    }
    for (const [table, spec] of Object.entries(config.profile[role].tables)) {
      assert.equal(config.fieldCodes[role].tables[table].code, bp.apps[role].fields[table].code);
      for (const key of Object.keys(spec.fields)) {
        assert.equal(config.fieldCodes[role].tables[table].fields[key], bp.apps[role].fields[table].fields[key].code);
        count++;
      }
    }
  }
  assert.equal(config.fieldCodes.purchase_orders.tables.po_lines.fields.line_id, 'po_lines_line_id');
  assert.equal(config.fieldCodes.issues.tables.lines.fields.qty, 'lines_qty');
  assert.equal(count, 107);
});

test('field map follows explicit native codes rather than reconstructing prefixes', () => {
  const bp = blueprint();
  bp.apps.purchase_orders.fields.po_id.code = 'custom_order_identity';
  bp.apps.purchase_orders.fields.po_lines.code = 'custom_order_rows';
  bp.apps.purchase_orders.fields.po_lines.fields.line_id.code = 'custom_row_identity';
  const context = { window: {} };
  vm.runInNewContext(buildAsset(manifest(), '', bp), context);
  const codes = context.window.StewardInventoryConfig.fieldCodes.purchase_orders;
  assert.equal(codes.root.po_id, 'custom_order_identity');
  assert.equal(codes.tables.po_lines.code, 'custom_order_rows');
  assert.equal(codes.tables.po_lines.fields.line_id, 'custom_row_identity');
});

test('asset cannot silently omit required native field mapping', () => {
  assert.throws(() => buildAsset(manifest(), ''));
  const missingField = blueprint();
  delete missingField.apps.purchase_orders.fields.po_lines.fields.line_id;
  assert.throws(() => buildAsset(manifest(), '', missingField));
});
