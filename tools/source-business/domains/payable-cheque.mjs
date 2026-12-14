import { closedObject, keySchema, keyField, textField, numberField, choiceField, requireBusiness, decide, decimal, formatted, digest, uniqueFact, uniqueValues, facts, businessDate, create, update } from '../pure.mjs';

const text = { type: 'string', minLength: 1, maxLength: 255, pattern: '\\S' }, integer = { type: 'string', pattern: '^[1-9][0-9]{0,8}$' }, hash = { type: 'string', pattern: '^[a-f0-9]{64}$' }, date = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' };
const money = { type: 'string', pattern: '^(0|[1-9][0-9]{0,8})\\.[0-9]{2}$' };
const nf = (code) => numberField(code, code, 2, { required: true, minValue: '0', maxValue: '1000000000' });
const tx = (code, required = true) => textField(code, code, { required });
const dt = (code) => ({ code, label: code, type: 'DATE' });
const iv = (code) => numberField(code, code, 0, { required: true, minValue: '0', maxValue: '999999999' });
const select = (value, keys) => Object.fromEntries(keys.map((key) => [key, value[key]]));
const contractDigest = (record) => digest(select(record, ['record_key', 'title', 'currency', 'limit_amount']));
const chequeDigest = (record) => digest(select(record, ['record_key', 'contract_key', 'amount']));
const base = { contract_key: keySchema, cheque_input_version: integer, cheque_input_digest: hash, amount: money };
const rules = [
  { id: 'C01', classification: 'source-observed', statement: '开具前重读可用额，开具增加占用，兑付将占用转已付，作废只释放占用。' },
  { id: 'C02', classification: 'new-design', statement: 'CNY整数分，可用额等于固定额度减已付减占用，支票金额必须正数。' },
  { id: 'C03', classification: 'new-design', statement: '唯一合同关联、固定输入摘要、日期顺序及draft至issued至cashed或void的封闭状态机。' },
  { id: 'C04', classification: 'new-design', statement: '完整支票集合必须与每份合同累计一致，发现漂移拒绝，不顺手修复；共同提交且历史重放由共同执行器核对。' },
];
const owned = { contract: ['paid_amount', 'reserved_amount', 'available_amount'], cheque: ['state', 'business_version', 'issued_date', 'cashed_date', 'void_date', 'void_reason'] };
const action = (id, payload_schema) => ({ id, payload_schema, write_roles: ['contract', 'cheque'], create_roles: [], write_fields: owned, maximum_changes: 2, rule_ids: rules.map((r) => r.id) });
export const definition = {
  schema_version: '0.1', id: 'payable_cheque', name: '应付合同支票开具、兑付与作废', purpose: '开发演示支票开具占用、兑付转已付及作废释放，不代表银行清算。',
  apps: [
    { id: 'contract', name: '应付合同', description: '固定CNY额度及受控支票动作产生的资金累计。', fields: [keyField(), tx('title'), choiceField('currency', 'currency', ['CNY']), ...['limit_amount', 'paid_amount', 'reserved_amount', 'available_amount'].map(nf), iv('input_version'), tx('input_digest')], acceptance: ['累计与完整支票集合精确一致。'] },
    { id: 'cheque', name: '支票', description: '合成票据身份及封闭生命周期。', fields: [keyField(), tx('contract_key'), nf('amount'), choiceField('state', 'state', ['draft', 'issued', 'cashed', 'void']), iv('input_version'), tx('input_digest'), ...['issued_date', 'cashed_date', 'void_date'].map(dt), tx('void_reason', false), iv('business_version')], acceptance: ['终态不得再次开具或作废，金额及合同不可变。'] },
  ],
  initial_schema: closedObject({ contracts: { type: 'array', minItems: 1, maxItems: 20, items: closedObject({ record_key: keySchema, title: text, limit_amount: money }) }, cheques: { type: 'array', minItems: 1, maxItems: 20, items: closedObject({ record_key: keySchema, contract_key: keySchema, amount: money }) } }), rules,
  actions: [action('cheque.issue', closedObject({ ...base, contract_input_version: integer, contract_input_digest: hash, issued_date: date })), action('cheque.cash', closedObject({ ...base, issued_date: date, cashed_date: date })), action('cheque.void', closedObject({ ...base, issued_date: date, void_date: date, void_reason: text }))],
};
export function prepare(payload) {
  uniqueValues(payload.contracts.map((r) => r.record_key)); uniqueValues(payload.cheques.map((r) => r.record_key));
  for (const row of payload.cheques) requireBusiness(payload.contracts.filter((c) => c.record_key === row.contract_key).length === 1, 'cheque-contract-missing');
  return [...payload.contracts.map((value) => { const record = { ...value, currency: 'CNY', paid_amount: '0.00', reserved_amount: '0.00', available_amount: value.limit_amount, input_version: '1' }; return create('contract', { ...record, input_digest: contractDigest(record) }); }), ...payload.cheques.map((value) => create('cheque', { ...value, state: 'draft', input_version: '1', input_digest: chequeDigest(value), issued_date: '', cashed_date: '', void_date: '', void_reason: '', business_version: '0' }))];
}
function consistent(context) {
  uniqueValues(facts(context, 'contract').map((r) => r.record.record_key)); uniqueValues(facts(context, 'cheque').map((r) => r.record.record_key));
  for (const { record: row } of context.cheque) {
    uniqueFact(context, 'contract', row.contract_key);
    requireBusiness(row.input_version === '1' && row.input_digest === chequeDigest(row), 'cheque-input-drift');
    const expected = { draft: ['0', false, false, false], issued: ['1', true, false, false], cashed: ['2', true, true, false], void: ['2', true, false, true] }[row.state];
    requireBusiness(expected && row.business_version === expected[0] && ['issued_date', 'cashed_date', 'void_date'].every((key, i) => Boolean(row[key]) === expected[i + 1]) && (row.state === 'void' ? /\S/.test(row.void_reason) : row.void_reason === ''), 'cheque-state-inconsistent');
    for (const key of ['issued_date', 'cashed_date', 'void_date']) if (row[key]) businessDate(row[key]);
    if (row.cashed_date || row.void_date) requireBusiness((row.cashed_date || row.void_date) >= row.issued_date, 'cheque-date-order');
    requireBusiness(new RegExp(money.pattern).test(row.amount) && (row.state === 'draft' || decimal(row.amount, 2) > 0n), 'cheque-amount-invalid');
  }
  for (const { record: row } of context.contract) {
    requireBusiness(row.currency === 'CNY' && new RegExp(money.pattern).test(row.limit_amount) && row.input_version === '1' && row.input_digest === contractDigest(row), 'contract-input-drift');
    const children = context.cheque.filter((r) => r.record.contract_key === row.record_key).map((r) => r.record);
    const sum = (state) => children.filter((r) => r.state === state).reduce((total, r) => total + decimal(r.amount, 2), 0n);
    const paid = sum('cashed'), reserved = sum('issued'), available = decimal(row.limit_amount, 2) - paid - reserved;
    requireBusiness(available >= 0n && row.paid_amount === formatted(paid, 2) && row.reserved_amount === formatted(reserved, 2) && row.available_amount === formatted(available, 2), 'contract-balance-inconsistent');
  }
}
export function plan(command, context) {
  return decide(() => {
    requireBusiness(definition.actions.some((a) => a.id === command.action_id), 'unsupported-cheque-action'); consistent(context);
    const cheque = uniqueFact(context, 'cheque', command.source_key), row = cheque.record, payload = command.payload, contract = uniqueFact(context, 'contract', row.contract_key), balance = contract.record;
    requireBusiness(payload.contract_key === row.contract_key && payload.cheque_input_version === row.input_version && payload.cheque_input_digest === row.input_digest && payload.amount === row.amount, 'cheque-association-or-input-mismatch');
    let paid = decimal(balance.paid_amount, 2), reserved = decimal(balance.reserved_amount, 2); const amount = decimal(row.amount, 2); let patch;
    if (command.action_id === 'cheque.issue') {
      requireBusiness(row.state === 'draft' && row.business_version === '0', 'cheque-not-draft');
      requireBusiness(payload.contract_input_version === balance.input_version && payload.contract_input_digest === balance.input_digest, 'contract-input-mismatch');
      requireBusiness(amount > 0n, 'cheque-positive-amount-required'); requireBusiness(amount <= decimal(balance.available_amount, 2), 'cheque-insufficient-available'); businessDate(payload.issued_date);
      reserved += amount; patch = { state: 'issued', business_version: '1', issued_date: payload.issued_date };
    } else {
      requireBusiness(row.state === 'issued' && row.business_version === '1', 'cheque-not-issued');
      requireBusiness(payload.issued_date === row.issued_date, 'cheque-issued-date-mismatch');
      const dateKey = command.action_id === 'cheque.cash' ? 'cashed_date' : 'void_date'; businessDate(payload[dateKey]); requireBusiness(payload[dateKey] >= row.issued_date, 'cheque-date-order');
      reserved -= amount; patch = { state: command.action_id === 'cheque.cash' ? 'cashed' : 'void', business_version: '2', [dateKey]: payload[dateKey] };
      if (command.action_id === 'cheque.cash') paid += amount;
      else { requireBusiness(/\S/.test(payload.void_reason), 'cheque-void-reason-required'); patch.void_reason = payload.void_reason; }
    }
    const available = decimal(balance.limit_amount, 2) - paid - reserved;
    requireBusiness(paid >= 0n && reserved >= 0n && available >= 0n, 'contract-balance-inconsistent');
    return [update('cheque', cheque, patch), update('contract', contract, { paid_amount: formatted(paid, 2), reserved_amount: formatted(reserved, 2), available_amount: formatted(available, 2) })];
  });
}
