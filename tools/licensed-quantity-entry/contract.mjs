import { businessDate, canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { validateInput } from '../source-business/model.mjs';
import { commitRequest, decisionFor, expectedReceipt, responseMapping } from '../source-business/transaction.mjs';
import { candidates, chain, pilotPolicy, products, project, quantities, requestFields, resultFields, target } from './configuration.mjs';

import { parseStrictJson } from '../strict-json.mjs';

export const protocol = 'licensed-quantity-native-command/0.1';
export { requestFields, resultFields };
const actions = Object.freeze({ 'quantity.submit': 'planner_code', 'quantity.confirm': 'reviewer_code', 'quantity.supersede': 'reviewer_code' });
const id = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const sha = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const same = (left, right) => canonical(left) === canonical(right);
const closed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const readType = {
  action: 'DROP_DOWN', business_date: 'DATE', operands_basis: 'MULTI_LINE_TEXT', draft_json: 'MULTI_LINE_TEXT',
  $id: '__ID__', $revision: '__REVISION__',
};

export const refusalMessages=Object.freeze({
  'licensed-quantity-stale-target':'未处理：决策已有更新，请重新读取。',
  'licensed-quantity-stale-operands':'未处理：项目或商品已有更新，请重新读取。',
  'licensed-quantity-duplicate-draft':'未处理：此版草案已登记，请查看原决策。',
  'licensed-quantity-predecessor':'未处理：请先确认当前前版。',
  'licensed-quantity-date':'未处理：业务日期超出当前可用范围。',
  'quantity-version-frozen':'未处理：本版已经复核，请查看当前决策。',
  'quantity-predecessor-not-current':'未处理：当前版已经变化，请重新核对差异。',
  'quantity-chain-set-mismatch':'未处理：新旧版本的商品集合不同。',
  'quantity-product-already-decided':'未处理：商品已有其他决策，请重新核对。',
  'quantity-date-before-predecessor':'未处理：复核日期不能早于前版。',
});

function nativeValue(raw, field) {
  const native = raw[field], type = readType[field] ?? 'SINGLE_LINE_TEXT';
  requireBusiness(closed(native, ['type', 'value']) && native.type === type, 'licensed-quantity-command-field-type');
  const value = native.value === null && ['DATE', 'DROP_DOWN'].includes(type) ? '' : native.value;
  requireBusiness(typeof value === 'string' && value.length <= 4096, 'licensed-quantity-command-field-value');
  return value;
}

export function operationKey(scope, appId, recordId) {
  requireBusiness(id(appId) && id(recordId), 'licensed-quantity-command-identity');
  return digest({ protocol, scope_sha: digest(scope), command_app_id: appId, command_record_id: recordId });
}

export async function readCommand(client, entry, recordId) {
  const app = entry.binding.inbox_app_id;
  requireBusiness(id(app) && id(recordId) && entry.binding.creator_field === 'Created_by', 'licensed-quantity-command-identity');
  const fields = [...requestFields, ...resultFields, '$id', '$revision', 'Created_by'];
  const reply = await client('records', { app, query: `$id = "${recordId}" limit 2`, fields, totalCount: true });
  requireBusiness(closed(reply, ['records', 'totalCount']) && reply.totalCount === '1' &&
    Array.isArray(reply.records) && reply.records.length === 1, 'licensed-quantity-command-not-found');
  const [raw] = reply.records;
  requireBusiness(closed(raw, fields) && nativeValue(raw, '$id') === recordId, 'licensed-quantity-command-membership');
  const revision = nativeValue(raw, '$revision'), author = raw.Created_by;
  requireBusiness(id(revision) && closed(author, ['type', 'value']) && author.type === 'CREATOR' &&
    typeof author.value?.code === 'string' && author.value.code.length > 0 &&
    Object.keys(author.value).every(key => ['code', 'name'].includes(key)), 'licensed-quantity-command-creator');
  const readFields = keys => Object.fromEntries(keys.map(key => [key, nativeValue(raw, key)]));
  return { app_id: app, record_id: recordId, revision, creator_code: author.value.code,
    payload: readFields(requestFields), result: readFields(resultFields) };
}

function checkAuthority(loaded, entry, command) {
  requireBusiness(same(loaded.scope, target) && loaded.model.id === target.system_id &&
    loaded.domain.definition.id === target.system_id && same(entry.policy, pilotPolicy) &&
    loaded.authentication.username === pilotPolicy.executor_code, 'licensed-quantity-pilot-scope');
  requireBusiness(command.app_id === entry.binding.inbox_app_id && id(command.app_id) && id(command.record_id) &&
    !target.apps.some(({ app_id }) => app_id === command.app_id) &&
    closed(command.payload, requestFields) && closed(command.result, resultFields), 'licensed-quantity-command-binding');
  const { action, decision_key, decision_id, decision_revision, business_date, operands_basis, draft_json, previous_revision } = command.payload;
  requireBusiness(Object.hasOwn(actions,action)&&command.creator_code===entry.policy[actions[action]],'licensed-quantity-requester-role');
  requireBusiness(typeof decision_key==='string'&&Object.hasOwn(candidates,decision_key)&&
    typeof operands_basis==='string'&&operands_basis.length>0&&operands_basis.length<=4096&&
    typeof draft_json==='string'&&draft_json.length<=4096,'licensed-quantity-payload');
  requireBusiness(action==='quantity.submit'?
    decision_id===''&&decision_revision===''&&draft_json.length>0:
    id(decision_id)&&id(decision_revision)&&draft_json==='','licensed-quantity-reference');
  requireBusiness((action==='quantity.supersede'||action==='quantity.submit'&&candidates[decision_key].previous)?
    id(previous_revision):previous_revision==='','licensed-quantity-predecessor-reference');
  requireBusiness(action==='quantity.submit'||action===(candidates[decision_key].previous?'quantity.supersede':'quantity.confirm'),
    'licensed-quantity-action-version');
  businessDate(business_date);
}

function pristine(command) {
  requireBusiness(command.revision === '1' && resultFields.every(field => command.result[field] === ''), 'licensed-quantity-command-not-pristine');
}

function byKey(entities, key) {
  const matches=entities.filter(row=>row.record.record_key===key);
  requireBusiness(matches.length<=1,'licensed-quantity-ambiguous-target');
  return matches[0];
}

function pilotRows(before) {
  const source=byKey(before.roles.project,project);
  const scoped=before.roles.product.filter(row=>row.record.project_key===project);
  const goods=products.map(item=>byKey(scoped,item.product_key));
  requireBusiness(source&&goods.every((row,index)=>row&&row.record.jan===products[index].jan)&&scoped.length===goods.length,
    'licensed-quantity-product-scope');
  return {source,goods};
}

function sameBasis(text, rows) {
  const {value,errors}=parseStrictJson(text);
  requireBusiness(!errors.length&&Array.isArray(value)&&value.length===rows.length&&value.every((pair,index)=>
    Array.isArray(pair)&&pair.length===2&&pair[0]===rows[index].id&&id(pair[1])&&id(rows[index].revision)&&
    BigInt(pair[1])<=BigInt(rows[index].revision)),'licensed-quantity-operands-reference');
  return value.every((pair,index)=>pair[1]===rows[index].revision);
}

function draftItems(text) {
  const {value,errors}=parseStrictJson(text);
  requireBusiness(!errors.length&&Array.isArray(value)&&value.length===products.length&&value.every(row=>
    closed(row,quantities)&&quantities.every((field,index)=>typeof row[field]==='string'&&
      /^(0|[1-9][0-9]{0,8})$/.test(row[field])&&(index!==0||row[field]!=='0'))),'licensed-quantity-draft-values');
  return products.map((item,index)=>({...item,...value[index]}));
}

function businessRecord(row,candidate) {
  if(!row)return;
  const r=row.record;
  requireBusiness(r.project_key===project&&r.chain_key===chain&&r.version_number===candidate.version&&r.predecessor_key===candidate.previous&&
    r.items.length===products.length&&products.every(item=>r.items.some(row=>Object.keys(item).every(key=>item[key]===row[key]))),
    'licensed-quantity-decision-scope');
  return r;
}

function reference(row,revision,nativeId=row?.id) {
  requireBusiness(row&&id(row.revision)&&row.id===nativeId&&BigInt(revision)<=BigInt(row.revision),
    'licensed-quantity-target-reference');
  return row.revision===revision;
}

function checkEffects(decision, source, previous, goods, key, action) {
  if(action==='quantity.submit'){
    const [change]=decision.changes;
    requireBusiness(decision.changes.length===1&&change.kind==='create'&&change.role==='decision'&&change.key===key,
      'licensed-quantity-draft-scope');
    return;
  }
  const decisions=action==='quantity.supersede'?[source,previous]:[source];
  const exact=(role,row)=>decision.changes.some(change=>change.role===role&&change.kind==='update'&&
    change.key===row.record.record_key&&change.id===row.id&&change.revision===row.revision);
  requireBusiness(decision.changes.length===goods.length+decisions.length&&decisions.every(row=>exact('decision',row))&&
    goods.every(row=>exact('product',row)),'licensed-quantity-review-scope');
}

function derive(loaded,entry,command,before,{allowRefusal=false}={}) {
  const p=command.payload,candidate=candidates[p.decision_key],submit=p.action==='quantity.submit';
  requireBusiness(before.guard?.record?.scope_json===canonical(loaded.scope)&&id(before.guard.record.generation),'licensed-quantity-guard-missing');
  const {source:projectRow,goods}=pilotRows(before);
  const basisMatches=sameBasis(p.operands_basis,[projectRow,...goods]);
  const source=byKey(before.roles.decision,p.decision_key);
  const previous=candidate.previous?byKey(before.roles.decision,candidate.previous):undefined;
  const record=businessRecord(source,candidate);
  const priorRecord=businessRecord(previous,candidates[candidate.previous]);
  let refusal;
  if(submit&&source)refusal='licensed-quantity-duplicate-draft';
  if(!refusal&&candidate.previous){
    if(!reference(previous,p.previous_revision))refusal='licensed-quantity-stale-target';
    else if(priorRecord.state!=='confirmed')refusal='licensed-quantity-predecessor';
  }
  if(!submit&&!reference(source,p.decision_revision,p.decision_id))refusal='licensed-quantity-stale-target';
  if(!refusal&&!basisMatches)refusal='licensed-quantity-stale-operands';
  const today=new Date(Date.parse(before.captured_at)+8*60*60*1000).toISOString().slice(0,10);
  if(!refusal&&p.business_date>today)refusal='licensed-quantity-date';
  const base={schema_version:'0.1',system_id:target.system_id,contract_version:'0.1',business_date:p.business_date};
  const occurrence=`licensed-quantity:${command.app_id}:${command.record_id}`;
  const input=validateInput(submit?{
    ...base,kind:'source-business-preparation',fixture_id:occurrence,payload:{
      projects:[],products:[],decisions:[{
        record_key:p.decision_key,project_key:project,chain_key:chain,version_number:candidate.version,
        ...(candidate.previous?{predecessor_key:candidate.previous}:{}),items:draftItems(p.draft_json),
      }],
    },
  }:{
    ...base,kind:'source-business-command',source_key:p.decision_key,occurrence_key:occurrence,action_id:p.action,payload:{
      project_key:project,decision_key:p.decision_key,chain_key:chain,version_number:candidate.version,
      items_digest:record.items_digest,items:record.items,
      ...(priorRecord?{predecessor_key:priorRecord.record_key,predecessor_items_digest:priorRecord.items_digest}:{}),
    },
  },loaded.model);
  let plan,outcome='';
  if(!refusal){
    const decision=decisionFor(loaded.domain,input,before);
    if(decision.kind==='planned'){
      checkEffects(decision,source,previous,goods,p.decision_key,p.action);
      outcome=submit?'draft':priorRecord?'superseded':'confirmed';
      plan=decision;
    }else refusal=decision.code;
  }
  if(refusal){
    requireBusiness(allowRefusal&&Object.hasOwn(refusalMessages,refusal),refusal);
    plan={kind:'request-refused',code:refusal,changes:[]};
  }
  const scope_sha=digest(loaded.scope);
  const {decision_key,decision_id,decision_revision,previous_revision,operands_basis}=p;
  const semantic={protocol,scope_sha,input,authority:{
    initiator_code:command.creator_code,executor_code:entry.policy.executor_code,
    command:{app_id:command.app_id,record_id:command.record_id,submitted_revision:'1'},
    command_payload_sha:digest(command.payload),policy_sha:digest(entry.policy),
    ownership:{decision_key,decision_id,decision_revision,previous_revision,operands_basis,outcome},
  }};
  return {plan,identity:{scope_sha,semantic,semantic_sha:digest(semantic),
    operation_key:operationKey(loaded.scope,command.app_id,command.record_id)}};
}

export async function authorizeCommand(client, loaded, entry, command, before, options) {
  checkAuthority(loaded, entry, command);
  pristine(command);
  const codes = [entry.policy.executor_code, command.creator_code].sort();
  const reply = await client('users', { codes });
  requireBusiness(Array.isArray(reply?.users) && same(reply.users.map(user => user.code).sort(), codes) &&
    reply.users.every(user => user.valid === true), 'licensed-quantity-command-inactive-actor');
  return derive(loaded, entry, command, before, options);
}

function assertReceipt(loaded, before, plan, identity, receipt) {
  requireBusiness(sha(receipt?.implementation_sha) && typeof receipt.occurred_at === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(receipt.occurred_at), 'licensed-quantity-receipt-integrity');
  requireBusiness(same(receipt, expectedReceipt(loaded, identity, before, plan, receipt.occurred_at,
    loaded.authentication.username, receipt.implementation_sha)), 'licensed-quantity-receipt-integrity');
}

export function commandResult(loaded, identity, refusal) {
  if (refusal !== undefined) {
    requireBusiness(Object.hasOwn(refusalMessages, refusal), 'licensed-quantity-refusal-code');
    return { result_status: refusalMessages[refusal], result_operation_key: identity.operation_key,
      result_decision_key: '', result_link: '' };
  }
  const {decision_id,decision_key,outcome}=identity.semantic.authority.ownership;
  const status={draft:'草案已登记',confirmed:'数量已确认',superseded:'现行数量已替换'}[outcome];
  requireBusiness(status,'licensed-quantity-receipt-outcome');
  return {result_status:status,result_operation_key:identity.operation_key,result_decision_key:decision_key,
    result_link:decision_id?`${loaded.scope.origin}/k/97/show#record=${decision_id}`:''};
}

export function validateReceipt(loaded, entry, receipt, command, before) {
  checkAuthority(loaded, entry, command);
  requireBusiness(before && receipt?.revision === '1' && receipt.record?.entry_kind === 'operation', 'licensed-quantity-receipt-invalid');
  const { identity, plan } = derive(loaded, entry, command, before);
  assertReceipt(loaded, before, plan, identity, receipt.record);
  requireBusiness(command.revision === '2' && same(command.result, commandResult(loaded, identity)), 'licensed-quantity-receipt-result');
  return { identity, semantic: identity.semantic, effects: plan.changes };
}

export function nativeCommitRequest(loaded, entry, before, plan, receipt, identity, command) {
  checkAuthority(loaded, entry, command);
  pristine(command);
  const derived = derive(loaded, entry, command, before, { allowRefusal: true });
  requireBusiness(same(plan, derived.plan) && same(identity, derived.identity), 'licensed-quantity-command-commit-drift');
  const refusing = plan.kind === 'request-refused';
  if (refusing) requireBusiness(receipt === null, 'licensed-quantity-refusal-receipt');
  else assertReceipt(loaded, before, plan, identity, receipt);
  const request = refusing ? { requests: [] } : commitRequest(loaded.scope, loaded.model, before, plan, receipt);
  const record = Object.fromEntries(Object.entries(commandResult(loaded, identity, plan.code)).map(([key, value]) => [key, { value }]));
  request.requests.push({ method: 'PUT', api: '/k/v1/records.json', payload: {
    app: command.app_id, records: [{ id: command.record_id, revision: '1', record }],
  } });
  requireBusiness(request.requests.length <= 20 && Buffer.byteLength(canonical(request)) <= 1048576, 'atomic-request-limit');
  return request;
}

export function nativeResponseMapping(reply, request, loaded, before, command) {
  requireBusiness(closed(reply, ['results']) && Array.isArray(reply.results) && reply.results.length === request.requests.length &&
    same(reply.results.at(-1), { records: [{ id: command.record_id, revision: '2' }] }), 'licensed-quantity-command-bulk-response');
  return request.requests.length === 1 ? null : responseMapping(
    { results: reply.results.slice(0, -1) }, { requests: request.requests.slice(0, -1) }, loaded.scope, before,
  );
}

export function verifyCommandResult(loaded, identity, before, after, refusal) {
  requireBusiness(before.revision === '1' && after.revision === '2' && before.app_id === after.app_id &&
    before.record_id === after.record_id && before.creator_code === after.creator_code &&
    same(before.payload, after.payload) && same(after.result, commandResult(loaded, identity, refusal)), 'licensed-quantity-command-result-readback');
  return true;
}
