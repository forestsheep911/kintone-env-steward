import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { canonicalizeInventoryPayload } from '../tools/inventory-payload.mjs';
import { generateInventoryArtifacts } from '../tools/generate-inventory-fixtures.mjs';

const bytes = readFileSync(new URL('./fixtures/inventory/payload-vectors.synthetic.json', import.meta.url), 'utf8');
const vectors = JSON.parse(bytes);
const copy = () => structuredClone(vectors[0].payload);

test('all four finite payload variants reproduce exact UTF-8 hash vectors', () => {
  assert.equal(vectors.length, 4);
  assert.equal(generateInventoryArtifacts().payloadVectors, bytes);
  for (const vector of vectors) {
    const result = canonicalizeInventoryPayload(vector.payload);
    assert.deepEqual(result.errors, []);
    assert.equal(result.canonical, vector.canonical);
    assert.equal(result.sha256, vector.sha256);
    assert.equal(createHash('sha256').update(Buffer.from(vector.canonical, 'utf8')).digest('hex'), vector.sha256);
    assert.ok(result.canonical.includes('合成商品'));
  }
});

test('source object and row display order do not affect canonical byte hash', () => {
  const payload = copy();
  payload.source.lines.reverse();
  const reverseProperties = (value) => Array.isArray(value) ? value.map(reverseProperties) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([key, child]) => [key, reverseProperties(child)])) : value;
  assert.deepEqual(canonicalizeInventoryPayload(reverseProperties(payload)), canonicalizeInventoryPayload(vectors[0].payload));
});

for (const [name, mutate, constraint] of [
  ['unknown version', (p) => { p.schema_version = '99'; }, /const/],
  ['unknown source enum', (p) => { p.source_type = 'purchase'; }, /const/],
  ['unknown action enum', (p) => { p.action = 'adjust'; }, /const/],
  ['source revision is excluded and cannot be injected', (p) => { p.source.revision = 1; }, /additionalProperties/],
  ['read balances cannot be injected', (p) => { p.balances = {}; }, /additionalProperties/],
  ['missing snapshot', (p) => { delete p.source.lines[0].unit_snap; }, /required/],
  ['duplicate source row identity', (p) => { p.source.lines[1].line_id = p.source.lines[0].line_id; }, /payload-line-identity/],
  ['mismatched deterministic lot tuple', (p) => { p.source.lines[0].lot_key = '0'.repeat(64); }, /payload-lot-identity/],
  ['lowercase lot cannot be normalized silently', (p) => { p.source.lines[0].lot_code = 'lower'; }, /pattern/],
  ['uppercase UUID cannot be normalized silently', (p) => { p.source.lines[0].product_id = 'AAAAAAAA-1111-1111-1111-111111111111'; }, /pattern/],
  ['quantity number is not exact decimal text', (p) => { p.source.lines[0].qty = 2.125; }, /type/],
  ['nonfinite quantity is rejected', (p) => { p.source.lines[0].qty = Infinity; }, /type/],
  ['quantity excess precision', (p) => { p.source.lines[0].qty = '1.0001'; }, /pattern/],
  ['quantity trailing zero', (p) => { p.source.lines[0].qty = '1.20'; }, /pattern/],
  ['quantity exponent', (p) => { p.source.lines[0].qty = '1e3'; }, /pattern/],
  ['zero quantity', (p) => { p.source.lines[0].qty = '0'; }, /payload-positive-quantity/],
  ['overflow quantity', (p) => { p.source.lines[0].qty = '1000000000'; }, /payload-positive-quantity/],
  ['negative quantity', (p) => { p.source.lines[0].qty = '-1'; }, /pattern/],
  ['invalid calendar date', (p) => { p.source.business_date = '2026-02-30'; }, /payload-calendar-date/],
  ['post date must equal original source date', (p) => { p.business_date = '2026-11-12'; }, /payload-post-date/],
  ['invalid confirmation UTC time', (p) => { p.confirmed_at = '2026-02-30T01:00:00Z'; }, /payload-utc-time/],
  ['confirmation local time rejected', (p) => { p.confirmed_at = '2026-11-11T09:00:00+08:00'; }, /pattern/],
  ['post cannot carry reverse evidence', (p) => { p.reason = 'reason'; }, /type/],
  ['ill-formed unicode has no portable byte identity', (p) => { p.source.note = '\ud800'; }, /payload-unicode/],
]) test(`payload rejects ${name}`, () => {
  const payload = copy(); mutate(payload);
  const result = canonicalizeInventoryPayload(payload);
  assert.match(result.errors.join('\n'), constraint);
  assert.doesNotMatch(result.errors.join('\n'), /secret-MARKER/);
  assert.equal(result.canonical, null); assert.equal(result.sha256, null);
});

