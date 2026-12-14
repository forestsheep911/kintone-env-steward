import { closedObject, keySchema, decimalSchema, keyField, lineField, textField, numberField, choiceField, tableField, requireBusiness, decide, decimal, formatted, uniqueFact, uniqueValues, create, update } from '../pure.mjs';

const phases = ['A', 'B', 'Disperser', 'Pre-mix', 'Kneader'];
const ordinary = closedObject({ line_key: keySchema, material: { type: 'string', minLength: 1, maxLength: 128 }, phase: { enum: phases }, role: { const: '普通' }, dosage: decimalSchema(3, true) });
const balancing = closedObject({ line_key: keySchema, material: { type: 'string', minLength: 1, maxLength: 128 }, phase: { const: 'A' }, role: { const: '平衡' } });
const input = closedObject({ family: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$' }, version: { type: 'integer', minimum: 1, maximum: 999999 }, product: { type: 'string', minLength: 1, maxLength: 128 }, components: { type: 'array', minItems: 1, maxItems: 30, items: { oneOf: [ordinary, balancing] } } });
const formulaKey = (value) => `${value.family}#${value.version}`;
function recordFromInput(value) {
  uniqueValues(value.components.map((row) => row.line_key));
  return { record_key: formulaKey(value), family: value.family, version: String(value.version), product: value.product, total_percent: '100.000', state: '草稿', composition: value.components.map((row) => ({ ...row, dosage: row.role === '平衡' ? '0.000' : row.dosage })) };
}
export const definition = {
  schema_version: '0.1', id: 'formula_balance', name: '五阶段配方版本与用量平衡',
  purpose: '按五阶段组分计算显式平衡组分，校验后冻结该配方版本；开发演示不代表生产适用性。',
  apps: [{ id: 'formulas', name: '配方版本', description: '保存配方族、版本、稳定组分身份和计算结果。新版本建立草稿，已冻结版本不原位修改。',
    fields: [keyField(), textField('family', '配方族', { required: true, maxLength: 32 }), numberField('version', '版本号', 0, { required: true, minValue: '1', maxValue: '999999' }), textField('product', '产品名称', { required: true, maxLength: 128 }), numberField('total_percent', '总比例（%）', 3, { required: true }), choiceField('state', '状态', ['草稿', '已冻结']), tableField('composition', '五阶段组分', [lineField(), textField('material', '材料代号', { required: true, maxLength: 128 }), choiceField('phase', '阶段', phases), choiceField('role', '组分角色', ['普通', '平衡']), numberField('dosage', '比例（%）', 3, { required: true })])],
    acceptance: ['平衡组分由实际动作计算，合计精确等于100%。', '负数、单项独占及超量不得产生冻结结果。', '相同动作重复不修改结果，新的配方须使用不同版本。'] }],
  initial_schema: closedObject({ formulas: { type: 'array', minItems: 1, maxItems: 20, items: input } }),
  rules: [
    { id: 'F01', classification: 'source-observed', statement: '非平衡组分不得为负或单项等于总比例。' },
    { id: 'F02', classification: 'source-observed', statement: '非平衡合计不得超过总比例，平衡组分取差额。' },
    { id: 'F03', classification: 'new-design', statement: '固定总比例100%，以千分之一百分点精确计算。' },
    { id: 'F04', classification: 'new-design', statement: '稳定行身份和唯一A阶段平衡组分，空及非数值比例拒绝。' },
    { id: 'F05', classification: 'new-design', statement: '唯一族版本，校验后冻结版本，修改通过新版本表达。' },
  ],
  actions: [{ id: 'formula.balance', payload_schema: input, write_roles: ['formulas'], create_roles: [], write_fields: { formulas: ['composition', 'state'] }, maximum_changes: 1, rule_ids: ['F01', 'F02', 'F03', 'F04', 'F05'] }],
};
export function prepare(payload) { return payload.formulas.map((value) => create('formulas', recordFromInput(value))); }
export function plan(command, context) {
  return decide(() => {
    requireBusiness(command.action_id === 'formula.balance', 'unsupported-formula-action');
    const wanted = recordFromInput(command.payload), source = uniqueFact(context, 'formulas', command.source_key);
    requireBusiness(wanted.record_key === command.source_key && source.record.record_key === wanted.record_key, 'formula-input-key-mismatch');
    requireBusiness(source.record.state === '草稿', 'formula-version-frozen');
    for (const field of ['family', 'version', 'product', 'total_percent']) requireBusiness(source.record[field] === wanted[field], 'formula-input-drift');
    requireBusiness(source.record.composition.length === wanted.composition.length, 'formula-input-drift');
    uniqueValues(source.record.composition.map((row) => row.line_key));
    const byKey = new Map(source.record.composition.map((row) => [row.line_key, row]));
    for (const row of wanted.composition) {
      const actual = byKey.get(row.line_key);
      requireBusiness(actual && ['material', 'phase', 'role'].every((key) => actual[key] === row[key]), 'formula-input-drift');
      if (row.role === '普通') requireBusiness(actual.dosage === row.dosage, 'formula-input-drift');
    }
    const balancers = wanted.composition.filter((row) => row.role === '平衡');
    requireBusiness(balancers.length === 1 && balancers[0].phase === 'A', 'invalid-balancing-component');
    let sum = 0n;
    for (const row of wanted.composition.filter((entry) => entry.role === '普通')) {
      const amount = decimal(row.dosage, 3);
      requireBusiness(amount >= 0n && amount !== 100000n, 'invalid-component-dosage');
      sum += amount;
    }
    requireBusiness(sum <= 100000n, 'formula-total-exceeded');
    const composition = source.record.composition.map((row) => row.role === '平衡' ? { ...row, dosage: formatted(100000n - sum, 3) } : structuredClone(row));
    return [update('formulas', source, { composition, state: '已冻结' })];
  });
}
