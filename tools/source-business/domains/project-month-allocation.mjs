import { closedObject, keySchema, decimalSchema, keyField, lineField, textField, numberField, choiceField, tableField, requireBusiness, decide, decimal, formatted, digest, canonical, businessDate, facts, uniqueFact, uniqueValues, create, update } from '../pure.mjs';

const text = { type: 'string', minLength: 1, maxLength: 255, pattern: '\\S' };
const hash = { type: 'string', pattern: '^[a-f0-9]{64}$' }, integer = decimalSchema(0);
const date = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' };
const month = { type: 'string', pattern: '^[0-9]{4}-(0[1-9]|1[0-2])$' };
const row = closedObject({ line_key: keySchema, employee_key: keySchema, employee_label: text, allocation_rate: decimalSchema(3, true) });
const rows = (minimum) => ({ type: 'array', minItems: minimum, maxItems: 10, items: row });
const declarationInput = closedObject({ record_key: keySchema, project_key: keySchema, project_label: text, month, items: rows(1) });
const key = (code) => textField(code, code, { required: true, maxLength: 64 });
const num = (code, scale = 0) => numberField(code, code, scale, { required: true });
const optional = (code) => textField(code, code, { maxLength: 64 });
const contributionKey = (declaration, line) => digest(['project_month_allocation.contribution/0.1', declaration, line]);
const monthKey = (employee, value) => digest(['project_month_allocation.employee_month/0.1', employee, value]);
const sorted = (items) => [...items].sort((a, b) => a.line_key.localeCompare(b.line_key, 'en'));
const inputDigest = (record) => digest({ record_key: record.record_key, project_key: record.project_key, project_label: record.project_label, month: record.month, items: sorted(record.items) });
function checkRows(items, validateRate = false) {
  requireBusiness(items.length <= 10, 'allocation-row-limit'); uniqueValues(items.map((item) => item.line_key), 'duplicate-line-key');
  for (const item of items) {
    const rate = decimal(item.allocation_rate, 3);
    requireBusiness(rate >= -1000000n && rate <= 1000000n, 'allocation-draft-range');
    if (validateRate) requireBusiness(rate >= 0n && rate <= 100000n, 'allocation-rate-out-of-range');
  }
}
function labels(declarations) {
  const employees = new Map(), projects = new Map();
  function bind(map, keyValue, label) { requireBusiness(!map.has(keyValue) || map.get(keyValue) === label, 'allocation-label-conflict'); map.set(keyValue, label); }
  for (const record of declarations) { bind(projects, record.project_key, record.project_label); for (const item of record.items) bind(employees, item.employee_key, item.employee_label); }
  return employees;
}
function summary(employee, employeeLabel, value, contributions) {
  const active = contributions.filter((record) => record.state === 'active' && record.employee_key === employee && record.month === value).sort((a, b) => a.record_key.localeCompare(b.record_key, 'en'));
  const total = active.reduce((sum, record) => sum + decimal(record.allocation_rate, 3), 0n);
  requireBusiness(total <= 999999999999n, 'allocation-summary-overflow');
  return { record_key: monthKey(employee, value), employee_key: employee, employee_label: employeeLabel, month: value, total_rate: formatted(total, 3), unallocated_rate: formatted(100000n - total, 3), contribution_count: String(active.length), basis_digest: digest(active.map(({ record_key, allocation_rate, source_version, source_input_digest }) => ({ record_key, allocation_rate, source_version, source_input_digest }))) };
}
function integrity(context) {
  const declarations = facts(context, 'declaration'), contributions = facts(context, 'contribution'), summaries = facts(context, 'employee_month');
  for (const list of [declarations, contributions, summaries]) uniqueValues(list.map((entity) => entity.record.record_key));
  const employeeLabels = labels(declarations.map((entity) => entity.record));
  for (const entity of declarations) {
    const record = entity.record; checkRows(record.items); businessDate(`${record.month}-01`);
    requireBusiness(record.input_digest === inputDigest(record), 'allocation-input-integrity');
    const related = contributions.filter((item) => item.record.declaration_key === record.record_key);
    if (record.state === 'draft') requireBusiness(record.items.length >= 1 && related.length === 0 && record.input_version === '1' && record.collected_version === '0' && record.collected_digest === '' && record.collected_date === '' && record.superseded_version === '0', 'allocation-draft-integrity');
    else {
      requireBusiness(record.state === 'collected' && record.collected_version === record.input_version && record.collected_digest === record.input_digest, 'allocation-collected-integrity');
      businessDate(record.collected_date); checkRows(record.items, true);
      requireBusiness(record.collected_date >= `${record.month}-01`, 'allocation-date-before-month');
      requireBusiness(BigInt(record.superseded_version) === BigInt(record.input_version) - 1n, 'allocation-version-integrity');
      for (const item of record.items) {
        const contribution = related.filter((value) => value.record.line_key === item.line_key);
        requireBusiness(contribution.length === 1 && contribution[0].record.state === 'active', 'allocation-missing-contribution');
        const expected = contributionRecord(record, item);
        requireBusiness(canonical(contribution[0].record) === canonical(expected), 'allocation-contribution-integrity');
      }
    }
  }
  for (const entity of contributions) {
    const record = entity.record, declaration = uniqueFact(context, 'declaration', record.declaration_key).record;
    requireBusiness(declaration.state === 'collected' && record.record_key === contributionKey(record.declaration_key, record.line_key) && record.project_key === declaration.project_key && record.month === declaration.month, 'allocation-contribution-association');
    requireBusiness(record.source_version !== '0' && BigInt(record.source_version) <= BigInt(declaration.input_version), 'allocation-version-integrity');
    requireBusiness(!employeeLabels.has(record.employee_key) || employeeLabels.get(record.employee_key) === record.employee_label, 'allocation-label-conflict'); employeeLabels.set(record.employee_key, record.employee_label);
    const item = declaration.items.find((value) => value.line_key === record.line_key);
    if (record.state === 'active') requireBusiness(item && canonical(record) === canonical(contributionRecord(declaration, item)), 'allocation-contribution-integrity');
    else requireBusiness(record.state === 'inactive' && !item && record.allocation_rate === '0.000', 'allocation-inactive-integrity');
  }
  for (const entity of summaries) {
    const record = entity.record; businessDate(`${record.month}-01`);
    requireBusiness(!employeeLabels.has(record.employee_key) || employeeLabels.get(record.employee_key) === record.employee_label, 'allocation-label-conflict');
    requireBusiness(canonical(record) === canonical(summary(record.employee_key, record.employee_label, record.month, contributions.map((item) => item.record))), 'allocation-summary-integrity');
  }
  for (const entity of contributions) requireBusiness(summaries.some((item) => item.record.record_key === monthKey(entity.record.employee_key, entity.record.month)), 'allocation-missing-summary');
}
function contributionRecord(record, item) { return { record_key: contributionKey(record.record_key, item.line_key), declaration_key: record.record_key, line_key: item.line_key, employee_key: item.employee_key, employee_label: item.employee_label, project_key: record.project_key, month: record.month, allocation_rate: item.allocation_rate, state: 'active', source_version: record.input_version, source_input_digest: record.input_digest }; }
const apps = [
  { id: 'declaration', name: '项目月申报', description: '项目月输入和已归集版本。', fields: [keyField(), key('project_key'), textField('project_label', '项目名称', { required: true }), key('month'), num('input_version'), key('input_digest'), choiceField('state', '状态', ['draft', 'collected']), num('collected_version'), optional('collected_digest'), { code: 'collected_date', label: '归集日期', type: 'DATE' }, num('superseded_version'), tableField('items', '员工分配率', [lineField(), key('employee_key'), textField('employee_label', '员工名称', { required: true }), num('allocation_rate', 3)])], acceptance: ['来源稳定行形成可替换贡献。'] },
  { id: 'contribution', name: '分配贡献', description: '稳定行贡献及退役状态。', fields: [keyField(), ...['declaration_key', 'line_key', 'employee_key'].map(key), textField('employee_label', '员工名称', { required: true }), key('project_key'), key('month'), num('allocation_rate', 3), choiceField('state', '状态', ['active', 'inactive']), num('source_version'), key('source_input_digest')], acceptance: ['移除行停用归零，历史身份保留。'] },
  { id: 'employee_month', name: '员工月汇总', description: '全部活跃项目贡献的精确汇总。', fields: [keyField(), key('employee_key'), textField('employee_label', '员工名称', { required: true }), key('month'), num('total_rate', 3), num('unallocated_rate', 3), num('contribution_count'), key('basis_digest')], acceptance: ['员工月合计可超过100%，未分配率可负。'] },
];
const writeFields = Object.fromEntries(apps.map((app) => [app.id, app.fields.filter((field) => field.code !== 'record_key').map((field) => field.code)]));
export const definition = { schema_version: '0.1', id: 'project_month_allocation', name: '项目月度人员分配申报与汇总', purpose: '按稳定来源归集和替换人员分配率，不计算工资成本或模拟审批。', apps,
  initial_schema: closedObject({ declarations: { type: 'array', minItems: 1, maxItems: 20, items: declarationInput } }),
  rules: [{ id: 'A01', classification: 'source-observed', statement: '按年月及项目保留员工来源并拒绝多义汇总。' }, { id: 'A02', classification: 'new-design', statement: '稳定行替换贡献，移除行停用归零，旧新员工月同时重算。' }, { id: 'A03', classification: 'new-design', statement: '单行0至100%，千分位精度；员工月合计不设100%上限。' }, { id: 'A04', classification: 'new-design', statement: '冻结版本摘要、完整关联核对及无变化拒绝。' }],
  actions: [{ id: 'allocation.collect', payload_schema: closedObject({ input_version: integer, input_digest: hash, collected_date: date }), write_roles: apps.map((app) => app.id), create_roles: ['contribution', 'employee_month'], write_fields: writeFields, maximum_changes: 21, rule_ids: ['A01', 'A02', 'A03', 'A04'] }, { id: 'allocation.replace', payload_schema: closedObject({ expected_input_version: integer, expected_input_digest: hash, replacement_rows: rows(0), collected_date: date }), write_roles: apps.map((app) => app.id), create_roles: ['contribution', 'employee_month'], write_fields: writeFields, maximum_changes: 41, rule_ids: ['A01', 'A02', 'A03', 'A04'] }] };
