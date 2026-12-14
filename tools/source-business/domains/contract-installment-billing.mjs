import { closedObject, keySchema, decimalSchema, keyField, lineField, textField, numberField, choiceField, tableField, requireBusiness, decide, decimal, formatted, digest, canonical, businessDate, addMonths, facts, uniqueFact, uniqueValues, create, update } from '../pure.mjs';

const text = { type: 'string', minLength: 1, maxLength: 255, pattern: '\\S' }, hash = { type: 'string', pattern: '^[a-f0-9]{64}$' }, integer = decimalSchema(0), money = decimalSchema(2);
const date = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }, optionalKey = { anyOf: [keySchema, { const: '' }] };
const amounts = ['sales_gross', 'sales_net', 'cost_gross', 'cost_net'];
const key = (code, required = true) => textField(code, code, { required, maxLength: 64 });
const number = (code, scale = 0, required = true) => numberField(code, code, scale, { required });
const day = (code, required = false) => ({ code, label: code, type: 'DATE', required });
const rawFields = ['record_key', 'contract_key', 'version_number', 'previous_plan_key', 'service_kind', 'start_date', 'end_date', 'period_months', 'installment_count', 'same_month', 'currency', ...amounts];
const inputsDigest = (record) => digest(Object.fromEntries(rawFields.map((code) => [code, record[code]])));
function rawCheck(record) {
  businessDate(record.start_date); businessDate(record.end_date); requireBusiness(record.start_date <= record.end_date, 'billing-date-order');
  requireBusiness(BigInt(record.version_number) > 0n && BigInt(record.version_number) <= 999999n, 'billing-version-range');
  requireBusiness((record.version_number === '1') === (record.previous_plan_key === ''), 'billing-predecessor-required');
  requireBusiness(BigInt(record.period_months) >= 1n && BigInt(record.period_months) <= 1200n && BigInt(record.installment_count) >= 1n && BigInt(record.installment_count) <= 12n, 'billing-period-range');
  requireBusiness(record.currency === 'CNY' && (record.service_kind === 'one_off' ? record.same_month === 'not_applicable' : record.service_kind === 'recurring' && ['yes', 'no'].includes(record.same_month)), 'billing-kind-month-choice');
  for (const code of amounts) requireBusiness(decimal(record[code], 2) >= 0n && decimal(record[code], 2) <= 99999999999n, 'billing-money-range');
}
function schedule(record) {
  rawCheck(record); const months = BigInt(record.period_months), count = BigInt(record.installment_count);
  requireBusiness(months % count === 0n, 'billing-period-not-divisible');
  const interval = Number(months / count), base = record.service_kind === 'one_off' ? record.end_date : record.start_date;
  let first = `${base.slice(0, 7)}-01`;
  first = addMonths(first, record.service_kind === 'one_off' ? (base.endsWith('-01') ? 1 : 2) : (base.endsWith('-01') ? 0 : 1));
  if (record.service_kind === 'recurring' && record.same_month === 'no') first = addMonths(first, interval);
  const installments = Array.from({ length: Number(count) }, (_, index) => ({ line_key: digest(['contract_installment_billing.installment/0.1', record.record_key, String(index + 1)]), installment_number: String(index + 1), scheduled_date: addMonths(first, interval * index), ...Object.fromEntries(amounts.map((code) => { const total = decimal(record[code], 2), portion = total / count; return [`item_${code}`, formatted(index === Number(count) - 1 ? total - portion * (count - 1n) : portion, 2)]; })) }));
  return { interval_months: String(interval), installments, schedule_digest: digest(installments) };
}
const requestKey = (plan, line) => digest(['contract_installment_billing.request/0.1', plan, line]);
function requestBase(plan, item) {
  return { record_key: requestKey(plan.record_key, item.line_key), contract_key: plan.contract_key, plan_key: plan.record_key, installment_line_key: item.line_key, installment_number: item.installment_number, scheduled_date: item.scheduled_date, ...Object.fromEntries(amounts.map((code) => [code, item[`item_${code}`]])) };
}
const billingState = (total, contractAmount) => total === 0n ? 'zero' : total === contractAmount ? 'complete' : 'partial';
function contractFor(context, plan) {
  const contract = uniqueFact(context, 'contract', plan.contract_key);
  requireBusiness(contract.record.currency === plan.currency && contract.record.contract_amount === plan.sales_gross, 'billing-contract-amount-mismatch');
  if (plan.previous_plan_key) {
    const previous = uniqueFact(context, 'plan', plan.previous_plan_key).record;
    requireBusiness(previous.contract_key === plan.contract_key && BigInt(previous.version_number) + 1n === BigInt(plan.version_number), 'billing-plan-chain-mismatch');
  }
  return contract;
}
function integrity(context) {
  for (const role of ['contract', 'plan', 'billing_request']) uniqueValues(facts(context, role).map((entity) => entity.record.record_key));
  uniqueValues(facts(context, 'contract').map((entity) => entity.record.case_key), 'billing-ambiguous-case');
  uniqueValues(facts(context, 'plan').map((entity) => canonical([entity.record.contract_key, entity.record.version_number])), 'billing-duplicate-version');
  uniqueValues(facts(context, 'billing_request').map((entity) => canonical([entity.record.plan_key, entity.record.installment_line_key])), 'billing-duplicate-request');
  for (const entity of facts(context, 'plan')) {
    const record = entity.record; rawCheck(record); requireBusiness(record.inputs_digest === inputsDigest(record), 'billing-inputs-integrity');
    if (record.state === 'draft') requireBusiness(record.installments.length === 0 && ['interval_months', 'generated_date', 'requested_date', 'schedule_digest'].every((code) => record[code] === ''), 'billing-draft-integrity');
    else {
      requireBusiness(['generated', 'requested', 'superseded'].includes(record.state), 'billing-plan-state'); const contract = contractFor(context, record).record;
      const calculated = schedule(record); requireBusiness(Object.entries(calculated).every(([code, value]) => canonical(record[code]) === canonical(value)), 'billing-schedule-integrity'); businessDate(record.generated_date);
      if (record.state !== 'superseded') requireBusiness(contract.current_plan_key === record.record_key, 'billing-current-plan-integrity');
      else requireBusiness(contract.current_plan_key !== record.record_key && !facts(context, 'billing_request').some((item) => item.record.plan_key === record.record_key) && facts(context, 'plan').filter((item) => item.record.previous_plan_key === record.record_key && item.record.state !== 'draft').length === 1, 'billing-superseded-integrity');
      const requests = facts(context, 'billing_request').filter((item) => item.record.plan_key === record.record_key);
      if (record.state === 'requested') { businessDate(record.requested_date); requireBusiness(record.requested_date >= record.generated_date && requests.length === record.installments.length, 'billing-request-membership'); }
      else requireBusiness(record.requested_date === '' && requests.length === 0, 'billing-unrequested-integrity');
    }
  }
  for (const entity of facts(context, 'billing_request')) {
    const record = entity.record, plan = uniqueFact(context, 'plan', record.plan_key).record, item = plan.installments.find((row) => row.line_key === record.installment_line_key);
    requireBusiness(plan.state === 'requested' && item, 'billing-request-plan-association');
    const base = requestBase(plan, item); requireBusiness(Object.entries(base).every(([code, value]) => record[code] === value) && record.amount_digest === digest(base), 'billing-request-amount-integrity');
    if (record.state === 'pending') requireBusiness(record.registered_date === '' && record.registration_reference === '', 'billing-pending-integrity');
    else { requireBusiness(record.state === 'registered' && /\S/.test(record.registration_reference), 'billing-registration-integrity'); businessDate(record.registered_date); }
  }
  for (const entity of facts(context, 'contract')) {
    const record = entity.record, amount = decimal(record.contract_amount, 2);
    requireBusiness(amount > 0n && amount <= 99999999999n && record.currency === 'CNY' && record.confirmation_evidence.startsWith('development-fixture'), 'billing-contract-integrity');
    const total = facts(context, 'billing_request').filter((item) => item.record.contract_key === record.record_key && item.record.state === 'registered').reduce((sum, item) => sum + decimal(item.record.sales_gross, 2), 0n);
    requireBusiness(total <= amount && record.registered_amount === formatted(total, 2) && record.billing_state === billingState(total, amount), 'billing-cumulative-integrity');
    if (record.current_plan_key) { const current = uniqueFact(context, 'plan', record.current_plan_key).record; requireBusiness(current.contract_key === record.record_key && ['generated', 'requested'].includes(current.state), 'billing-current-plan-integrity'); }
  }
}
const planProperties = { record_key: keySchema, contract_key: keySchema, version_number: integer, previous_plan_key: keySchema, service_kind: { enum: ['recurring', 'one_off'] }, start_date: date, end_date: date, period_months: integer, installment_count: integer, same_month: { enum: ['yes', 'no', 'not_applicable'] }, currency: { const: 'CNY' }, ...Object.fromEntries(amounts.map((code) => [code, money])) };
const contractProperties = { record_key: keySchema, case_key: keySchema, contract_title: text, case_confirmation: { enum: ['unconfirmed', 'confirmed'] }, confirmation_evidence: { type: 'string', pattern: '^development-fixture', maxLength: 255 }, currency: { const: 'CNY' }, contract_amount: money };
const apps = [
  { id: 'contract', name: '合同案件事实', description: '开发确认前提和内部累计，不模拟审批。', fields: [keyField(), key('case_key'), textField('contract_title', '合同标题', { required: true }), choiceField('case_confirmation', '案件确认', ['unconfirmed', 'confirmed']), textField('confirmation_evidence', '开发前提', { required: true }), choiceField('currency', '币种', ['CNY']), number('contract_amount', 2), key('current_plan_key', false), number('registered_amount', 2), choiceField('billing_state', '登记状态', ['zero', 'partial', 'complete'])], acceptance: ['按已登记事实重算累计。'] },
  { id: 'plan', name: '分期计划版本', description: '原始金额与公历日期生成期次。', fields: [keyField(), key('contract_key'), number('version_number'), key('previous_plan_key', false), choiceField('service_kind', '服务类别', ['recurring', 'one_off']), day('start_date', true), day('end_date', true), number('period_months'), number('installment_count'), choiceField('same_month', '当月开票', ['yes', 'no', 'not_applicable']), choiceField('currency', '币种', ['CNY']), ...amounts.map((code) => number(code, 2)), choiceField('state', '状态', ['draft', 'generated', 'requested', 'superseded']), number('interval_months', 0, false), day('generated_date'), day('requested_date'), key('inputs_digest'), key('schedule_digest', false), tableField('installments', '开票期次', [lineField(), number('installment_number'), day('scheduled_date', true), ...amounts.map((code) => number(`item_${code}`, 2))])], acceptance: ['整数分守恒，末期承接余数。'] },
  { id: 'billing_request', name: '内部开票申请', description: '内部登记证据，不是税务发票。', fields: [keyField(), ...['contract_key', 'plan_key', 'installment_line_key'].map((code) => key(code)), number('installment_number'), day('scheduled_date', true), ...amounts.map((code) => number(code, 2)), choiceField('state', '状态', ['pending', 'registered']), key('amount_digest'), day('registered_date'), textField('registration_reference', '内部登记凭据')], acceptance: ['期次精确复制且不能重复登记。'] },
];
const generateProperties = { contract_key: keySchema, case_key: keySchema, plan_key: keySchema, ...Object.fromEntries(Object.entries(planProperties).filter(([code]) => !['record_key', 'contract_key'].includes(code))), previous_plan_key: optionalKey, inputs_digest: hash };
const planWrite = ['state', 'interval_months', 'generated_date', 'requested_date', 'schedule_digest', 'installments'];
const requestFields = apps[2].fields.filter((field) => field.code !== 'record_key').map((field) => field.code);
export const definition = { schema_version: '0.1', id: 'contract_installment_billing', name: '服务合同分期开票计划与申请', purpose: '明确期间和期数生成内部计划、申请及登记，不连接税务或证明真实发票。', apps,
  initial_schema: closedObject({ contracts: { type: 'array', maxItems: 5, items: closedObject(contractProperties) }, plans: { type: 'array', maxItems: 10, items: closedObject(planProperties, Object.keys(planProperties).filter((code) => code !== 'previous_plan_key')) } }),
  rules: [{ id: 'B01', classification: 'source-observed', statement: '期间月份须整除次数，按服务类别与是否当月生成日期，末期承接余数。' }, { id: 'B02', classification: 'source-observed', statement: '已确认案件且无既有申请才能生成申请。' }, { id: 'B03', classification: 'new-design', statement: 'CNY两位小数替代源四位精度，前n-1期向下整分商、末期精确余数。' }, { id: 'B04', classification: 'new-design', statement: '不可变计划版本、精确关联及内部登记累计重算，申请后拒绝换版。' }],
  actions: [{ id: 'billing.generate', payload_schema: closedObject(generateProperties), write_roles: ['contract', 'plan'], create_roles: [], write_fields: { contract: ['current_plan_key'], plan: planWrite }, maximum_changes: 3, rule_ids: ['B01', 'B02', 'B03', 'B04'] }, { id: 'billing.request', payload_schema: closedObject({ contract_key: keySchema, case_key: keySchema, plan_key: keySchema, version_number: integer, inputs_digest: hash, schedule_digest: hash }), write_roles: ['plan', 'billing_request'], create_roles: ['billing_request'], write_fields: { plan: ['state', 'requested_date'], billing_request: requestFields }, maximum_changes: 13, rule_ids: ['B01', 'B02', 'B03', 'B04'] }, { id: 'billing.register', payload_schema: closedObject({ contract_key: keySchema, case_key: keySchema, plan_key: keySchema, plan_version: integer, request_key: keySchema, installment_line_key: keySchema, amount_digest: hash, sales_gross: money, registered_date: date, registration_reference: text }), write_roles: ['contract', 'billing_request'], create_roles: [], write_fields: { contract: ['registered_amount', 'billing_state'], billing_request: ['state', 'registered_date', 'registration_reference'] }, maximum_changes: 2, rule_ids: ['B02', 'B04'] }] };
