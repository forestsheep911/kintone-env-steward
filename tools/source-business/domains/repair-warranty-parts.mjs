import { closedObject, keySchema, decimalSchema, keyField, lineField, textField, numberField, choiceField, tableField, requireBusiness, decide, digest, canonical, decimal, formatted, facts, uniqueFact, uniqueValues, create, update, businessDate, addMonths } from '../pure.mjs';

const text = { type: 'string', minLength: 1, maxLength: 128 }, hash = { type: 'string', pattern: '^[a-f0-9]{64}$' }, date = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }, years = { type: 'integer', minimum: 0, maximum: 20 }, round = { type: 'integer', minimum: 1, maximum: 2 };
const quantity = { type: 'string', pattern: '^(0|[1-9][0-9]{0,8})(\\.[0-9]{1,3})?$' };
const line = closedObject({ line_key: keySchema, part_code: text, part_model: { type: 'string', maxLength: 128 }, part_name: text, quantity }, ['line_key', 'part_code', 'part_name', 'quantity']);
const lines = { type: 'array', minItems: 1, maxItems: 10, items: line };
const caseInput = closedObject({ record_key: keySchema, product_name: text, serial_number: text, purchase_date: date, warranty_years: years, accepted_date: date });
const dateField = (code) => ({ code, label: code, type: 'DATE' });
const partFields = () => [lineField(), textField('part_code', '配件代码', { required: true, maxLength: 128 }), textField('part_model', '配件型号', { maxLength: 128 }), textField('part_name', '配件名称', { required: true, maxLength: 128 }), numberField('quantity', '数量', 3, { required: true, minValue: '0', maxValue: '999999999' })];
export const roundKey = (caseKey, roundNumber) => digest({ case_key: caseKey, round_number: String(roundNumber) });
function normalizedLines(values) {
  uniqueValues(values.map((value) => value.line_key)); requireBusiness(values.length >= 1 && values.length <= 10, 'parts-line-limit');
  return values.map((value) => { const q = decimal(value.quantity, 3); requireBusiness(q > 0n && q <= 999999999000n && value.part_code.trim() && value.part_name.trim(), 'invalid-parts-line'); return { line_key: value.line_key, part_code: value.part_code, part_model: value.part_model ?? '', part_name: value.part_name, quantity: formatted(q, 3) }; }).sort((a, b) => a.line_key.localeCompare(b.line_key, 'en'));
}
export const demandDigest = (values) => digest(normalizedLines(values));
const roundPayload = { case_key: keySchema, round_key: keySchema, round_number: round, demand_version: { const: 1 }, demand_digest: hash };
export const definition = {
  schema_version: '0.1', id: 'repair_warranty_parts', name: '维修案件保修判定与配件需求一致性', purpose: '冻结受理日保修判断，独立生成并确认两轮配件准备；不代表发运、扣库或维修完成。',
  apps: [
    { id: 'repair_case', name: '维修案件', description: '受理事实及不可重算的保修依据。', fields: [keyField(), ...['product_name', 'serial_number'].map((code) => textField(code, code, { required: true, maxLength: 128 })), { ...dateField('purchase_date'), required: true }, numberField('warranty_years', '保修年数', 0, { required: true, minValue: '0', maxValue: '20' }), { ...dateField('accepted_date'), required: true }, choiceField('state', '登记状态', ['unregistered', 'registered']), dateField('warranty_end_date'), choiceField('warranty_result', '保修结果', ['unknown', 'in_warranty', 'out_of_warranty']), dateField('registered_date'), textField('basis_digest', '依据摘要', { maxLength: 64 })], acceptance: ['到期当日保内，受理日冻结。'] },
    { id: 'parts_round', name: '配件需求轮次', description: '两轮分别保留需求和准备，不合并、不冒充发货。', fields: [keyField(), textField('case_key', '案件编号', { required: true, maxLength: 64 }), numberField('round_number', '轮次', 0, { required: true, minValue: '1', maxValue: '2' }), numberField('demand_version', '需求版本', 0, { required: true, minValue: '1', maxValue: '1' }), choiceField('state', '状态', ['draft', 'prepared', 'confirmed']), textField('demand_digest', '需求摘要', { required: true, maxLength: 64 }), textField('prepared_digest', '准备摘要', { maxLength: 64 }), dateField('prepared_date'), dateField('confirmed_date'), tableField('part_lines', '需求及准备', [...partFields(), textField('prepared_part_code', '准备代码', { maxLength: 128 }), textField('prepared_part_model', '准备型号', { maxLength: 128 }), textField('prepared_part_name', '准备名称', { maxLength: 128 }), numberField('prepared_quantity', '准备数量', 3, { minValue: '0', maxValue: '999999999' })])], acceptance: ['稳定行身份及定点数量逐行一致。'] },
  ],
  initial_schema: closedObject({ cases: { type: 'array', maxItems: 5, items: caseInput }, rounds: { type: 'array', maxItems: 10, items: closedObject({ case_key: keySchema, round_number: round, demand_lines: { ...lines, items: { ...line, properties: { ...line.properties, quantity: decimalSchema(3) } } } }) } }),
  rules: [
    { id: 'R01', classification: 'source-observed', statement: '购机日加整数年到期，到期当日保内。' },
    { id: 'R02', classification: 'source-observed', statement: '配件代码须有数量，一次和二次需求分别与准备一致。' },
    { id: 'R03', classification: 'new-design', statement: '冻结受理日替代运行日，公历闰日截月末，明确保修依据摘要。' },
    { id: 'R04', classification: 'new-design', statement: '单表按稳定行分别保存需求与准备字段，按数值比较、数量正数、确认不可变；操作者由中央审计记录。' },
  ],
  actions: [
    { id: 'repair.register', payload_schema: closedObject({ case_key: keySchema, purchase_date: date, warranty_years: years, accepted_date: date }), write_roles: ['repair_case'], create_roles: [], write_fields: { repair_case: ['state', 'warranty_end_date', 'warranty_result', 'registered_date', 'basis_digest'] }, maximum_changes: 1, rule_ids: ['R01', 'R03'] },
    { id: 'parts.prepare', payload_schema: closedObject(roundPayload), write_roles: ['parts_round'], create_roles: [], write_fields: { parts_round: ['state', 'prepared_digest', 'prepared_date', 'part_lines'] }, maximum_changes: 1, rule_ids: ['R02', 'R04'] },
    { id: 'parts.confirm', payload_schema: closedObject({ ...roundPayload, prepared_lines: lines }), write_roles: ['parts_round'], create_roles: [], write_fields: { parts_round: ['state', 'confirmed_date'] }, maximum_changes: 1, rule_ids: ['R02', 'R04'] },
  ],
};
const basis = (record) => ({ purchase_date: record.purchase_date, warranty_years: record.warranty_years, accepted_date: record.accepted_date, policy: 'intake-inclusive-calendar-clamp-0.1' });
function checkDates(record) { businessDate(record.purchase_date); businessDate(record.accepted_date); requireBusiness(record.accepted_date >= record.purchase_date, 'intake-before-purchase'); }
export function prepare(payload) {
  uniqueValues(payload.cases.map((entry) => entry.record_key)); uniqueValues(payload.rounds.map((entry) => roundKey(entry.case_key, entry.round_number)));
  const knownRounds = new Set(payload.rounds.map((entry) => roundKey(entry.case_key, entry.round_number)));
  for (const entry of payload.rounds) if (entry.round_number === 2 && payload.cases.some((value) => value.record_key === entry.case_key)) requireBusiness(knownRounds.has(roundKey(entry.case_key, 1)), 'first-round-missing');
  return [...payload.cases.map((value) => { checkDates(value); return create('repair_case', { ...value, warranty_years: String(value.warranty_years), state: 'unregistered', warranty_end_date: '', warranty_result: 'unknown', registered_date: '', basis_digest: '' }); }), ...payload.rounds.map((value) => { const demand_lines = normalizedLines(value.demand_lines); return create('parts_round', { record_key: roundKey(value.case_key, value.round_number), case_key: value.case_key, round_number: String(value.round_number), demand_version: '1', state: 'draft', demand_digest: digest(demand_lines), prepared_digest: '', prepared_date: '', confirmed_date: '', part_lines: demand_lines.map((row) => ({ ...row, prepared_part_code: '', prepared_part_model: '', prepared_part_name: '', prepared_quantity: '' })) }); })];
}
function preparedLines(record) { return normalizedLines(record.part_lines.map((row) => ({ line_key: row.line_key, part_code: row.prepared_part_code, part_model: row.prepared_part_model, part_name: row.prepared_part_name, quantity: row.prepared_quantity }))); }
function integrity(context) {
  uniqueValues(facts(context, 'repair_case').map((entry) => entry.record.record_key)); uniqueValues(facts(context, 'parts_round').map((entry) => entry.record.record_key));
  for (const { record } of facts(context, 'repair_case')) {
    checkDates(record);
    if (record.state === 'registered') { const end = addMonths(record.purchase_date, Number(record.warranty_years) * 12); requireBusiness(record.warranty_end_date === end && record.warranty_result === (record.accepted_date <= end ? 'in_warranty' : 'out_of_warranty') && record.basis_digest === digest(basis(record)) && businessDate(record.registered_date) >= record.accepted_date, 'warranty-basis-inconsistent'); }
  }
  for (const { record } of facts(context, 'parts_round')) {
    uniqueFact(context, 'repair_case', record.case_key); requireBusiness(record.record_key === roundKey(record.case_key, record.round_number) && record.demand_version === '1', 'round-identity-mismatch');
    requireBusiness(record.demand_digest === demandDigest(record.part_lines), 'demand-digest-mismatch');
    if (record.round_number === '2') uniqueFact(context, 'parts_round', roundKey(record.case_key, 1));
    if (record.state !== 'draft') requireBusiness(canonical(preparedLines(record)) === canonical(normalizedLines(record.part_lines)) && record.prepared_digest === digest(preparedLines(record)), 'prepared-demand-mismatch');
    else requireBusiness(record.part_lines.every((row) => ['prepared_part_code', 'prepared_part_model', 'prepared_part_name', 'prepared_quantity'].every((field) => row[field] === '')) && !record.prepared_digest, 'draft-has-prepared-result');
  }
}
export function plan(command, context) {
  return decide(() => {
    integrity(context); businessDate(command.business_date);
    const p = command.payload, repair = uniqueFact(context, 'repair_case', p.case_key), c = repair.record;
    if (command.action_id === 'repair.register') {
      requireBusiness(command.source_key === p.case_key, 'repair-source-mismatch'); requireBusiness(c.state === 'unregistered', 'already-registered');
      requireBusiness(c.purchase_date === p.purchase_date && c.warranty_years === String(p.warranty_years) && c.accepted_date === p.accepted_date, 'repair-input-drift');
      requireBusiness(command.business_date >= c.accepted_date, 'registration-before-intake');
      const end = addMonths(c.purchase_date, Number(c.warranty_years) * 12);
      return [update('repair_case', repair, { state: 'registered', warranty_end_date: end, warranty_result: c.accepted_date <= end ? 'in_warranty' : 'out_of_warranty', registered_date: command.business_date, basis_digest: digest(basis(c)) })];
    }
    requireBusiness(['parts.prepare', 'parts.confirm'].includes(command.action_id), 'unsupported-repair-action'); requireBusiness(c.state === 'registered', 'case-not-registered');
    const entity = uniqueFact(context, 'parts_round', p.round_key), r = entity.record;
    requireBusiness(command.source_key === p.round_key && r.case_key === p.case_key && r.round_number === String(p.round_number) && r.demand_version === String(p.demand_version), 'parts-association-mismatch');
    requireBusiness(r.demand_digest === p.demand_digest, 'demand-input-drift');
    if (command.action_id === 'parts.prepare') { requireBusiness(r.state === 'draft', 'already-prepared'); return [update('parts_round', entity, { state: 'prepared', part_lines: r.part_lines.map((row) => ({ ...row, prepared_part_code: row.part_code, prepared_part_model: row.part_model, prepared_part_name: row.part_name, prepared_quantity: row.quantity })), prepared_digest: r.demand_digest, prepared_date: command.business_date })]; }
    requireBusiness(r.state === 'prepared', 'round-not-prepared'); requireBusiness(canonical(normalizedLines(p.prepared_lines)) === canonical(preparedLines(r)), 'prepared-snapshot-mismatch');
    requireBusiness(command.business_date >= r.prepared_date, 'confirmation-before-preparation');
    return [update('parts_round', entity, { state: 'confirmed', confirmed_date: command.business_date })];
  });
}
