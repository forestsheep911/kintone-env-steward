import { closedObject, keySchema, decimalSchema, keyField, lineField, textField, numberField, choiceField, tableField, requireBusiness, decide, decimal, digest, canonical, businessDate, facts, uniqueFact, uniqueValues, create, update } from '../pure.mjs';

const text = { type: 'string', minLength: 1, maxLength: 255, pattern: '\\S' }, hash = { type: 'string', pattern: '^[a-f0-9]{64}$' }, integer = decimalSchema(0);
const quantities = ['manufacturing_quantity', 'label_jp', 'label_cn', 'label_kr'];
const itemSchema = closedObject({ line_key: keySchema, product_key: keySchema, jan: keySchema, ...Object.fromEntries(quantities.map((code) => [code, integer])) });
const itemsSchema = { type: 'array', minItems: 1, maxItems: 10, items: itemSchema };
const key = (code, required = true) => textField(code, code, { required, maxLength: 64 });
const number = (code, required = true) => numberField(code, code, 0, { required });
const productKey = (project, jan) => digest(['licensed_quantity_decision.product/0.1', project, jan]);
const sorted = (items) => [...items].sort((a, b) => a.line_key.localeCompare(b.line_key, 'en'));
const itemsDigest = (items) => digest(sorted(items));
const projection = (decision, item) => ({ quantity_state: 'current', current_decision_key: decision.record_key, ...Object.fromEntries(quantities.map((code) => [code, item[code]])), projection_digest: digest({ decision_key: decision.record_key, item }) });
function checkItems(items) {
  requireBusiness(items.length > 0 && items.length <= 10, 'quantity-item-limit');
  for (const code of ['line_key', 'product_key', 'jan']) uniqueValues(items.map((item) => item[code]), 'quantity-duplicate-item');
  for (const item of items) for (const code of quantities) {
    const value = decimal(item[code], 0); requireBusiness(value >= (code === 'manufacturing_quantity' ? 1n : 0n) && value <= 999999999n, 'quantity-out-of-range');
  }
}
function shape(record) {
  checkItems(record.items); requireBusiness(record.items_digest === itemsDigest(record.items), 'quantity-items-integrity');
  requireBusiness(BigInt(record.version_number) > 0n && BigInt(record.version_number) <= 999999n, 'quantity-version-range');
  if (record.version_number === '1') requireBusiness(record.chain_key === record.record_key && record.predecessor_key === '', 'quantity-first-version');
  else requireBusiness(record.chain_key !== record.record_key && record.predecessor_key !== '', 'quantity-predecessor-required');
}
function associate(context, record) {
  uniqueFact(context, 'project', record.project_key);
  for (const item of record.items) {
    const product = uniqueFact(context, 'product', item.product_key).record;
    requireBusiness(product.project_key === record.project_key && product.jan === item.jan && product.record_key === productKey(record.project_key, item.jan), 'quantity-product-association');
  }
  if (record.predecessor_key) {
    const previous = uniqueFact(context, 'decision', record.predecessor_key).record;
    requireBusiness(previous.project_key === record.project_key && previous.chain_key === record.chain_key && BigInt(previous.version_number) + 1n === BigInt(record.version_number), 'quantity-chain-association');
  }
}
function integrity(context) {
  for (const role of ['project', 'product', 'decision']) uniqueValues(facts(context, role).map((entity) => entity.record.record_key));
  const decisions = facts(context, 'decision'); uniqueValues(decisions.map((entity) => canonical([entity.record.chain_key, entity.record.version_number])), 'quantity-duplicate-version');
  for (const entity of decisions) {
    const record = entity.record; shape(record);
    if (record.state === 'draft') requireBusiness(record.confirmed_date === '' && record.replaced_by_key === '', 'quantity-draft-integrity');
    else {
      requireBusiness(['confirmed', 'superseded'].includes(record.state), 'quantity-state-integrity'); businessDate(record.confirmed_date); associate(context, record);
      if (record.predecessor_key) {
        const previous = uniqueFact(context, 'decision', record.predecessor_key).record;
        requireBusiness(previous.state === 'superseded' && previous.replaced_by_key === record.record_key && previous.confirmed_date <= record.confirmed_date, 'quantity-chain-integrity');
        sameSet(previous, record);
      }
      if (record.state === 'superseded') { const next = uniqueFact(context, 'decision', record.replaced_by_key).record; requireBusiness(next.predecessor_key === record.record_key && next.state !== 'draft', 'quantity-successor-integrity'); }
      else requireBusiness(record.replaced_by_key === '', 'quantity-current-integrity');
      if (record.state === 'confirmed') for (const item of record.items) {
        const product = uniqueFact(context, 'product', item.product_key).record;
        requireBusiness(Object.entries(projection(record, item)).every(([keyValue, value]) => product[keyValue] === value), 'quantity-projection-integrity');
      }
    }
  }
  for (const entity of facts(context, 'product')) {
    const record = entity.record; uniqueFact(context, 'project', record.project_key);
    requireBusiness(record.record_key === productKey(record.project_key, record.jan), 'quantity-product-key');
    if (record.quantity_state === 'undecided') requireBusiness([...quantities, 'current_decision_key', 'projection_digest'].every((field) => record[field] === ''), 'quantity-undecided-integrity');
    else {
      requireBusiness(record.quantity_state === 'current', 'quantity-product-state'); const current = uniqueFact(context, 'decision', record.current_decision_key).record;
      const item = current.items.find((value) => value.product_key === record.record_key);
      requireBusiness(current.state === 'confirmed' && current.project_key === record.project_key && item && item.jan === record.jan && Object.entries(projection(current, item)).every(([field, value]) => record[field] === value), 'quantity-projection-integrity');
    }
  }
}
function sameSet(previous, record) {
  const identities = (value) => sorted(value.items).map(({ line_key, product_key, jan }) => ({ line_key, product_key, jan }));
  requireBusiness(canonical(identities(previous)) === canonical(identities(record)), 'quantity-chain-set-mismatch');
}
const apps = [
  { id: 'project', name: '授权项目', description: '合成项目身份，不表示版权审核。', fields: [keyField(), textField('project_name', '项目名称', { required: true }), { code: 'scope_note', label: '范围说明', type: 'MULTI_LINE_TEXT' }], acceptance: ['精确项目身份，不截断推测进度。'] },
  { id: 'product', name: '项目商品', description: '独立制造及三地区证纸数量投影。', fields: [keyField(), key('project_key'), key('jan'), textField('product_name', '商品名称', { required: true }), choiceField('quantity_state', '数量状态', ['undecided', 'current']), key('current_decision_key', false), ...quantities.map((code) => number(code, false)), key('projection_digest', false)], acceptance: ['四个数量独立，采用绝对替代。'] },
  { id: 'decision', name: '数量决策版本', description: '保留原数量及被替代历史。', fields: [keyField(), key('project_key'), key('chain_key'), number('version_number'), key('predecessor_key', false), choiceField('state', '状态', ['draft', 'confirmed', 'superseded']), { code: 'confirmed_date', label: '确认日期', type: 'DATE' }, key('replaced_by_key', false), key('items_digest'), tableField('items', '数量操作数', [lineField(), key('product_key'), key('jan'), ...quantities.map((code) => number(code))])], acceptance: ['同链JAN及稳定行集合固定，旧历史不改写。'] },
];
const projectInput = closedObject({ record_key: keySchema, project_name: text, scope_note: { type: 'string', maxLength: 2000 } }, ['record_key', 'project_name']);
const productInput = closedObject({ project_key: keySchema, jan: keySchema, product_name: text });
const decisionProperties = { record_key: keySchema, project_key: keySchema, chain_key: keySchema, version_number: integer, predecessor_key: keySchema, items: itemsSchema };
const decisionInput = closedObject(decisionProperties, Object.keys(decisionProperties).filter((code) => code !== 'predecessor_key'));
const actionProperties = { project_key: keySchema, decision_key: keySchema, chain_key: keySchema, version_number: integer, items_digest: hash, items: itemsSchema };
const writeFields = { decision: ['state', 'confirmed_date', 'replaced_by_key'], product: ['quantity_state', 'current_decision_key', ...quantities, 'projection_digest'] };
export const definition = { schema_version: '0.1', id: 'licensed_quantity_decision', name: '授权商品制造数与地区证纸数量决策', purpose: '确认及版本替代数量投影，不证明版权合法性或真实生产下单。', apps,
  initial_schema: closedObject({ projects: { type: 'array', maxItems: 5, items: projectInput }, products: { type: 'array', maxItems: 30, items: productInput }, decisions: { type: 'array', maxItems: 10, items: decisionInput } }),
  rules: [{ id: 'Q01', classification: 'source-observed', statement: 'JAN不重复并存在于对应项目商品范围。' }, { id: 'Q02', classification: 'source-observed', statement: '制造数和日本、中国、韩国证纸数分别投影；不引入证纸总和等式或版权过期校验。' }, { id: 'Q03', classification: 'new-design', statement: '正整数制造数和非负整数证纸，绝对数量替代且历史版本保留。' }, { id: 'Q04', classification: 'new-design', statement: '同链保持JAN、商品及稳定行集合，前驱摘要和完整投影一致才可替代。' }],
  actions: [{ id: 'quantity.confirm', payload_schema: closedObject(actionProperties), write_roles: ['decision', 'product'], create_roles: [], write_fields: writeFields, maximum_changes: 11, rule_ids: ['Q01', 'Q02', 'Q03', 'Q04'] }, { id: 'quantity.supersede', payload_schema: closedObject({ ...actionProperties, predecessor_key: keySchema, predecessor_items_digest: hash }), write_roles: ['decision', 'product'], create_roles: [], write_fields: writeFields, maximum_changes: 12, rule_ids: ['Q01', 'Q02', 'Q03', 'Q04'] }] };