export function prepare(payload) {
  uniqueValues(payload.contracts.map((record) => record.record_key)); uniqueValues(payload.contracts.map((record) => record.case_key), 'billing-ambiguous-case'); uniqueValues(payload.plans.map((record) => record.record_key)); uniqueValues(payload.plans.map((record) => canonical([record.contract_key, record.version_number])), 'billing-duplicate-version');
  const contracts = payload.contracts.map((record) => { requireBusiness(decimal(record.contract_amount, 2) > 0n && decimal(record.contract_amount, 2) <= 99999999999n && record.confirmation_evidence.startsWith('development-fixture'), 'billing-contract-integrity'); return create('contract', { ...record, current_plan_key: '', registered_amount: '0.00', billing_state: 'zero' }); });
  const plans = payload.plans.map((value) => { const record = { ...structuredClone(value), previous_plan_key: value.previous_plan_key ?? '' }; rawCheck(record);
    const contract = payload.contracts.find((item) => item.record_key === record.contract_key); if (contract) requireBusiness(contract.contract_amount === record.sales_gross && contract.currency === record.currency, 'billing-contract-amount-mismatch');
    const previous = payload.plans.find((item) => item.record_key === record.previous_plan_key); if (previous) requireBusiness(previous.contract_key === record.contract_key && BigInt(previous.version_number) + 1n === BigInt(record.version_number), 'billing-plan-chain-mismatch');
    return create('plan', { ...record, state: 'draft', interval_months: '', generated_date: '', requested_date: '', inputs_digest: inputsDigest(record), schedule_digest: '', installments: [] }); });
  return [...contracts, ...plans];
}
export function plan(command, context) { return decide(() => {
  integrity(context); requireBusiness(['billing.generate', 'billing.request', 'billing.register'].includes(command.action_id), 'unsupported-billing-action');
  const payload = command.payload, sourceRole = command.action_id === 'billing.register' ? 'billing_request' : 'plan', source = uniqueFact(context, sourceRole, command.source_key);
  const planEntity = sourceRole === 'plan' ? source : uniqueFact(context, 'plan', source.record.plan_key), record = planEntity.record, contract = contractFor(context, record), businessDay = businessDate(command.business_date);
  requireBusiness(payload.contract_key === contract.record.record_key && payload.case_key === contract.record.case_key && payload.plan_key === record.record_key, 'billing-command-association');
  requireBusiness(contract.record.case_confirmation === 'confirmed', 'billing-case-unconfirmed');
  const requests = facts(context, 'billing_request').filter((entity) => entity.record.contract_key === record.contract_key);
  if (command.action_id === 'billing.generate') {
    requireBusiness(record.state === 'draft', 'billing-already-generated');
    requireBusiness(payload.inputs_digest === record.inputs_digest && rawFields.filter((code) => !['record_key', 'contract_key'].includes(code)).every((code) => payload[code] === record[code]), 'billing-input-drift');
    requireBusiness(requests.length === 0 && !facts(context, 'plan').some((entity) => entity.record.contract_key === record.contract_key && entity.record.state === 'requested'), 'billing-requests-block-version');
    const changes = [], oldKey = contract.record.current_plan_key;
    requireBusiness(record.previous_plan_key === oldKey, 'billing-current-predecessor-mismatch');
    if (oldKey) { const old = uniqueFact(context, 'plan', oldKey); requireBusiness(old.record.state === 'generated' && businessDay >= old.record.generated_date, 'billing-predecessor-not-generated'); changes.push(update('plan', old, { state: 'superseded' })); }
    changes.push(update('plan', planEntity, { ...schedule(record), state: 'generated', generated_date: businessDay })); changes.push(update('contract', contract, { current_plan_key: record.record_key })); return changes;
  }
  requireBusiness(contract.record.current_plan_key === record.record_key, 'billing-plan-not-current');
  if (command.action_id === 'billing.request') {
    requireBusiness(record.state === 'generated' && requests.length === 0, 'billing-already-requested');
    requireBusiness(payload.version_number === record.version_number && payload.inputs_digest === record.inputs_digest && payload.schedule_digest === record.schedule_digest, 'billing-request-input-drift');
    requireBusiness(businessDay >= record.generated_date, 'billing-request-date-order');
    return [...record.installments.map((item) => { const base = requestBase(record, item); return create('billing_request', { ...base, state: 'pending', amount_digest: digest(base), registered_date: '', registration_reference: '' }); }), update('plan', planEntity, { state: 'requested', requested_date: businessDay })];
  }
  const request = source.record;
  requireBusiness(record.state === 'requested' && request.state === 'pending', 'billing-request-not-pending');
  requireBusiness(payload.request_key === request.record_key && payload.installment_line_key === request.installment_line_key && payload.plan_version === record.version_number && payload.amount_digest === request.amount_digest && payload.sales_gross === request.sales_gross, 'billing-register-input-drift');
  businessDate(payload.registered_date); requireBusiness(payload.registered_date <= businessDay && /\S/.test(payload.registration_reference), 'billing-registration-date-or-reference');
  const total = requests.filter((entity) => entity.record.state === 'registered' || entity.record.record_key === request.record_key).reduce((sum, entity) => sum + decimal(entity.record.sales_gross, 2), 0n), amount = decimal(contract.record.contract_amount, 2);
  requireBusiness(total <= amount, 'billing-contract-exceeded');
  return [update('billing_request', source, { state: 'registered', registered_date: payload.registered_date, registration_reference: payload.registration_reference }), update('contract', contract, { registered_amount: formatted(total, 2), billing_state: billingState(total, amount) })];
}); }