export function prepare(payload) {
  uniqueValues(payload.declarations.map((record) => record.record_key)); labels(payload.declarations);
  return payload.declarations.map((value) => {
    checkRows(value.items); businessDate(`${value.month}-01`);
    const record = { ...structuredClone(value), input_version: '1', state: 'draft', collected_version: '0', collected_digest: '', collected_date: '', superseded_version: '0' };
    return create('declaration', { ...record, input_digest: inputDigest(record) });
  });
}
export function plan(command, context) { return decide(() => {
  integrity(context); requireBusiness(['allocation.collect', 'allocation.replace'].includes(command.action_id), 'unsupported-allocation-action');
  const source = uniqueFact(context, 'declaration', command.source_key), old = source.record, payload = command.payload, replace = command.action_id === 'allocation.replace';
  businessDate(payload.collected_date); requireBusiness(payload.collected_date <= businessDate(command.business_date) && payload.collected_date >= `${old.month}-01` && (!replace || payload.collected_date >= old.collected_date), 'allocation-invalid-collected-date');
  requireBusiness(old.state === (replace ? 'collected' : 'draft'), replace ? 'allocation-not-collected' : 'allocation-already-collected');
  requireBusiness(old.input_version === payload[replace ? 'expected_input_version' : 'input_version'] && old.input_digest === payload[replace ? 'expected_input_digest' : 'input_digest'], 'allocation-input-drift');
  const record = { ...old, items: structuredClone(replace ? payload.replacement_rows : old.items), input_version: replace ? String(BigInt(old.input_version) + 1n) : old.input_version };
  checkRows(record.items, true); labels(facts(context, 'declaration').map((entity) => entity === source ? record : entity.record));
  requireBusiness(BigInt(record.input_version) <= 999999999999n, 'allocation-version-exhausted');
  for (const item of record.items) for (const role of ['contribution', 'employee_month']) requireBusiness(facts(context, role).every((entity) => entity.record.employee_key !== item.employee_key || entity.record.employee_label === item.employee_label), 'allocation-label-conflict');
  record.input_digest = inputDigest(record); requireBusiness(!replace || record.input_digest !== old.input_digest, 'allocation-no-change');
  const changes = [], all = facts(context, 'contribution').map((entity) => structuredClone(entity.record)), affected = new Map();
  const affect = (item) => affected.set(monthKey(item.employee_key, record.month), item);
  for (const item of old.items) if (replace) affect(item);
  for (const item of record.items) affect(item);
  const nextByLine = new Map(record.items.map((item) => [item.line_key, item]));
  const oldContributions = facts(context, 'contribution').filter((entity) => entity.record.declaration_key === record.record_key);
  for (const entity of oldContributions) {
    const item = nextByLine.get(entity.record.line_key);
    if (!item && entity.record.state === 'inactive') continue;
    const next = item ? contributionRecord(record, item) : { ...entity.record, allocation_rate: '0.000', state: 'inactive', source_version: record.input_version, source_input_digest: record.input_digest };
    changes.push(update('contribution', entity, Object.fromEntries(Object.entries(next).filter(([field]) => field !== 'record_key')))); all[all.findIndex((value) => value.record_key === next.record_key)] = next; nextByLine.delete(entity.record.line_key);
  }
  for (const item of nextByLine.values()) { const next = contributionRecord(record, item); changes.push(create('contribution', next)); all.push(next); }
  for (const [recordKey, item] of affected) {
    const next = summary(item.employee_key, item.employee_label, record.month, all), existing = facts(context, 'employee_month').find((entity) => entity.record.record_key === recordKey);
    changes.push(existing ? update('employee_month', existing, Object.fromEntries(Object.entries(next).filter(([field]) => field !== 'record_key'))) : create('employee_month', next));
  }
  changes.push(update('declaration', source, { items: record.items, input_version: record.input_version, input_digest: record.input_digest, state: 'collected', collected_version: record.input_version, collected_digest: record.input_digest, collected_date: payload.collected_date, superseded_version: replace ? old.input_version : '0' }));
  return changes;
}); }
