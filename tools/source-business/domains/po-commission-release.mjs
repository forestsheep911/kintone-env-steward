import { closedObject, keySchema, keyField, textField, numberField, choiceField, requireBusiness, decide, decimal, formatted, digest, uniqueFact, uniqueValues, facts, businessDate, create, update } from '../pure.mjs';

const text = { type: 'string', minLength: 1, maxLength: 255, pattern: '\\S' }, integer = { type: 'string', pattern: '^[1-9][0-9]{0,8}$' }, hash = { type: 'string', pattern: '^[a-f0-9]{64}$' }, date = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }, money = { type: 'string', pattern: '^(0|[1-9][0-9]{0,8})\\.[0-9]{2}$' };
const settlement = { enum: ['not_applicable', 'settled', 'unsettled'] }, kinds = ['order', 'booking', 'receivable'];
const tx = (code, required = true) => textField(code, code, { required });
const iv = (code, required = true) => numberField(code, code, 0, { required, minValue: '0', maxValue: '999999999' });
const nf = (code) => numberField(code, code, 2, { minValue: '0' });
const factInput = closedObject({ record_key: keySchema, po_key: keySchema, kind: { enum: kinds }, amount: money, settlement });
const select = (r, keys) => Object.fromEntries(keys.map((key) => [key, r[key]]));
function factsDigest(rows) { return digest([...rows].sort((a, b) => a.record_key.localeCompare(b.record_key)).map((r) => select(r, ['record_key', 'kind', 'amount', 'settlement', 'input_version']))); }
function validFact(row) { requireBusiness(kinds.includes(row.kind) && (row.kind === 'receivable' ? ['settled', 'unsettled'].includes(row.settlement) : row.settlement === 'not_applicable') && new RegExp(money.pattern).test(row.amount), 'po-invalid-fact'); }
const rules = [
  { id: 'P01', classification: 'source-observed', statement: '同一PO三类金额精确相等且无未结清应收才允许释放；更正替换当前事实而不重复计入旧金额。' },
  { id: 'P02', classification: 'new-design', statement: 'CNY非负整数分，三类各至少一条；明确结清枚举，完整读取失败不转空集合。' },
  { id: 'P03', classification: 'new-design', statement: '每组最多30条，固定事实归属与种类，摘要及版本绑定当前完整事实，已判定依据与全部应收一致。' },
  { id: 'P04', classification: 'new-design', statement: '事实更正与全组重判共同提交，判定日期不倒退；相同依据新身份拒绝重复判定，历史重放由共同执行器处理。' },
];
const groupOwned = ['facts_version', 'facts_digest', 'decision_version', 'assessed_digest', 'decision_date', 'state', 'order_total', 'booking_total', 'receivable_total', 'unsettled_count'];
const factOwned = ['amount', 'settlement', 'input_version', 'release_state', 'decision_version', 'assessed_digest'];
const action = (id, payload_schema) => ({ id, payload_schema, write_roles: ['po_group', 'amount_fact'], create_roles: [], write_fields: { po_group: groupOwned, amount_fact: factOwned }, maximum_changes: 31, rule_ids: rules.map((r) => r.id) });
export const definition = {
  schema_version: '0.1', id: 'po_commission_release', name: '客户PO三方金额对账与佣金释放资格', purpose: '按订单、销售入账、应收及结清输入判断资格，不计算佣金或付款。',
  apps: [
    { id: 'po_group', name: 'PO对账组', description: '固定PO身份、完整事实摘要和最近判定依据。', fields: [keyField(), tx('title'), choiceField('currency', 'currency', ['CNY']), iv('facts_version'), tx('facts_digest'), iv('decision_version'), tx('assessed_digest', false), { code: 'decision_date', label: 'decision_date', type: 'DATE' }, choiceField('state', 'state', ['unassessed', 'unsettled', 'ineligible', 'eligible']), ...['order_total', 'booking_total', 'receivable_total'].map(nf), iv('unsettled_count', false)], acceptance: ['全部应收与组依据和资格一致，初态没有判定结果。'] },
    { id: 'amount_fact', name: '金额事实', description: '来源金额及明确结清状态是输入，释放资格只能由动作产生。', fields: [keyField(), tx('po_key'), choiceField('kind', 'kind', kinds), numberField('amount', 'amount', 2, { required: true, minValue: '0', maxValue: '1000000000' }), choiceField('settlement', 'settlement', settlement.enum), iv('input_version'), choiceField('release_state', 'release_state', ['not_applicable', 'unassessed', 'yes', 'no']), iv('decision_version'), tx('assessed_digest', false)], acceptance: ['更正是完整替换值，旧金额不会二次汇总。'] },
  ],
  initial_schema: closedObject({ groups: { type: 'array', minItems: 1, maxItems: 20, items: closedObject({ record_key: keySchema, title: text }) }, facts: { type: 'array', maxItems: 100, items: factInput } }), rules,
  actions: [action('po.reconcile', closedObject({ facts_version: integer, facts_digest: hash, decision_date: date })), action('fact.amend', closedObject({ po_key: keySchema, expected_facts_version: integer, expected_facts_digest: hash, fact_input_version: integer, amount: money, settlement, decision_date: date }))],
};
export function prepare(payload) {
  requireBusiness(payload.groups.length + payload.facts.length <= 80, 'po-preparation-limit'); uniqueValues(payload.groups.map((r) => r.record_key)); uniqueValues(payload.facts.map((r) => r.record_key));
  const rows = payload.facts.map((r) => { validFact(r); requireBusiness(payload.groups.some((g) => g.record_key === r.po_key), 'po-missing-group'); return { ...r, input_version: '1', release_state: r.kind === 'receivable' ? 'unassessed' : 'not_applicable', decision_version: '0', assessed_digest: '' }; });
  return [...payload.groups.map((g) => { const own = rows.filter((r) => r.po_key === g.record_key); requireBusiness(own.length <= 30, 'po-group-fact-limit'); return create('po_group', { ...g, currency: 'CNY', facts_version: '1', facts_digest: factsDigest(own), decision_version: '0', assessed_digest: '', decision_date: '', state: 'unassessed', order_total: '', booking_total: '', receivable_total: '', unsettled_count: '' }); }), ...rows.map((r) => create('amount_fact', r))];
}
function assessed(rows) {
  for (const kind of kinds) requireBusiness(rows.some((r) => r.kind === kind), `po-missing-${kind}`);
  const totals = Object.fromEntries(kinds.map((kind) => [kind, rows.filter((r) => r.kind === kind).reduce((sum, r) => sum + decimal(r.amount, 2), 0n)]));
  requireBusiness(Object.values(totals).every((n) => n <= 99999999999999n), 'po-aggregate-overflow');
  const unsettled = rows.filter((r) => r.kind === 'receivable' && r.settlement === 'unsettled').length;
  const state = unsettled ? 'unsettled' : totals.order === totals.booking && totals.order === totals.receivable ? 'eligible' : 'ineligible';
  return { state, order_total: formatted(totals.order, 2), booking_total: formatted(totals.booking, 2), receivable_total: formatted(totals.receivable, 2), unsettled_count: String(unsettled) };
}
function consistent(context) {
  uniqueValues(facts(context, 'po_group').map((r) => r.record.record_key)); uniqueValues(facts(context, 'amount_fact').map((r) => r.record.record_key));
  for (const { record: row } of context.amount_fact) { uniqueFact(context, 'po_group', row.po_key); validFact(row); requireBusiness(new RegExp(integer.pattern).test(row.input_version), 'po-fact-version-invalid'); if (row.kind !== 'receivable') requireBusiness(row.release_state === 'not_applicable' && row.decision_version === '0' && row.assessed_digest === '', 'po-nonreceivable-result-drift'); }
  for (const { record: group } of context.po_group) {
    const rows = context.amount_fact.filter((r) => r.record.po_key === group.record_key).map((r) => r.record);
    requireBusiness(rows.length <= 30, 'po-group-fact-limit'); requireBusiness(group.currency === 'CNY' && new RegExp(integer.pattern).test(group.facts_version) && group.facts_digest === factsDigest(rows), 'po-facts-digest-mismatch');
    if (group.state === 'unassessed') {
      requireBusiness(group.decision_version === '0' && group.assessed_digest === '' && group.decision_date === '' && ['order_total', 'booking_total', 'receivable_total', 'unsettled_count'].every((k) => group[k] === '') && rows.filter((r) => r.kind === 'receivable').every((r) => r.release_state === 'unassessed' && r.decision_version === '0' && r.assessed_digest === ''), 'po-unassessed-state-drift');
    } else {
      const result = assessed(rows); businessDate(group.decision_date);
      requireBusiness(group.decision_version === group.facts_version && group.assessed_digest === group.facts_digest && Object.entries(result).every(([key, value]) => group[key] === value), 'po-assessment-drift');
      requireBusiness(rows.filter((r) => r.kind === 'receivable').every((r) => r.release_state === (group.state === 'eligible' ? 'yes' : 'no') && r.decision_version === group.facts_version && r.assessed_digest === group.facts_digest), 'po-receivable-basis-drift');
    }
  }
}
export function plan(command, context) {
  return decide(() => {
    requireBusiness(definition.actions.some((a) => a.id === command.action_id), 'unsupported-po-action'); consistent(context); const payload = command.payload;
    const target = command.action_id === 'fact.amend' ? uniqueFact(context, 'amount_fact', command.source_key) : null;
    const group = uniqueFact(context, 'po_group', target ? target.record.po_key : command.source_key), current = group.record;
    const version = target ? payload.expected_facts_version : payload.facts_version, suppliedDigest = target ? payload.expected_facts_digest : payload.facts_digest;
    requireBusiness(version === current.facts_version && suppliedDigest === current.facts_digest, 'po-stale-facts'); businessDate(payload.decision_date); requireBusiness(!current.decision_date || payload.decision_date >= current.decision_date, 'po-date-order');
    let rows = context.amount_fact.filter((r) => r.record.po_key === current.record_key).map((r) => structuredClone(r.record)), nextVersion = current.facts_version;
    if (target) {
      requireBusiness(payload.po_key === current.record_key && payload.fact_input_version === target.record.input_version, 'po-fact-association-mismatch');
      requireBusiness(payload.amount !== target.record.amount || payload.settlement !== target.record.settlement, 'po-no-change');
      const replacement = { ...target.record, amount: payload.amount, settlement: payload.settlement, input_version: String(BigInt(target.record.input_version) + 1n) }; validFact(replacement);
      nextVersion = String(BigInt(current.facts_version) + 1n); requireBusiness(BigInt(nextVersion) <= 999999999n && BigInt(replacement.input_version) <= 999999999n, 'po-version-exhausted'); rows = rows.map((r) => r.record_key === replacement.record_key ? replacement : r);
    } else requireBusiness(current.assessed_digest !== current.facts_digest || current.decision_version !== current.facts_version, 'po-already-assessed');
    const result = assessed(rows), nextDigest = factsDigest(rows), changes = [update('po_group', group, { ...result, facts_version: nextVersion, facts_digest: nextDigest, decision_version: nextVersion, assessed_digest: nextDigest, decision_date: payload.decision_date })];
    for (const row of rows) {
      const isTarget = target && row.record_key === target.record.record_key; if (row.kind !== 'receivable' && !isTarget) continue;
      const patch = isTarget ? select(row, ['amount', 'settlement', 'input_version']) : {};
      if (row.kind === 'receivable') Object.assign(patch, { release_state: result.state === 'eligible' ? 'yes' : 'no', decision_version: nextVersion, assessed_digest: nextDigest });
      changes.push(update('amount_fact', uniqueFact(context, 'amount_fact', row.record_key), patch));
    }
    return changes;
  });
}