test('reverse requires exact original post identity and a nonblank reason', () => {
  const payload = structuredClone(vectors[1].payload);
  payload.original_posting_key = JSON.stringify([payload.source_type, payload.source_id, 'reverse']);
  assert.match(canonicalizeInventoryPayload(payload).errors.join('\n'), /payload-original-post-key/);
  payload.original_posting_key = vectors[1].payload.original_posting_key; payload.reason = ' ';
  assert.match(canonicalizeInventoryPayload(payload).errors.join('\n'), /pattern/);
});

test('payload freezes every business change while preserving snapshots across reversal', () => {
  const baseline = canonicalizeInventoryPayload(copy()).sha256;
  for (const change of [
    (p) => { p.actor = 'another.actor'; },
    (p) => { p.confirmed_at = '2026-11-11T01:00:01Z'; },
    (p) => { p.source.maker = 'another.maker'; },
    (p) => { p.source.lines[0].product_name_snap = 'Changed snapshot'; },
    (p) => { p.source.lines[0].qty = '2.126'; },
    (p) => { p.source.note = null; },
  ]) {
    const payload = copy(); change(payload);
    const changed = canonicalizeInventoryPayload(payload);
    assert.deepEqual(changed.errors, []); assert.notEqual(changed.sha256, baseline);
  }
  assert.deepEqual(vectors[0].payload.source, vectors[1].payload.source);
  assert.equal(vectors[1].payload.source.business_date, '2026-11-11');
  assert.equal(vectors[1].payload.business_date, '2026-11-12');
});

test('payload rejects excess rows and distinct lots before hashing', () => {
  const payload = copy();
  payload.source.lines = Array.from({ length: 11 }, (_, index) => {
    const line = structuredClone(payload.source.lines[0]);
    line.line_id = `00000000-0000-0000-0000-${String(index).padStart(12, '0')}`;
    line.lot_code = `L${index}`; line.lot_key = createHash('sha256').update(JSON.stringify(['main', line.product_id, line.lot_code])).digest('hex'); return line;
  });
  assert.match(canonicalizeInventoryPayload(payload).errors.join('\n'), /payload-lot-limit/);
  payload.source.lines = Array.from({ length: 21 }, () => structuredClone(payload.source.lines[0]));
  assert.match(canonicalizeInventoryPayload(payload).errors.join('\n'), /maxItems/);
});


test('lot identity supports forty-character codes with fixed independently computed SHA-256 vectors', () => {
  const payload = copy();
  const line = payload.source.lines[0];
  assert.equal(line.product_id, '11111111-1111-1111-1111-111111111111');
  line.lot_code = 'L1';
  line.lot_key = 'a37aae2d821b23720f5af16399a2f722160c29cc4586999c0e9aaf31416a3c90';
  assert.deepEqual(canonicalizeInventoryPayload(payload).errors, []);
  line.lot_code = 'A'.repeat(40);
  line.lot_key = '29f7e9ed6eb4bb6d4d1b4f5b54363a2fff8581d2a423e550ef683317b389927a';
  assert.equal(line.lot_key.length, 64);
  assert.deepEqual(canonicalizeInventoryPayload(payload).errors, []);
  line.lot_key = JSON.stringify(['main', line.product_id, line.lot_code]);
  assert.match(canonicalizeInventoryPayload(payload).errors.join('\n'), /pattern/);
});

test('lot identity rejects mismatched components and distinguishes products and lots', () => {
  const identities = new Set();
  for (const product of ['11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222']) for (const lot of ['L1', 'L2']) {
    const payload = copy();
    const line = payload.source.lines[0];
    line.product_id = product; line.lot_code = lot;
    line.lot_key = createHash('sha256').update(JSON.stringify(['main', product, lot])).digest('hex');
    identities.add(line.lot_key);
    assert.deepEqual(canonicalizeInventoryPayload(payload).errors, []);
    line.lot_code = 'DIFFERENT';
    assert.match(canonicalizeInventoryPayload(payload).errors.join('\n'), /payload-lot-identity/);
  }
  assert.equal(identities.size, 4);
});

for (const field of ['source_no', 'po_no_snap', 'product_code_snap']) test(`payload bounds ${field} to sixty-four Unicode code points`, () => {
  const payload = copy();
  const target = field === 'source_no' ? payload : field === 'po_no_snap' ? payload.source : payload.source.lines[0];
  target[field] = '😀'.repeat(64);
  assert.deepEqual(canonicalizeInventoryPayload(payload).errors, []);
  target[field] += '😀';
  assert.match(canonicalizeInventoryPayload(payload).errors.join('\n'), /maxLength/);
});