export function prepare(payload) {
  uniqueValues(payload.projects.map((value) => value.record_key));
  const products = payload.products.map((value) => ({ ...value, record_key: productKey(value.project_key, value.jan), quantity_state: 'undecided', current_decision_key: '', ...Object.fromEntries(quantities.map((code) => [code, ''])), projection_digest: '' }));
  uniqueValues(products.map((value) => value.record_key)); uniqueValues(payload.decisions.map((value) => value.record_key));
  uniqueValues(payload.decisions.map((value) => canonical([value.chain_key, value.version_number])), 'quantity-duplicate-version');
  const decisions = payload.decisions.map((value) => ({ ...structuredClone(value), predecessor_key: value.predecessor_key ?? '', state: 'draft', confirmed_date: '', replaced_by_key: '', items_digest: itemsDigest(value.items) }));
  for (const record of decisions) {
    shape(record);
    for (const item of record.items) {
      requireBusiness(item.product_key === productKey(record.project_key, item.jan), 'quantity-product-association');
      const product = products.find((value) => value.record_key === item.product_key);
      if (product) requireBusiness(product.project_key === record.project_key && product.jan === item.jan, 'quantity-product-association');
    }
    const previous = decisions.find((value) => value.record_key === record.predecessor_key);
    if (previous) requireBusiness(previous.project_key === record.project_key && previous.chain_key === record.chain_key && BigInt(previous.version_number) + 1n === BigInt(record.version_number), 'quantity-chain-association');
  }
  return [...payload.projects.map((value) => create('project', { ...value, scope_note: value.scope_note ?? '' })), ...products.map((value) => create('product', value)), ...decisions.map((value) => create('decision', value))];
}
export function plan(command, context) { return decide(() => {
  integrity(context); requireBusiness(['quantity.confirm', 'quantity.supersede'].includes(command.action_id), 'unsupported-quantity-action');
  const payload = command.payload, source = uniqueFact(context, 'decision', command.source_key), record = source.record, supersede = command.action_id === 'quantity.supersede';
  requireBusiness(payload.decision_key === record.record_key && payload.project_key === record.project_key && payload.chain_key === record.chain_key && payload.version_number === record.version_number && payload.items_digest === record.items_digest && canonical(sorted(payload.items)) === canonical(sorted(record.items)), 'quantity-input-drift');
  requireBusiness(record.state === 'draft', 'quantity-version-frozen'); checkItems(payload.items); associate(context, record); const confirmedDate = businessDate(command.business_date);
  const changes = [];
  if (supersede) {
    requireBusiness(record.predecessor_key === payload.predecessor_key && record.version_number !== '1', 'quantity-predecessor-mismatch');
    const previous = uniqueFact(context, 'decision', record.predecessor_key);
    requireBusiness(previous.record.state === 'confirmed' && previous.record.replaced_by_key === '' && previous.record.items_digest === payload.predecessor_items_digest, 'quantity-predecessor-not-current');
    requireBusiness(confirmedDate >= previous.record.confirmed_date, 'quantity-date-before-predecessor'); sameSet(previous.record, record);
    changes.push(update('decision', previous, { state: 'superseded', replaced_by_key: record.record_key }));
  } else requireBusiness(record.version_number === '1' && record.predecessor_key === '', 'quantity-first-version');
  for (const item of record.items) {
    const product = uniqueFact(context, 'product', item.product_key);
    requireBusiness(supersede ? product.record.quantity_state === 'current' && product.record.current_decision_key === record.predecessor_key : product.record.quantity_state === 'undecided', 'quantity-product-already-decided');
    changes.push(update('product', product, projection(record, item)));
  }
  changes.push(update('decision', source, { state: 'confirmed', confirmed_date: confirmedDate })); return changes;
}); }
