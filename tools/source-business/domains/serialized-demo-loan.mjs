import { closedObject, keySchema, keyField, lineField, textField, numberField, choiceField, tableField, requireBusiness, decide, digest, canonical, uniqueFact, uniqueValues, facts, businessDate, create, update } from '../pure.mjs';

const text = { type: 'string', minLength: 1, maxLength: 255, pattern: '\\S' }, optionalText = { type: 'string', maxLength: 255 }, serial = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$' }, integer = { type: 'string', pattern: '^[1-9][0-9]{0,8}$' }, hash = { type: 'string', pattern: '^[a-f0-9]{64}$' }, date = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }, type = { enum: ['external', 'deployment'] };
const tx = (code, required = true) => textField(code, code, { required });
const iv = (code) => numberField(code, code, 0, { required: true, minValue: '0', maxValue: '999999999' });
const dt = (code) => ({ code, label: code, type: 'DATE' });
const select = (r, keys) => Object.fromEntries(keys.map((key) => [key, r[key]]));
const device = closedObject({ line_key: keySchema, serial_number: serial }), boundDevice = closedObject({ line_key: keySchema, serial_number: serial, equipment_key: keySchema });
const array = (items, maxItems = 20) => ({ type: 'array', minItems: 1, maxItems, items });
const equipmentDigest = (r) => digest(select(r, ['record_key', 'serial_number', 'model_name', 'home_location']));
const deviceInputs = (r) => [...r.items].sort((a, b) => a.line_key.localeCompare(b.line_key)).map((row) => select(row, ['line_key', 'serial_number']));
const loanDigest = (r) => digest({ ...select(r, ['record_key', 'borrower_label', 'purpose', 'lending_type', 'issue_location']), items: deviceInputs(r) });
const stateFor = (r) => r.lending_type === 'deployment' ? 'deployed' : 'external';
const rules = [
  { id: 'L01', classification: 'source-observed', statement: '按SN借设备，要求出库位置，关联借单并区分普通外借与长期投放；归还恢复可借并写日期。' },
  { id: 'L02', classification: 'new-design', statement: '唯一精确区分大小写SN，每台仅一个活动借单，数量只取0或1，双向关联完整验证并共同提交。' },
  { id: 'L03', classification: 'new-design', statement: '固定输入摘要与稳定行身份，整单最多5台；日期不得早于前次归还或本次借出。' },
  { id: 'L04', classification: 'new-design', statement: '归还保留历史关联，后续借用使用另一草稿；共同执行器核对历史重放，不再次加减数量。' },
];
const action = (id, payload_schema) => ({ id, payload_schema, write_roles: ['equipment', 'loan'], create_roles: [], write_fields: { equipment: ['state', 'available_quantity', 'active_loan_key', 'last_issue_date', 'last_return_date'], loan: ['state', 'business_version', 'issued_date', 'returned_date', 'items'] }, maximum_changes: 6, rule_ids: rules.map((r) => r.id) });
export const definition = {
  schema_version: '0.1', id: 'serialized_demo_loan', name: '序列化样机借出与归还', purpose: '以唯一SN设备的保管关系演示借还，不代表物流或维修完成。',
  apps: [
    { id: 'equipment', name: '样机设备', description: '身份固定且每台至多一笔活动借用。', fields: [keyField(), textField('serial_number', 'serial_number', { required: true, unique: true, maxLength: 64 }), tx('model_name'), tx('home_location'), choiceField('state', 'state', ['available', 'external', 'deployed']), numberField('available_quantity', 'available_quantity', 0, { required: true, minValue: '0', maxValue: '1' }), tx('active_loan_key', false), dt('last_issue_date'), dt('last_return_date'), iv('input_version'), tx('input_digest')], acceptance: ['数量与状态一致，SN精确唯一。'] },
    { id: 'loan', name: '借用单', description: '稳定输入行及整单借出归还，保留历史设备绑定。', fields: [keyField(), tx('borrower_label'), tx('purpose'), choiceField('lending_type', 'lending_type', type.enum), tx('issue_location', false), iv('input_version'), tx('input_digest'), choiceField('state', 'state', ['draft', 'issued', 'returned']), iv('business_version'), dt('issued_date'), dt('returned_date'), tableField('items', 'items', [lineField(), textField('serial_number', 'serial_number', { required: true, maxLength: 64 }), tx('equipment_key', false)])], acceptance: ['一台不可重复借出，整单归还后才释放设备。'] },
  ],
  initial_schema: closedObject({ equipment: array(closedObject({ record_key: keySchema, serial_number: serial, model_name: text, home_location: text })), loans: array(closedObject({ record_key: keySchema, borrower_label: text, purpose: text, lending_type: type, issue_location: optionalText, items: array(device, 5) })) }), rules,
  actions: [action('loan.issue', closedObject({ loan_input_version: integer, loan_input_digest: hash, lending_type: type, issue_location: optionalText, issued_date: date, devices: array(device, 5) })), action('loan.return', closedObject({ loan_input_version: integer, loan_input_digest: hash, issued_date: date, returned_date: date, devices: array(boundDevice, 5) }))],
};
export function prepare(payload) {
  uniqueValues(payload.equipment.map((r) => r.record_key)); uniqueValues(payload.equipment.map((r) => r.serial_number), 'duplicate-equipment-serial'); uniqueValues(payload.loans.map((r) => r.record_key));
  for (const loan of payload.loans) uniqueValues(loan.items.map((row) => row.line_key));
  return [...payload.equipment.map((r) => create('equipment', { ...r, state: 'available', available_quantity: '1', active_loan_key: '', last_issue_date: '', last_return_date: '', input_version: '1', input_digest: equipmentDigest(r) })), ...payload.loans.map((r) => create('loan', { ...r, items: r.items.map((row) => ({ ...row, equipment_key: '' })), input_version: '1', input_digest: loanDigest(r), state: 'draft', business_version: '0', issued_date: '', returned_date: '' }))];
}
function consistent(context) {
  uniqueValues(facts(context, 'equipment').map((r) => r.record.record_key)); uniqueValues(context.equipment.map((r) => r.record.serial_number), 'duplicate-equipment-serial'); uniqueValues(facts(context, 'loan').map((r) => r.record.record_key));
  for (const { record: loan } of context.loan) {
    uniqueValues(loan.items.map((r) => r.line_key)); requireBusiness(loan.items.length >= 1 && loan.items.length <= 5 && loan.input_version === '1' && loan.input_digest === loanDigest(loan), 'loan-input-drift');
    const expected = { draft: '0', issued: '1', returned: '2' }[loan.state]; requireBusiness(expected !== undefined && loan.business_version === expected, 'loan-state-inconsistent');
    if (loan.state === 'draft') requireBusiness(loan.issued_date === '' && loan.returned_date === '' && loan.items.every((row) => row.equipment_key === ''), 'loan-draft-inconsistent');
    else {
      businessDate(loan.issued_date); uniqueValues(loan.items.map((r) => r.serial_number), 'duplicate-loan-serial');
      requireBusiness(/\S/.test(loan.issue_location), 'loan-issue-location-required');
      if (loan.state === 'returned') { businessDate(loan.returned_date); requireBusiness(loan.returned_date >= loan.issued_date, 'loan-date-order'); } else requireBusiness(loan.returned_date === '', 'loan-state-inconsistent');
      for (const row of loan.items) { const equipment = uniqueFact(context, 'equipment', row.equipment_key).record; requireBusiness(equipment.serial_number === row.serial_number, 'loan-equipment-binding-mismatch'); if (loan.state === 'issued') requireBusiness(equipment.active_loan_key === loan.record_key && equipment.state === stateFor(loan) && equipment.available_quantity === '0' && equipment.last_issue_date === loan.issued_date, 'loan-active-binding-inconsistent'); }
    }
  }
  for (const { record: equipment } of context.equipment) {
    requireBusiness(equipment.input_version === '1' && equipment.input_digest === equipmentDigest(equipment), 'equipment-input-drift');
    if (equipment.last_issue_date) businessDate(equipment.last_issue_date); if (equipment.last_return_date) businessDate(equipment.last_return_date);
    const active = context.loan.filter((entity) => entity.record.state === 'issued' && entity.record.items.some((row) => row.equipment_key === equipment.record_key));
    if (equipment.state === 'available') requireBusiness(equipment.available_quantity === '1' && equipment.active_loan_key === '' && active.length === 0 && (!equipment.last_issue_date || equipment.last_return_date >= equipment.last_issue_date), 'equipment-available-inconsistent');
    else { const loan = uniqueFact(context, 'loan', equipment.active_loan_key).record; requireBusiness(['external', 'deployed'].includes(equipment.state) && equipment.available_quantity === '0' && active.length === 1 && loan.state === 'issued' && loan.items.filter((r) => r.equipment_key === equipment.record_key).length === 1 && equipment.state === stateFor(loan) && (!equipment.last_return_date || equipment.last_return_date <= equipment.last_issue_date), 'equipment-active-inconsistent'); }
  }
}
export function plan(command, context) {
  return decide(() => {
    requireBusiness(definition.actions.some((a) => a.id === command.action_id), 'unsupported-loan-action'); consistent(context);
    const loan = uniqueFact(context, 'loan', command.source_key), row = loan.record, p = command.payload;
    requireBusiness(p.loan_input_version === row.input_version && p.loan_input_digest === row.input_digest, 'loan-input-mismatch'); uniqueValues(p.devices.map((r) => r.line_key));
    const sort = (rows) => [...rows].sort((a, b) => a.line_key.localeCompare(b.line_key)); const issuing = command.action_id === 'loan.issue';
    requireBusiness(canonical(sort(p.devices)) === canonical(issuing ? deviceInputs(row) : sort(row.items)), 'loan-device-input-mismatch');
    const changes = [];
    if (issuing) {
      requireBusiness(row.state === 'draft' && row.business_version === '0', 'loan-not-draft'); requireBusiness(p.lending_type === row.lending_type && p.issue_location === row.issue_location, 'loan-input-mismatch'); requireBusiness(/\S/.test(row.issue_location), 'loan-issue-location-required'); uniqueValues(row.items.map((r) => r.serial_number), 'duplicate-loan-serial'); businessDate(p.issued_date);
      const items = row.items.map((item) => {
        const found = context.equipment.filter((r) => r.record.serial_number === item.serial_number); requireBusiness(found.length === 1, found.length ? 'ambiguous-equipment-serial' : 'unknown-equipment-serial'); const equipment = found[0], current = equipment.record;
        requireBusiness(current.state === 'available' && current.available_quantity === '1' && current.active_loan_key === '', 'equipment-unavailable'); requireBusiness(!current.last_return_date || p.issued_date >= current.last_return_date, 'loan-date-order');
        changes.push(update('equipment', equipment, { state: stateFor(row), available_quantity: '0', active_loan_key: row.record_key, last_issue_date: p.issued_date })); return { ...item, equipment_key: current.record_key };
      });
      changes.push(update('loan', loan, { items, state: 'issued', business_version: '1', issued_date: p.issued_date }));
    } else {
      requireBusiness(row.state === 'issued' && row.business_version === '1', 'loan-not-issued'); requireBusiness(p.issued_date === row.issued_date, 'loan-issued-date-mismatch'); businessDate(p.returned_date); requireBusiness(p.returned_date >= row.issued_date, 'loan-date-order');
      for (const item of row.items) { const equipment = uniqueFact(context, 'equipment', item.equipment_key); requireBusiness(equipment.record.active_loan_key === row.record_key && equipment.record.state === stateFor(row) && equipment.record.available_quantity === '0', 'loan-return-binding-mismatch'); changes.push(update('equipment', equipment, { state: 'available', available_quantity: '1', active_loan_key: '', last_return_date: p.returned_date })); }
      changes.push(update('loan', loan, { state: 'returned', business_version: '2', returned_date: p.returned_date }));
    }
    return changes;
  });
}
