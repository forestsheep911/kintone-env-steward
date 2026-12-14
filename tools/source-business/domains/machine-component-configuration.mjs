import { closedObject, keySchema, decimalSchema, keyField, lineField, textField, numberField, choiceField, tableField, requireBusiness, decide, digest, canonical, decimal, formatted, facts, uniqueFact, uniqueValues, create, update, businessDate } from '../pure.mjs';

const text = { type: 'string', minLength: 1, maxLength: 128 }, hash = { type: 'string', pattern: '^[a-f0-9]{64}$' }, version = { type: 'integer', minimum: 1, maximum: 999999 }, active = { enum: ['yes', 'no'] }, count = { type: 'string', pattern: '^([1-9][0-9]{0,2}|1000)$' };
const selection = closedObject({ line_key: keySchema, component_key: keySchema, selection_kind: { enum: ['standard', 'option'] } }), selections = { type: 'array', minItems: 1, maxItems: 20, items: selection };
const configProperties = { record_key: keySchema, configuration_key: keySchema, version_number: version, previous_configuration_key: keySchema, model_key: keySchema, ruleset_key: keySchema, machine_count: count, tax_mode: { enum: ['included', 'excluded'] }, tax_rate: decimalSchema(3), selections };
const configInput = closedObject(configProperties, Object.keys(configProperties).filter((key) => !['previous_configuration_key', 'tax_rate'].includes(key)));
const operands = { configuration_record_key: keySchema, configuration_key: keySchema, version_number: version, model_key: keySchema, ruleset_key: keySchema, rules_digest: hash, machine_count: count, tax_mode: { enum: ['included', 'excluded'] }, tax_rate: decimalSchema(3), selections };
const requiredOperands = Object.keys(operands).filter((key) => key !== 'tax_rate');
const dateField = (code) => ({ code, label: code, type: 'DATE' });
const issueCodes = ['zero_quantity', 'incompatible_model', 'prohibited_combination', 'tax_rate_missing', 'tax_rate_unexpected'];
const modelInput = closedObject({ record_key: keySchema, model_name: text, ruleset_key: keySchema, active });
const componentInput = closedObject({ record_key: keySchema, component_name: text, ruleset_key: keySchema, minimum_quantity: decimalSchema(3), active, allowed_models: { type: 'array', maxItems: 20, items: closedObject({ line_key: keySchema, model_key: keySchema }) } });
const prohibitionInput = closedObject({ ruleset_key: keySchema, source_component_key: keySchema, prohibited_component_key: keySchema, reason: text });
const normalizedSelections = (values) => { requireBusiness(values.length >= 1 && values.length <= 20, 'selection-count-limit'); uniqueValues(values.map((entry) => entry.line_key)); uniqueValues(values.map((entry) => entry.component_key)); return values.map((entry) => ({ line_key: entry.line_key, component_key: entry.component_key, selection_kind: entry.selection_kind })).sort((a, b) => a.line_key.localeCompare(b.line_key, 'en')); };
const selectionRows = (record) => record.selections.filter((row) => row.row_kind === 'selection');
const selectedOperands = (record) => ({ configuration_record_key: record.record_key, configuration_key: record.configuration_key, version_number: Number(record.version_number), model_key: record.model_key, ruleset_key: record.ruleset_key, machine_count: record.machine_count, tax_mode: record.tax_mode, tax_rate: record.tax_rate, selections: normalizedSelections(selectionRows(record)) });
function selectionRecord(row) { return { ...row, row_kind: 'selection', minimum_quantity: '', calculated_quantity: '', error_code: '', selection_line_key: '', related_component_key: '', detail: '' }; }
function taxRate(value) { if (value === undefined || value === '') return ''; const rate = decimal(value, 3); requireBusiness(rate >= 0n && rate <= 100000n, 'invalid-tax-rate'); return formatted(rate, 3); }
export const prohibitionKey = (record) => digest({ ruleset_key: record.ruleset_key, source_component_key: record.source_component_key, prohibited_component_key: record.prohibited_component_key });
export const rulesDigest = (context, ruleset) => digest(Object.fromEntries(['machine_model', 'component', 'prohibition'].map((role) => [role, facts(context, role).map((entry) => entry.record).filter((record) => record.ruleset_key === ruleset).map((record) => role === 'component' ? { ...record, allowed_models: [...record.allowed_models].sort((a, b) => a.line_key.localeCompare(b.line_key, 'en')) } : record).sort((a, b) => a.record_key.localeCompare(b.record_key, 'en'))])));
export const definition = {
  schema_version: '0.1', id: 'machine_component_configuration', name: '机型组件相容配置与报价准备', purpose: '检查最小量乘机台数、标准件禁止组合、允许机型及税选择，冻结配置事实；不计算价格或完整CPQ。',
  apps: [
    { id: 'machine_model', name: '机型', description: '规则集的合成机型主档。', fields: [keyField(), textField('model_name', '机型名称', { required: true, maxLength: 128 }), textField('ruleset_key', '规则集', { required: true, maxLength: 64 }), choiceField('active', '可用', ['yes', 'no'])], acceptance: ['目标机型必须存在且可用。'] },
    { id: 'component', name: '组件', description: '组件最小量及可选机型，空允许列表不限机型。', fields: [keyField(), textField('component_name', '组件名称', { required: true, maxLength: 128 }), textField('ruleset_key', '规则集', { required: true, maxLength: 64 }), numberField('minimum_quantity', '每台最小量', 3, { required: true, minValue: '0', maxValue: '999999999' }), choiceField('active', '可用', ['yes', 'no']), tableField('allowed_models', '允许机型', [lineField(), textField('model_key', '机型', { required: true, maxLength: 64 })])], acceptance: ['已存在组件的空允许列表不限机型，未知组件拒绝。'] },
    { id: 'prohibition', name: '禁止组合', description: '选择来源组件时不能同时选被禁止的标准组件。', fields: [keyField(), ...['ruleset_key', 'source_component_key', 'prohibited_component_key'].map((code) => textField(code, code, { required: true, maxLength: 64 })), textField('reason', '理由', { required: true, maxLength: 128 })], acceptance: ['有向关系只针对被禁止的标准组件。'] },
    { id: 'configuration', name: '配置版本', description: '草稿操作数、实际检查及冻结结果。', fields: [keyField(), textField('configuration_key', '配置族', { required: true, maxLength: 64 }), numberField('version_number', '版本', 0, { required: true, minValue: '1', maxValue: '999999' }), textField('previous_configuration_key', '前版', { maxLength: 64 }), ...['model_key', 'ruleset_key'].map((code) => textField(code, code, { required: true, maxLength: 64 })), numberField('machine_count', '机台数', 0, { required: true, minValue: '1', maxValue: '1000' }), choiceField('tax_mode', '税选择', ['included', 'excluded']), numberField('tax_rate', '税率百分数', 3, { minValue: '0', maxValue: '100' }), choiceField('state', '状态', ['draft', 'checked_pass', 'checked_fail', 'frozen']), ...['checked_rules_digest', 'check_digest'].map((code) => textField(code, code, { maxLength: 64 })), dateField('checked_date'), dateField('frozen_date'), numberField('issue_count', '问题数', 0, { required: true, minValue: '0', maxValue: '100' }), tableField('selections', '选择及检查问题', [lineField(), choiceField('row_kind', '行种类', ['selection', 'issue']), textField('component_key', '组件', { maxLength: 64 }), choiceField('selection_kind', '种类', ['standard', 'option'], false), numberField('minimum_quantity', '最小量', 3), numberField('calculated_quantity', '计算量', 3), choiceField('error_code', '问题', issueCodes, false), textField('selection_line_key', '选择行', { maxLength: 64 }), textField('related_component_key', '关联组件', { maxLength: 64 }), textField('detail', '说明', { maxLength: 128 })])], acceptance: ['通过后须重新核对主档和操作数才冻结。', '新版本为空白草稿，不复制旧结果。'] },
  ],
  initial_schema: closedObject({ models: { type: 'array', maxItems: 10, items: modelInput }, components: { type: 'array', maxItems: 20, items: componentInput }, prohibitions: { type: 'array', maxItems: 40, items: prohibitionInput }, configurations: { type: 'array', maxItems: 10, items: configInput } }),
  rules: [
    { id: 'M01', classification: 'source-observed', statement: '最小量乘机台数，选择量必须为正。' },
    { id: 'M02', classification: 'source-observed', statement: '有向禁止关系不能同时选择被禁止的标准件；允许列表非空时必须匹配机型，空列表不限。' },
    { id: 'M03', classification: 'source-observed', statement: '含税必须填写税率，不含税必须为空，数值零视为填写。' },
    { id: 'M04', classification: 'new-design', statement: '主档必须存在且可用、规则集一致、固定小数与范围；未知组件拒绝。' },
    { id: 'M05', classification: 'new-design', statement: '稳定配置版本、完整规则摘要和检查摘要、冻结前重算，单表按行种类分开选择和问题，不实现价格计算。' },
  ],
  actions: [
    { id: 'configuration.check', payload_schema: closedObject(operands, requiredOperands), write_roles: ['configuration'], create_roles: [], write_fields: { configuration: ['state', 'checked_rules_digest', 'check_digest', 'checked_date', 'selections', 'issue_count'] }, maximum_changes: 1, rule_ids: ['M01', 'M02', 'M03', 'M04', 'M05'] },
    { id: 'configuration.freeze', payload_schema: closedObject({ ...operands, expected_check_digest: hash }, [...requiredOperands, 'expected_check_digest']), write_roles: ['configuration'], create_roles: [], write_fields: { configuration: ['state', 'frozen_date'] }, maximum_changes: 1, rule_ids: ['M01', 'M02', 'M03', 'M04', 'M05'] },
  ],
};
export function prepare(payload) {
  const changes = [...payload.models.map((value) => create('machine_model', value)), ...payload.components.map((value) => { uniqueValues(value.allowed_models.map((entry) => entry.line_key)); uniqueValues(value.allowed_models.map((entry) => entry.model_key)); requireBusiness(decimal(value.minimum_quantity, 3) <= 999999999000n, 'quantity-overflow'); return create('component', value); }), ...payload.prohibitions.map((value) => create('prohibition', { record_key: prohibitionKey(value), ...value })), ...payload.configurations.map((value) => {
    requireBusiness(value.version_number === 1 ? !value.previous_configuration_key : !!value.previous_configuration_key, 'invalid-configuration-predecessor');
    const prior = payload.configurations.find((entry) => entry.record_key === value.previous_configuration_key);
    if (prior) requireBusiness(prior.configuration_key === value.configuration_key && prior.version_number + 1 === value.version_number, 'invalid-configuration-predecessor');
    return create('configuration', { ...value, version_number: String(value.version_number), previous_configuration_key: value.previous_configuration_key ?? '', tax_rate: taxRate(value.tax_rate), state: 'draft', checked_rules_digest: '', check_digest: '', checked_date: '', frozen_date: '', selections: normalizedSelections(value.selections).map((entry) => selectionRecord(entry)), issue_count: '0' });
  })];
  uniqueValues(changes.map((entry) => `${entry.role}/${entry.key}`)); uniqueValues(payload.configurations.map((entry) => `${entry.configuration_key}/${entry.version_number}`)); requireBusiness(changes.length <= 80, 'preparation-effect-limit');
  const available = Object.fromEntries(definition.apps.map((app) => [app.id, changes.filter((entry) => entry.role === app.id).map((entry) => ({ record: entry.record }))]));
  function internal(role, key, ruleset) { const entry = available[role].find((entity) => entity.record.record_key === key); if (entry) requireBusiness(entry.record.ruleset_key === ruleset, 'ruleset-mismatch'); }
  for (const value of payload.components) for (const allowed of value.allowed_models) internal('machine_model', allowed.model_key, value.ruleset_key);
  for (const value of payload.prohibitions) for (const key of [value.source_component_key, value.prohibited_component_key]) internal('component', key, value.ruleset_key);
  for (const value of payload.configurations) { internal('machine_model', value.model_key, value.ruleset_key); for (const row of value.selections) internal('component', row.component_key, value.ruleset_key); }
  return changes;
}
function integrity(context) {
  for (const role of ['machine_model', 'component', 'prohibition', 'configuration']) uniqueValues(facts(context, role).map((entry) => entry.record.record_key));
  function related(role, key, ruleset) { const value = uniqueFact(context, role, key).record; requireBusiness(value.ruleset_key === ruleset, 'ruleset-mismatch'); return value; }
  for (const { record: component } of facts(context, 'component')) { uniqueValues(component.allowed_models.map((entry) => entry.line_key)); uniqueValues(component.allowed_models.map((entry) => entry.model_key)); for (const allowed of component.allowed_models) related('machine_model', allowed.model_key, component.ruleset_key); }
  for (const { record } of facts(context, 'prohibition')) { requireBusiness(record.record_key === prohibitionKey(record), 'prohibition-identity-mismatch'); related('component', record.source_component_key, record.ruleset_key); related('component', record.prohibited_component_key, record.ruleset_key); }
  uniqueValues(facts(context, 'configuration').map((entry) => `${entry.record.configuration_key}/${entry.record.version_number}`));
  for (const { record } of facts(context, 'configuration')) {
    related('machine_model', record.model_key, record.ruleset_key); normalizedSelections(selectionRows(record)); for (const row of selectionRows(record)) related('component', row.component_key, record.ruleset_key);
    if (record.version_number === '1') requireBusiness(!record.previous_configuration_key, 'invalid-configuration-predecessor');
    else { const prior = uniqueFact(context, 'configuration', record.previous_configuration_key).record; requireBusiness(prior.configuration_key === record.configuration_key && Number(prior.version_number) + 1 === Number(record.version_number), 'invalid-configuration-predecessor'); }
  }
}
function evaluate(record, context) {
  const model = uniqueFact(context, 'machine_model', record.model_key).record; requireBusiness(model.active === 'yes', 'inactive-machine-model');
  const issues = [], add = (error_code, selection_line_key = '', related_component_key = '', detail = error_code) => issues.push({ error_code, selection_line_key, related_component_key, detail });
  const selections = normalizedSelections(selectionRows(record)).map((row) => {
    const component = uniqueFact(context, 'component', row.component_key).record; requireBusiness(component.active === 'yes', 'inactive-component');
    const minimum = decimal(component.minimum_quantity, 3), result = minimum * BigInt(record.machine_count); requireBusiness(minimum >= 0n && result <= 999999999000n, 'quantity-overflow');
    if (result === 0n) add('zero_quantity', row.line_key, row.component_key);
    if (component.allowed_models.length && !component.allowed_models.some((entry) => entry.model_key === record.model_key)) add('incompatible_model', row.line_key, row.component_key);
    return { ...selectionRecord(row), minimum_quantity: formatted(minimum, 3), calculated_quantity: formatted(result, 3) };
  });
  for (const { record: rule } of facts(context, 'prohibition').filter((entry) => entry.record.ruleset_key === record.ruleset_key)) {
    if (selections.some((entry) => entry.component_key === rule.source_component_key)) {
      const prohibited = selections.find((entry) => entry.component_key === rule.prohibited_component_key && entry.selection_kind === 'standard');
      if (prohibited) add('prohibited_combination', prohibited.line_key, rule.source_component_key, rule.reason);
    }
  }
  if (record.tax_mode === 'included' && record.tax_rate === '') add('tax_rate_missing');
  if (record.tax_mode === 'excluded' && record.tax_rate !== '') add('tax_rate_unexpected');
  requireBusiness(issues.length <= 100, 'issue-limit');
  const ordered = issues.sort((a, b) => canonical(a).localeCompare(canonical(b), 'en')).map((value) => ({ line_key: digest(value), ...value })); uniqueValues(ordered.map((entry) => entry.line_key));
  const rules = rulesDigest(context, record.ruleset_key), check = digest({ operands: selectedOperands(record), rules_digest: rules, selections, issues: ordered });
  const combined = [...selections, ...ordered.map((issue) => ({ ...issue, row_kind: 'issue', component_key: '', selection_kind: '', minimum_quantity: '', calculated_quantity: '' }))]; uniqueValues(combined.map((row) => row.line_key), 'configuration-line-key-collision');
  return { selections: combined, issue_count: String(ordered.length), checked_rules_digest: rules, check_digest: check, state: ordered.length ? 'checked_fail' : 'checked_pass' };
}
export function plan(command, context) {
  return decide(() => {
    integrity(context); businessDate(command.business_date);
    requireBusiness(['configuration.check', 'configuration.freeze'].includes(command.action_id), 'unsupported-configuration-action');
    const p = command.payload, entity = uniqueFact(context, 'configuration', p.configuration_record_key), record = entity.record;
    requireBusiness(command.source_key === record.record_key, 'configuration-source-mismatch'); requireBusiness(record.state !== 'frozen', 'configuration-frozen');
    const wanted = { configuration_record_key: p.configuration_record_key, configuration_key: p.configuration_key, version_number: p.version_number, model_key: p.model_key, ruleset_key: p.ruleset_key, machine_count: p.machine_count, tax_mode: p.tax_mode, tax_rate: taxRate(p.tax_rate), selections: normalizedSelections(p.selections) };
    requireBusiness(canonical(wanted) === canonical(selectedOperands(record)), 'configuration-input-drift');
    const result = evaluate(record, context); requireBusiness(p.rules_digest === result.checked_rules_digest, 'stale-rules-digest');
    if (command.action_id === 'configuration.check') return [update('configuration', entity, { ...result, checked_date: command.business_date })];
    requireBusiness(record.state === 'checked_pass' && result.state === 'checked_pass', 'configuration-not-passed');
    requireBusiness(p.expected_check_digest === record.check_digest && record.checked_rules_digest === result.checked_rules_digest && record.check_digest === result.check_digest && canonical(record.selections) === canonical(result.selections) && record.issue_count === result.issue_count, 'stale-check-digest');
    requireBusiness(command.business_date >= record.checked_date, 'freeze-before-check');
    return [update('configuration', entity, { state: 'frozen', frozen_date: command.business_date })];
  });
}
