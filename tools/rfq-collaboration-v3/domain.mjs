import { closedObject, keySchema, keyField, lineField, textField, numberField, choiceField, tableField, requireBusiness, decide, decimal, digest, canonical, uniqueFact, uniqueValues, facts, businessDate, create, update } from '../source-business/pure.mjs';

const text = { type: 'string', minLength: 1, maxLength: 255, pattern: '\\S' }, optionalText = { type: 'string', maxLength: 255 }, integer = { type: 'string', pattern: '^(0|[1-9][0-9]{0,8})$' }, hash = { type: 'string', pattern: '^[a-f0-9]{64}$' }, date = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' };
const qty = { type: 'string', pattern: '^-?(0|[1-9][0-9]{0,8})\\.[0-9]{3}$', not: { const: '-0.000' } }, money = { type: 'string', pattern: '^(0|[1-9][0-9]{0,8})\\.[0-9]{2}$' };
const tx = (code, required = false) => textField(code, code, { required });
const iv = (code, required = true) => numberField(code, code, 0, { required, minValue: '0', maxValue: '999999999' });
const dt = (code, required = false) => ({ code, label: code, type: 'DATE', required });
const qf = (code) => numberField(code, code, 3, { minValue: '-1000000000', maxValue: '1000000000' });
const mf = (code) => numberField(code, code, 2, { minValue: '0', maxValue: '1000000000' });
const inputs = ['line_key', 'product_name', 'product_model', 'product_line', 'requested_brand', 'unit', 'quantity', 'buyer_label'];
const requestText = ['product_name', 'product_model', 'product_line', 'requested_brand', 'unit', 'buyer_label'];
const feedbackText = ['material_code', 'supplier_name', 'contact_name', 'contact_phone', 'manufacturer_model', 'confirmed_brand', 'procurement_note'];
const feedback = [...feedbackText, 'moq', 'lead_days', 'purchase_price', 'sales_price', 'feedback_date'];
const rowFeedback = feedback.filter((key) => !['supplier_name', 'contact_name', 'contact_phone'].includes(key));
const select = (row, keys) => Object.fromEntries(keys.map((key) => [key, row[key]]));
const empty = (keys) => Object.fromEntries(keys.map((key) => [key, '']));
const inputDigest = (r) => digest({ ...select(r, ['record_key', 'title', 'requested_date']), items: [...r.items].sort((a, b) => a.line_key.localeCompare(b.line_key)).map((row) => select(row, inputs)) });
const quoteKey = (rfq, line) => digest(['nonstandard_rfq.quote/0.1', rfq, line]);
const lineInput = closedObject({ line_key: keySchema, ...Object.fromEntries(requestText.map((key) => [key, optionalText])), quantity: qty });
const rules = [
  { id: 'R01', classification: 'source-observed', statement: '产品名、型号、产品线、品牌、单位、单次数量必填，逐行生成报价任务并标记责任担当。' },
  { id: 'R02', classification: 'source-observed', statement: '报价反馈检查供应商、联系人、电话、采购价、型号、确认品牌、交期、备注、销售价，然后回填对应询价行。' },
  { id: 'R03', classification: 'new-design', statement: '稳定行键与确定性任务键，正数量与MOQ及非空责任文字，CNY整数分含零价，非负整数交期最多3650日。' },
  { id: 'R04', classification: 'new-design', statement: '固定输入版本摘要、双向精确关联及完整复制操作数；报价与来源共同提交，完成数按全任务事实重算。' },
  { id: 'R05', classification: 'new-design', statement: '首次反馈及受控更正保持来源日期边界、递增版本和历史收据；不实现外部通讯与供应商主档。' },
];
const quoteFields = [keyField(), tx('rfq_key', true), tx('line_key', true), iv('source_input_version'), tx('source_input_digest', true), iv('quote_version'), choiceField('state', 'state', ['pending', 'received']), ...requestText.map((code) => tx(code, true)), qf('quantity'), ...feedbackText.map((code) => tx(code)), qf('moq'), iv('lead_days', false), mf('purchase_price'), mf('sales_price'), dt('feedback_date')];
const action = (id, payload_schema, writes, creates, maximum_changes) => ({ id, payload_schema, write_roles: ['rfq', 'quote'], create_roles: creates, write_fields: writes, maximum_changes, rule_ids: rules.map((r) => r.id) });
export const definition = {
  schema_version: '0.1', id: 'nonstandard_rfq', name: '非标品询价分派与报价反馈', purpose: '从询价行生成独立报价任务，反馈到精确来源行，不代表供应商通讯或采购审批。',
  apps: [
    { id: 'rfq', name: '非标询价', description: '固定来源输入及逐行报价反馈。', fields: [keyField(), tx('title', true), dt('requested_date', true), iv('input_version'), tx('input_digest', true), choiceField('state', 'state', ['draft', 'inquiring', 'complete']), dt('dispatched_date'), iv('completed_count'), tableField('items', 'items', [lineField(), ...requestText.map((code) => tx(code)), qf('quantity'), tx('quote_key'), choiceField('feedback_state', 'feedback_state', ['pending', 'received']), ...rowFeedback.filter((code) => !['moq', 'lead_days', 'purchase_price', 'sales_price', 'feedback_date'].includes(code)).map((code) => tx(code)), qf('moq'), iv('lead_days', false), mf('purchase_price'), mf('sales_price'), dt('feedback_date'), iv('feedback_version')])], acceptance: ['逐行唯一报价，其他行保持原值，全部收到才complete。'] },
    { id: 'quote', name: '采购报价任务', description: '合成报价输入及精确来源绑定。', fields: quoteFields, acceptance: ['首次反馈和后续更正均与来源共同更新，保留版本历史。'] },
  ],
  initial_schema: closedObject({ rfqs: { type: 'array', minItems: 1, maxItems: 20, items: closedObject({ record_key: keySchema, title: text, requested_date: date, items: { type: 'array', minItems: 1, maxItems: 10, items: lineInput } }) } }), rules,
  actions: [action('rfq.dispatch', closedObject({ input_version: integer, input_digest: hash, dispatch_date: date }), { rfq: ['items', 'state', 'dispatched_date', 'completed_count'], quote: quoteFields.filter((f) => f.code !== 'record_key').map((f) => f.code) }, ['quote'], 11), action('quote.feedback', closedObject({ rfq_key: keySchema, line_key: keySchema, source_input_version: integer, source_input_digest: hash, quote_version: integer, feedback_date: date, ...Object.fromEntries(feedbackText.map((key) => [key, text])), moq: qty, lead_days: integer, purchase_price: money, sales_price: money }), { rfq: ['items', 'state', 'completed_count'], quote: [...feedback, 'state', 'quote_version'] }, [], 2)],
};
definition.actions.push({ ...structuredClone(definition.actions[1]), id: 'quote.amend', payload_schema: closedObject({ ...definition.actions[1].payload_schema.properties, amendment_reason: { type: 'string', minLength: 1, maxLength: 255, pattern: '^(?=.*\\S)[^\\r\\n]+$' } }) });
export function prepare(payload) {
  uniqueValues(payload.rfqs.map((r) => r.record_key));
  return payload.rfqs.map((r) => { businessDate(r.requested_date); uniqueValues(r.items.map((row) => row.line_key)); return create('rfq', { ...r, input_version: '1', input_digest: inputDigest(r), state: 'draft', dispatched_date: '', completed_count: '0', items: r.items.map((row) => ({ ...row, quote_key: '', feedback_state: 'pending', ...empty(rowFeedback), feedback_version: '0' })) }); });
}
function validQuotation(row) {
  for (const key of feedbackText) requireBusiness(typeof row[key] === 'string' && /\S/.test(row[key]), `quote-required-${key}`);
  requireBusiness(decimal(row.moq, 3) > 0n && decimal(row.moq, 3) <= 999999999999n, 'quote-positive-moq-required'); requireBusiness(decimal(row.lead_days, 0) >= 0n && decimal(row.lead_days, 0) <= 3650n, 'quote-lead-days-range');
  requireBusiness(new RegExp(money.pattern).test(row.purchase_price) && new RegExp(money.pattern).test(row.sales_price), 'quote-price-invalid'); businessDate(row.feedback_date);
}
export function consistent(context) {
  uniqueValues(facts(context, 'rfq').map((r) => r.record.record_key)); uniqueValues(facts(context, 'quote').map((r) => r.record.record_key));
  for (const { record: rfq } of context.rfq) {
    businessDate(rfq.requested_date); uniqueValues(rfq.items.map((r) => r.line_key)); requireBusiness(rfq.items.length >= 1 && rfq.items.length <= 10 && rfq.items.every((r) => new RegExp(qty.pattern).test(r.quantity) && r.quantity !== '-0.000') && rfq.input_version === '1' && rfq.input_digest === inputDigest(rfq), 'rfq-input-drift');
    const quotes = context.quote.filter((r) => r.record.rfq_key === rfq.record_key).map((r) => r.record);
    if (rfq.state === 'draft') requireBusiness(quotes.length === 0 && rfq.dispatched_date === '' && rfq.completed_count === '0' && rfq.items.every((row) => row.quote_key === '' && row.feedback_state === 'pending' && row.feedback_version === '0' && rowFeedback.every((key) => row[key] === '')), 'rfq-draft-inconsistent');
    else {
      businessDate(rfq.dispatched_date); requireBusiness(rfq.dispatched_date >= rfq.requested_date && quotes.length === rfq.items.length, 'rfq-task-membership-mismatch');
      let count = 0;
      for (const item of rfq.items) {
        const quote = uniqueFact(context, 'quote', item.quote_key).record;
        requireBusiness(item.quote_key === quoteKey(rfq.record_key, item.line_key) && quote.rfq_key === rfq.record_key && quote.line_key === item.line_key && quote.source_input_version === rfq.input_version && quote.source_input_digest === rfq.input_digest && inputs.filter((k) => k !== 'line_key').every((key) => item[key] === quote[key]), 'rfq-quote-association-mismatch');
        requireBusiness(decimal(item.quantity, 3) > 0n && requestText.every((key) => /\S/.test(item[key])), 'rfq-dispatched-input-invalid');
        if (quote.state === 'received') { validQuotation(quote); requireBusiness(BigInt(quote.quote_version) >= 2n && BigInt(quote.quote_version) <= 999999999n && item.feedback_state === 'received' && BigInt(item.feedback_version) + 1n === BigInt(quote.quote_version) && rowFeedback.every((key) => item[key] === quote[key]) && quote.feedback_date >= rfq.dispatched_date, 'rfq-feedback-inconsistent'); count++; }
        else requireBusiness(quote.state === 'pending' && quote.quote_version === '1' && feedback.every((key) => quote[key] === '') && item.feedback_state === 'pending' && item.feedback_version === '0' && rowFeedback.every((key) => item[key] === ''), 'rfq-pending-inconsistent');
      }
      requireBusiness(rfq.completed_count === String(count) && rfq.state === (count === rfq.items.length ? 'complete' : 'inquiring'), 'rfq-completion-inconsistent');
    }
  }
  for (const { record: quote } of context.quote) { const rfq = uniqueFact(context, 'rfq', quote.rfq_key).record; requireBusiness(rfq.items.filter((row) => row.line_key === quote.line_key && row.quote_key === quote.record_key).length === 1, 'quote-orphan-association'); }
}
export function plan(command, context) {
  return decide(() => {
    requireBusiness(definition.actions.some((a) => a.id === command.action_id), 'unsupported-rfq-action'); consistent(context); const p = command.payload;
    if (command.action_id === 'rfq.dispatch') {
      const entity = uniqueFact(context, 'rfq', command.source_key), row = entity.record;
      requireBusiness(row.state === 'draft', 'rfq-not-draft'); requireBusiness(p.input_version === row.input_version && p.input_digest === row.input_digest, 'rfq-input-mismatch'); businessDate(p.dispatch_date); requireBusiness(p.dispatch_date >= row.requested_date, 'rfq-date-order');
      const changes = [], items = row.items.map((item) => {
        for (const key of requestText) requireBusiness(/\S/.test(item[key]), `rfq-required-${key}`); requireBusiness(decimal(item.quantity, 3) > 0n, 'rfq-positive-quantity-required');
        const key = quoteKey(row.record_key, item.line_key); requireBusiness(!context.quote.some((r) => r.record.record_key === key || (r.record.rfq_key === row.record_key && r.record.line_key === item.line_key)), 'rfq-existing-quote');
        changes.push(create('quote', { record_key: key, rfq_key: row.record_key, ...select(item, inputs), source_input_version: row.input_version, source_input_digest: row.input_digest, quote_version: '1', state: 'pending', ...empty(feedback) })); return { ...item, quote_key: key };
      });
      return [...changes, update('rfq', entity, { items, state: 'inquiring', dispatched_date: p.dispatch_date, completed_count: '0' })];
    }
    const quote = uniqueFact(context, 'quote', command.source_key), row = quote.record, rfq = uniqueFact(context, 'rfq', row.rfq_key), source = rfq.record;
    const amend = command.action_id === 'quote.amend';
    requireBusiness(amend ? row.state === 'received' && ['inquiring', 'complete'].includes(source.state) : row.state === 'pending' && source.state === 'inquiring', amend ? 'quote-not-received' : 'quote-not-pending');
    requireBusiness(!amend || BigInt(row.quote_version) < 999999999n, 'quote-version-exhausted');
    requireBusiness(p.rfq_key === row.rfq_key && p.line_key === row.line_key && p.source_input_version === source.input_version && p.source_input_digest === source.input_digest && p.quote_version === row.quote_version, 'quote-feedback-association-mismatch');
    validQuotation(p); requireBusiness(p.feedback_date >= source.dispatched_date, 'quote-date-order');
    requireBusiness(!amend || feedback.some((key) => p[key] !== row[key]), 'amendment-no-change');
    const items = source.items.map((item) => item.line_key === row.line_key ? { ...item, ...select(p, rowFeedback), feedback_state: 'received', feedback_version: String(BigInt(item.feedback_version) + 1n) } : structuredClone(item));
    const count = context.quote.filter((q) => q.record.rfq_key === source.record_key && (q.record.state === 'received' || q.record.record_key === row.record_key)).length;
    requireBusiness(count <= items.length && canonical(items.map((r) => r.line_key)) === canonical(source.items.map((r) => r.line_key)), 'rfq-completion-inconsistent');
    return [update('quote', quote, { ...select(p, feedback), state: 'received', quote_version: String(BigInt(row.quote_version) + 1n) }), update('rfq', rfq, { items, state: count === items.length ? 'complete' : 'inquiring', completed_count: String(count) })];
  });
}
