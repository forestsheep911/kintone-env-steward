import { businessDate, canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { validateInput } from '../source-business/model.mjs';
import { commitRequest, decisionFor, expectedReceipt, responseMapping } from '../source-business/transaction.mjs';
import { contracts, plans, pilotPolicy, requestFields, resultFields, target } from './configuration.mjs';

export const protocol = 'installment-billing-native-command/0.1';
export { requestFields, resultFields };
const actions = Object.freeze({ 'billing.generate': 'planner_code', 'billing.request': 'planner_code', 'billing.register': 'registrar_code' });
const id = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const sha = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const same = (left, right) => canonical(left) === canonical(right);
const closed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const readType = {
  action: 'DROP_DOWN', business_date: 'DATE', registered_date: 'DATE',
  $id: '__ID__', $revision: '__REVISION__',
};

export const refusalMessages=Object.freeze({
  'installment-billing-stale-target':'未处理：合同、计划或期次已有更新，请重新读取。',
  'installment-billing-date':'未处理：业务日期不能晚于今天。',
  'billing-case-unconfirmed':'未处理：案件尚未确认，当前不能生成排期或申请。',
  'billing-already-generated':'未处理：本版已有排期，请查看当前计划。',
  'billing-requests-block-version':'未处理：已有内部申请，当前计划不能换版。',
  'billing-current-predecessor-mismatch':'未处理：前版与当前计划不同，请重新读取。',
  'billing-predecessor-not-generated':'未处理：前版状态或生成日期不支持替换。',
  'billing-period-not-divisible':'未处理：合同期间不能按所选期数整分。',
  'billing-plan-not-current':'未处理：请从当前计划办理。',
  'billing-already-requested':'未处理：本版已生成内部申请。',
  'billing-request-date-order':'未处理：申请日期不能早于排期生成日。',
  'billing-request-not-pending':'未处理：此期已登记或不再待处理。',
  'billing-registration-date-or-reference':'未处理：请核对登记日期和内部凭据。',
  'billing-contract-exceeded':'未处理：累计登记将超出合同金额。',
});

function nativeValue(raw, field) {
  const native = raw[field], type = readType[field] ?? 'SINGLE_LINE_TEXT';
  requireBusiness(closed(native, ['type', 'value']) && native.type === type, 'installment-billing-command-field-type');
  const value = native.value === null && ['DATE', 'DROP_DOWN'].includes(type) ? '' : native.value;
  requireBusiness(typeof value === 'string' && value.length <= 4096, 'installment-billing-command-field-value');
  return value;
}

export function operationKey(scope, appId, recordId) {
  requireBusiness(id(appId) && id(recordId), 'installment-billing-command-identity');
  return digest({ protocol, scope_sha: digest(scope), command_app_id: appId, command_record_id: recordId });
}

export async function readCommand(client, entry, recordId) {
  const app = entry.binding.inbox_app_id;
  requireBusiness(id(app) && id(recordId) && entry.binding.creator_field === 'Created_by', 'installment-billing-command-identity');
  const fields = [...requestFields, ...resultFields, '$id', '$revision', 'Created_by'];
  const reply = await client('records', { app, query: `$id = "${recordId}" limit 2`, fields, totalCount: true });
  requireBusiness(closed(reply, ['records', 'totalCount']) && reply.totalCount === '1' &&
    Array.isArray(reply.records) && reply.records.length === 1, 'installment-billing-command-not-found');
  const [raw] = reply.records;
  requireBusiness(closed(raw, fields) && nativeValue(raw, '$id') === recordId, 'installment-billing-command-membership');
  const revision = nativeValue(raw, '$revision'), author = raw.Created_by;
  requireBusiness(id(revision) && closed(author, ['type', 'value']) && author.type === 'CREATOR' &&
    typeof author.value?.code === 'string' && author.value.code.length > 0 &&
    Object.keys(author.value).every(key => ['code', 'name'].includes(key)), 'installment-billing-command-creator');
  const readFields = keys => Object.fromEntries(keys.map(key => [key, nativeValue(raw, key)]));
  return { app_id: app, record_id: recordId, revision, creator_code: author.value.code,
    payload: readFields(requestFields), result: readFields(resultFields) };
}

function checkAuthority(loaded, entry, command) {
  requireBusiness(same(loaded.scope, target) && loaded.model.id === target.system_id &&
    loaded.domain.definition.id === target.system_id && same(entry.policy, pilotPolicy) &&
    loaded.authentication.username === pilotPolicy.executor_code, 'installment-billing-pilot-scope');
  requireBusiness(command.app_id === entry.binding.inbox_app_id && id(command.app_id) && id(command.record_id) &&
    !target.apps.some(({ app_id }) => app_id === command.app_id) &&
    closed(command.payload, requestFields) && closed(command.result, resultFields), 'installment-billing-command-binding');
  const p=command.payload;
  requireBusiness(Object.hasOwn(actions,p.action)&&command.creator_code===entry.policy[actions[p.action]],'installment-billing-requester-role');
  requireBusiness([p.contract_id,p.contract_revision,p.plan_id,p.plan_revision].every(id)&&
    (p.previous_revision===''||p.action==='billing.generate'&&id(p.previous_revision)), 'installment-billing-reference');
  const registration=[p.registration_id,p.registration_revision,p.registered_date,p.registration_reference];
  if(p.action==='billing.register'){
    requireBusiness(id(p.registration_id)&&id(p.registration_revision)&&typeof p.registration_reference==='string'&&
      p.registration_reference.trim()===p.registration_reference&&p.registration_reference.length>0&&
      [...p.registration_reference].length<=255,'installment-billing-registration-fields');
    businessDate(p.registered_date);
  }else requireBusiness(registration.every(value=>value===''),'installment-billing-extra-registration-fields');
  businessDate(p.business_date);
}

function pristine(command) {
  requireBusiness(command.revision === '1' && resultFields.every(field => command.result[field] === ''), 'installment-billing-command-not-pristine');
}

const planInputs=['version_number','previous_plan_key','service_kind','start_date','end_date','period_months','installment_count',
  'same_month','currency','sales_gross','sales_net','cost_gross','cost_net','inputs_digest'];

function tracked(rows,nativeId,revision){
  const matches=rows.filter(row=>row.id===nativeId);
  requireBusiness(matches.length===1&&id(matches[0].revision)&&BigInt(revision)<=BigInt(matches[0].revision),'installment-billing-target');
  return matches[0];
}

function derive(loaded,entry,command,before,{allowRefusal=false}={}) {
  const p=command.payload;
  requireBusiness(before.guard?.record?.scope_json===canonical(loaded.scope)&&id(before.guard.record.generation),'installment-billing-guard-missing');
  const contract=tracked(before.roles.contract,p.contract_id,p.contract_revision);
  const plan=tracked(before.roles.plan,p.plan_id,p.plan_revision);
  const c=contract.record,r=plan.record,expected=plans[r.record_key];
  requireBusiness(Object.hasOwn(contracts,c.record_key)&&contracts[c.record_key]===c.case_key&&
    Object.hasOwn(plans,r.record_key)&&expected.contract===c.record_key&&r.contract_key===c.record_key&&
    expected.number===r.version_number&&expected.previous===r.previous_plan_key,'installment-billing-pilot-association');
  const generating=p.action==='billing.generate',registering=p.action==='billing.register';
  let previous,request;
  if(generating&&expected.previous){
    const matches=before.roles.plan.filter(row=>row.record.record_key===expected.previous);
    requireBusiness(matches.length===1&&matches[0].record.contract_key===c.record_key&&id(p.previous_revision)&&
      id(matches[0].revision)&&BigInt(p.previous_revision)<=BigInt(matches[0].revision),'installment-billing-predecessor-reference');
    [previous]=matches;
  }else requireBusiness(p.previous_revision==='','installment-billing-unexpected-predecessor');
  if(registering){
    request=tracked(before.roles.billing_request,p.registration_id,p.registration_revision);
    requireBusiness(request.record.contract_key===c.record_key&&request.record.plan_key===r.record_key&&
      r.installments.some(item=>item.line_key===request.record.installment_line_key),'installment-billing-request-association');
  }
  const x=request?.record, day=p.business_date;
  const observed=new Date(Date.parse(before.captured_at)+8*60*60*1000).toISOString().slice(0,10);
  const stale=contract.revision!==p.contract_revision||plan.revision!==p.plan_revision||
    previous&&previous.revision!==p.previous_revision||request&&request.revision!==p.registration_revision;
  const base={contract_key:c.record_key,case_key:c.case_key,plan_key:r.record_key};
  const input=validateInput({
    schema_version:'0.1',kind:'source-business-command',system_id:target.system_id,contract_version:'0.1',
    action_id:p.action,source_key:x?.record_key??r.record_key,occurrence_key:`installment-billing:${command.app_id}:${command.record_id}`,
    business_date:day,payload:generating ? {...base,...Object.fromEntries(planInputs.map(key=>[key,r[key]]))}
      : registering ? {...base,plan_version:r.version_number,request_key:x.record_key,installment_line_key:x.installment_line_key,
        amount_digest:x.amount_digest,sales_gross:x.sales_gross,registered_date:p.registered_date,registration_reference:p.registration_reference}
      : {...base,version_number:r.version_number,inputs_digest:r.inputs_digest,schedule_digest:r.schedule_digest},
  },loaded.model);
  let refusal=stale?'installment-billing-stale-target':day>observed?'installment-billing-date':'';
  let outcome;
  if(!refusal){
    const decision=decisionFor(loaded.domain,input,before);
    if(decision.kind==='planned'){
      checkEffects({decision,generating,registering,contract,plan,request,previous});
      outcome=decision;
    }else refusal=decision.code;
  }
  if(refusal){
    requireBusiness(allowRefusal&&Object.hasOwn(refusalMessages,refusal),refusal);
    outcome={kind:'request-refused',code:refusal,changes:[]};
  }
  const scope_sha=digest(loaded.scope);
  const semantic={protocol,scope_sha,input,authority:{
    initiator_code:command.creator_code,executor_code:entry.policy.executor_code,
    command:{app_id:command.app_id,record_id:command.record_id,submitted_revision:'1'},
    command_payload_sha:digest(command.payload),policy_sha:digest(entry.policy),
    ownership:{contract_id:p.contract_id,contract_revision:p.contract_revision,plan_id:p.plan_id,plan_revision:p.plan_revision,
      plan_key:r.record_key,previous_revision:p.previous_revision,registration_id:p.registration_id,registration_revision:p.registration_revision},
  }};
  return {plan:outcome,identity:{scope_sha,semantic,semantic_sha:digest(semantic),
    operation_key:operationKey(loaded.scope,command.app_id,command.record_id)}};
}

function checkEffects({decision,generating,registering,contract,plan,request,previous}){
  const updateMatches=(change,role,rows)=>change.kind==='update'&&change.role===role&&
    rows.some(row=>row&&row.id===change.id&&row.revision===change.revision&&row.record.record_key===change.key);
  const {changes}=decision;
  if(generating){
    requireBusiness(changes.length===(previous?3:2)&&changes.filter(change=>updateMatches(change,'contract',[contract])).length===1&&
      changes.filter(change=>updateMatches(change,'plan',[plan,previous])).length===changes.length-1,'installment-billing-generate-scope');
    return;
  }
  if(registering){
    requireBusiness(changes.length===2&&changes.some(change=>updateMatches(change,'contract',[contract]))&&
      changes.some(change=>updateMatches(change,'billing_request',[request])),'installment-billing-register-scope');
    return;
  }
  const created=changes.filter(change=>change.kind==='create'&&change.role==='billing_request'&&
    change.record.contract_key===contract.record.record_key&&change.record.plan_key===plan.record.record_key);
  const items=plan.record.installments;
  requireBusiness(changes.length===items.length+1&&created.length===items.length&&
    items.every(item=>created.some(change=>change.record.installment_line_key===item.line_key))&&
    changes.some(change=>updateMatches(change,'plan',[plan])),'installment-billing-request-scope');
}

export async function authorizeCommand(client, loaded, entry, command, before, options) {
  checkAuthority(loaded, entry, command);
  pristine(command);
  const codes = [entry.policy.executor_code, command.creator_code].sort();
  const reply = await client('users', { codes });
  requireBusiness(Array.isArray(reply?.users) && same(reply.users.map(user => user.code).sort(), codes) &&
    reply.users.every(user => user.valid === true), 'installment-billing-command-inactive-actor');
  return derive(loaded, entry, command, before, options);
}

function assertReceipt(loaded, before, plan, identity, receipt) {
  requireBusiness(sha(receipt?.implementation_sha) && typeof receipt.occurred_at === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(receipt.occurred_at), 'installment-billing-receipt-integrity');
  requireBusiness(same(receipt, expectedReceipt(loaded, identity, before, plan, receipt.occurred_at,
    loaded.authentication.username, receipt.implementation_sha)), 'installment-billing-receipt-integrity');
}

export function commandResult(loaded, identity, refusal) {
  if (refusal !== undefined) {
    requireBusiness(Object.hasOwn(refusalMessages, refusal), 'installment-billing-refusal-code');
    return { result_status: refusalMessages[refusal], result_operation_key: identity.operation_key,
      result_plan_key: '', result_link: '' };
  }
  const {plan_id,plan_key,registration_id}=identity.semantic.authority.ownership;
  const action=identity.semantic.input.action_id;
  return {result_status:{'billing.generate':'排期已生成','billing.request':'内部申请已创建','billing.register':'已内部登记'}[action],
    result_operation_key:identity.operation_key,result_plan_key:plan_key,
    result_link:`${loaded.scope.origin}/k/${registration_id?'93':'92'}/show#record=${registration_id||plan_id}`};
}

export function validateReceipt(loaded, entry, receipt, command, before) {
  checkAuthority(loaded, entry, command);
  requireBusiness(before && receipt?.revision === '1' && receipt.record?.entry_kind === 'operation', 'installment-billing-receipt-invalid');
  const { identity, plan } = derive(loaded, entry, command, before);
  assertReceipt(loaded, before, plan, identity, receipt.record);
  requireBusiness(command.revision === '2' && same(command.result, commandResult(loaded, identity)), 'installment-billing-receipt-result');
  return { identity, semantic: identity.semantic, effects: plan.changes };
}

export function nativeCommitRequest(loaded, entry, before, plan, receipt, identity, command) {
  checkAuthority(loaded, entry, command);
  pristine(command);
  const derived = derive(loaded, entry, command, before, { allowRefusal: true });
  requireBusiness(same(plan, derived.plan) && same(identity, derived.identity), 'installment-billing-command-commit-drift');
  const refusing = plan.kind === 'request-refused';
  if (refusing) requireBusiness(receipt === null, 'installment-billing-refusal-receipt');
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
    same(reply.results.at(-1), { records: [{ id: command.record_id, revision: '2' }] }), 'installment-billing-command-bulk-response');
  return request.requests.length === 1 ? null : responseMapping(
    { results: reply.results.slice(0, -1) }, { requests: request.requests.slice(0, -1) }, loaded.scope, before,
  );
}

export function verifyCommandResult(loaded, identity, before, after, refusal) {
  requireBusiness(before.revision === '1' && after.revision === '2' && before.app_id === after.app_id &&
    before.record_id === after.record_id && before.creator_code === after.creator_code &&
    same(before.payload, after.payload) && same(after.result, commandResult(loaded, identity, refusal)), 'installment-billing-command-result-readback');
  return true;
}
