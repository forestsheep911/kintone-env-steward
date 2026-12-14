import test from 'node:test';
import assert from 'node:assert/strict';
import { definition, prepare, plan } from '../tools/source-business/domains/formula-balance.mjs';
import { validateDefinition, validateInput, catalogFor } from '../tools/source-business/model.mjs';
import { canonical, decimal, formatted, addMonths, freezeDeep } from '../tools/source-business/pure.mjs';

function input(amounts = ['20.000', '30.000', '10.000']) {
  return { family: 'DEMO', version: 1, product: '合成配方', components: [{ line_key: 'balance', material: 'SYNTHETIC-A', phase: 'A', role: '平衡' }, ...amounts.map((dosage, index) => ({ line_key: `line-${index}`, material: `SYNTHETIC-${index}`, phase: ['B', 'Pre-mix', 'Kneader'][index % 3], role: '普通', dosage }))] };
}
function command(payload = input()) { return { schema_version: '0.1', kind: 'source-business-command', system_id: 'formula_balance', contract_version: '0.1', action_id: 'formula.balance', source_key: 'DEMO#1', occurrence_key: 'balance-1', business_date: '2026-11-15', payload }; }
function context(payload) { return freezeDeep({ formulas: [{ id: '1', revision: '1', record: prepare({ formulas: [payload] })[0].record }] }); }

test('formula model compiles two native apps and declares field ownership and evidence rules', () => {
  assert.equal(validateDefinition(definition), definition);
  assert.equal(catalogFor(definition).systems[0].apps.length, 2);
  const changed = structuredClone(definition); changed.apps[0].fields[0].maxLength = 255;
  assert.throws(() => validateDefinition(changed), { code: 'unique-business-key-required' });
});
test('actual draft action computes a balancing component and freezes only the chosen version', () => {
  const payload = input(), before = context(payload), outcome = plan(validateInput(command(payload), definition), before);
  assert.equal(outcome.kind, 'planned'); assert.equal(outcome.changes.length, 1);
  assert.equal(outcome.changes[0].record.composition[0].dosage, '40.000');
  assert.equal(outcome.changes[0].record.state, '已冻结');
  assert.equal(before.formulas[0].record.composition[0].dosage, '0.000');
  assert.equal(before.formulas[0].record.state, '草稿');
});
test('exact decimal remainder and exact-total zero preserve the source boundary', () => {
  for (const [amounts, expected] of [[['33.333', '33.333'], '33.334'], [['50.000', '50.000'], '0.000']]) {
    const payload = input(amounts), result = plan(command(payload), context(payload));
    assert.equal(result.kind, 'planned'); assert.equal(result.changes[0].record.composition[0].dosage, expected);
  }
});
test('negative, single total, over-total, missing or duplicate balancer refuse without changes', () => {
  const cases = [input(['-0.001']), input(['100.000']), input(['50.000', '50.001'])];
  const missing = input(); missing.components.shift(); cases.push(missing);
  const multiple = input(); multiple.components.push({ ...multiple.components[0], line_key: 'another' }); cases.push(multiple);
  for (const payload of cases) { const result = plan(command(payload), context(payload)); assert.equal(result.kind, 'refused'); assert.deepEqual(result.changes, []); }
});
test('operand drift, changed stable identities and frozen source cannot produce a new action', () => {
  const payload = input(), source = structuredClone(context(payload));
  source.formulas[0].record.composition[1].dosage = '19.000';
  assert.equal(plan(command(payload), source).code, 'formula-input-drift');
  source.formulas[0].record.state = '已冻结';
  assert.equal(plan(command(payload), source).code, 'formula-version-frozen');
});
test('closed input rejects empty, nonnumeric, noncanonical precision and semantic negative zero', () => {
  for (const value of ['', 'NaN', '1', '01.000', '1.0001', '-0.000']) {
    const payload = input([value]); assert.throws(() => validateInput(command(payload), definition), { code: 'invalid-domain-payload' });
  }
  const other = command(); other.actor = 'someone'; assert.throws(() => validateInput(other, definition), { code: 'invalid-business-input' });
  const invalidDate = command(); invalidDate.business_date = '2026-02-30'; assert.throws(() => validateInput(invalidDate, definition), { code: 'invalid-business-date' });
});
test('canonical semantics and calendar helpers do not depend on object insertion or floating arithmetic', () => {
  assert.equal(canonical({ b: '1.000', a: 2 }), canonical({ a: 2, b: '1.000' }));
  assert.equal(formatted(decimal('0.100', 3) + decimal('0.200', 3), 3), '0.300');
  assert.equal(addMonths('2024-01-31', 1), '2024-02-29');
  assert.equal(addMonths('2024-02-29', 12), '2025-02-28');
});
