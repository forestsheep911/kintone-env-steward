import { businessDate, canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { validateInput } from '../source-business/model.mjs';
import { commitRequest, decisionFor, expectedReceipt, responseMapping } from '../source-business/transaction.mjs';
import { candidates, components, models, pilotPolicy, requestFields, resultFields, ruleset, target } from './configuration.mjs';

import { parseStrictJson } from '../strict-json.mjs';

export const protocol = 'machine-configuration-native-command/0.1';
export { requestFields, resultFields };
const actions = Object.freeze({ 'configuration.submit': 'designer_code', 'configuration.check': 'designer_code', 'configuration.freeze': 'reviewer_code' });
const id = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const sha = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const same = (left, right) => canonical(left) === canonical(right);
const closed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const readType = {
  action: 'DROP_DOWN', business_date: 'DATE', rules_basis: 'MULTI_LINE_TEXT', draft_json: 'MULTI_LINE_TEXT',
  $id: '__ID__', $revision: '__REVISION__',
};

export const refusalMessages = Object.freeze({
  'machine-configuration-stale-target': '未处理：配置已经变化，请重新读取。',
  'machine-configuration-stale-rules': '未处理：规则集已经变化，请按最新规则重查。',
  'machine-configuration-duplicate-draft': '未处理：此版本已登记，请查看原配置。',
  'machine-configuration-predecessor': '未处理：前版尚未到达本次建版所需的状态。',
  'machine-configuration-date': '未处理：日期超出有效范围，请核对检查日期。',
  'configuration-frozen': '未处理：配置已冻结，请登记新版本。',
  'configuration-not-passed': '未处理：配置检查通过后才能冻结。',
  'stale-check-digest': '未处理：上次检查的依据已变化，请重新检查。',
  'quantity-overflow': '未处理：计算数量超出范围，请调整机台数或组件。',
});

function nativeValue(raw, field) {
  const native = raw[field], type = readType[field] ?? 'SINGLE_LINE_TEXT';
  requireBusiness(closed(native, ['type', 'value']) && native.type === type, 'machine-configuration-command-field-type');
  const value = native.value === null && ['DATE', 'DROP_DOWN'].includes(type) ? '' : native.value;
  requireBusiness(typeof value === 'string' && value.length <= 4096, 'machine-configuration-command-field-value');
  return value;
}

export function operationKey(scope, appId, recordId) {
  requireBusiness(id(appId) && id(recordId), 'machine-configuration-command-identity');
  return digest({ protocol, scope_sha: digest(scope), command_app_id: appId, command_record_id: recordId });
}

export async function readCommand(client, entry, recordId) {
  const app = entry.binding.inbox_app_id;
  requireBusiness(id(app) && id(recordId) && entry.binding.creator_field === 'Created_by', 'machine-configuration-command-identity');
  const fields = [...requestFields, ...resultFields, '$id', '$revision', 'Created_by'];
  const reply = await client('records', { app, query: `$id = "${recordId}" limit 2`, fields, totalCount: true });
  requireBusiness(closed(reply, ['records', 'totalCount']) && reply.totalCount === '1' &&
    Array.isArray(reply.records) && reply.records.length === 1, 'machine-configuration-command-not-found');
  const [raw] = reply.records;
  requireBusiness(closed(raw, fields) && nativeValue(raw, '$id') === recordId, 'machine-configuration-command-membership');
  const revision = nativeValue(raw, '$revision'), author = raw.Created_by;
  requireBusiness(id(revision) && closed(author, ['type', 'value']) && author.type === 'CREATOR' &&
    typeof author.value?.code === 'string' && author.value.code.length > 0 &&
    Object.keys(author.value).every(key => ['code', 'name'].includes(key)), 'machine-configuration-command-creator');
  const readFields = keys => Object.fromEntries(keys.map(key => [key, nativeValue(raw, key)]));
  return { app_id: app, record_id: recordId, revision, creator_code: author.value.code,
    payload: readFields(requestFields), result: readFields(resultFields) };
}

function checkAuthority(loaded, entry, command) {
  requireBusiness(same(loaded.scope, target) && loaded.model.id === target.system_id &&
    loaded.domain.definition.id === target.system_id && same(entry.policy, pilotPolicy) &&
    loaded.authentication.username === pilotPolicy.executor_code, 'machine-configuration-pilot-scope');
  requireBusiness(command.app_id === entry.binding.inbox_app_id && id(command.app_id) && id(command.record_id) &&
    !target.apps.some(({ app_id }) => app_id === command.app_id) &&
    closed(command.payload, requestFields) && closed(command.result, resultFields), 'machine-configuration-command-binding');
  const { action, configuration_key, configuration_id, configuration_revision, business_date, rules_basis, draft_json } = command.payload;
  requireBusiness(Object.hasOwn(actions,action)&&command.creator_code===entry.policy[actions[action]],'machine-configuration-requester-role');
  requireBusiness(typeof configuration_key==='string'&&Object.hasOwn(candidates,configuration_key)&&
    typeof rules_basis==='string'&&rules_basis.length>0&&rules_basis.length<=4096&&
    typeof draft_json==='string'&&draft_json.length<=4096,'machine-configuration-payload');
  requireBusiness(action==='configuration.submit'?
    configuration_id===''&&configuration_revision===''&&draft_json.length>0:
    id(configuration_id)&&id(configuration_revision)&&draft_json==='','machine-configuration-reference');
  businessDate(business_date);
}

function pristine(command) {
  requireBusiness(command.revision === '1' && resultFields.every(field => command.result[field] === ''), 'machine-configuration-command-not-pristine');
}

const ruleRoles=['machine_model','component','prohibition'];
function checkedRules(value,before) {
  const {value:basis,errors}=parseStrictJson(value);
  requireBusiness(errors.length===0&&closed(basis,ruleRoles),'machine-configuration-rules-basis');
  let changed=false;
  for(const role of ruleRoles){
    const list=before.roles[role].filter(row=>row.record.ruleset_key===ruleset)
      .sort((a,b)=>a.record.record_key.localeCompare(b.record.record_key,'en'));
    const expectedKeys=role==='machine_model'?models:role==='component'?components:null;
    requireBusiness(expectedKeys ? same(list.map(row=>row.record.record_key),[...expectedKeys].sort()) : list.length===1&&
      list[0].record.source_component_key===components[1]&&list[0].record.prohibited_component_key===components[2],
    'machine-configuration-ruleset');
    requireBusiness(Array.isArray(basis[role])&&basis[role].length===list.length&&basis[role].every((pair,index)=>
      Array.isArray(pair)&&pair.length===2&&pair[0]===list[index].id&&id(pair[1])&&id(list[index].revision)&&
      BigInt(pair[1])<=BigInt(list[index].revision)),'machine-configuration-rules-identity');
    changed=changed||basis[role].some((pair,index)=>pair[1]!==list[index].revision);
  }
  return changed;
}

function draftFrom(text) {
  const {value,errors}=parseStrictJson(text);
  const keys=['model_key','machine_count','tax_mode','tax_rate','selections'];
  requireBusiness(errors.length===0&&closed(value,keys)&&models.includes(value.model_key)&&
    typeof value.machine_count==='string'&&/^(?:[1-9][0-9]{0,2}|1000)$/.test(value.machine_count)&&
    ['included','excluded'].includes(value.tax_mode)&&typeof value.tax_rate==='string'&&
    (value.tax_rate===''||/^(?:(?:0|[1-9][0-9]?)\.[0-9]{3}|100\.000)$/.test(value.tax_rate))&&
    Array.isArray(value.selections)&&value.selections.length>0&&value.selections.length<=components.length&&
    value.selections.every(row=>closed(row,['line_key','component_key','selection_kind'])&&
      ['L1','L2','L3'].includes(row.line_key)&&components.includes(row.component_key)&&['standard','option'].includes(row.selection_kind))&&
    new Set(value.selections.map(row=>row.line_key)).size===value.selections.length&&
    new Set(value.selections.map(row=>row.component_key)).size===value.selections.length,
  'machine-configuration-draft-values');
  const {tax_rate,...rest}=value;
  return {...rest,...(tax_rate?{tax_rate}:{})};
}

function derive(loaded,entry,command,before,{allowRefusal=false}={}) {
  const {action,configuration_key,configuration_id,configuration_revision,business_date,rules_basis,draft_json}=command.payload;
  requireBusiness(before.guard?.record?.scope_json===canonical(loaded.scope)&&id(before.guard.record.generation),'machine-configuration-guard-missing');
  const changedRules=checkedRules(rules_basis,before);
  const candidate=candidates[configuration_key];
  const records=before.roles.configuration.filter(row=>row.record.record_key===configuration_key);
  requireBusiness(records.length<=1,'machine-configuration-ambiguous');
  const [source]=records, record=source?.record;
  if(record)requireBusiness(record.ruleset_key===ruleset&&record.configuration_key===candidate.family&&
    record.version_number===String(candidate.version)&&record.previous_configuration_key===candidate.previous,'machine-configuration-source-drift');
  const observed=new Date(Date.parse(before.captured_at)+8*60*60*1000).toISOString().slice(0,10);
  const tooLate=business_date>observed;
  const base={schema_version:'0.1',system_id:target.system_id,contract_version:'0.1',business_date};
  const occurrence=`machine-configuration:${command.app_id}:${command.record_id}`;
  const submitting=action==='configuration.submit', freezing=action==='configuration.freeze';
  let input,refusal;
  if(submitting) {
    input=validateInput({...base,kind:'source-business-preparation',fixture_id:occurrence,payload:{
      models:[],components:[],prohibitions:[],configurations:[{
        ...draftFrom(draft_json),record_key:configuration_key,configuration_key:candidate.family,version_number:candidate.version,
        ruleset_key:ruleset,...(candidate.previous?{previous_configuration_key:candidate.previous}:{}),
      }],
    }},loaded.model);
    if(source)refusal='machine-configuration-duplicate-draft';
    else if(candidate.previous&&!before.roles.configuration.some(row=>row.record.record_key===candidate.previous&&
      row.record.configuration_key===candidate.family&&row.record.state===candidate.previousState))refusal='machine-configuration-predecessor';
  } else {
    requireBusiness(source&&source.id===configuration_id&&id(source.revision)&&
      BigInt(configuration_revision)<=BigInt(source.revision),'machine-configuration-source-reference');
    requireBusiness(!freezing||sha(record.check_digest),'configuration-not-passed');
    const selections=record.selections.filter(row=>row.row_kind==='selection').map(({line_key,component_key,selection_kind})=>
      ({line_key,component_key,selection_kind}));
    input=validateInput({...base,kind:'source-business-command',source_key:configuration_key,action_id:action,
      occurrence_key:occurrence,payload:{
        configuration_record_key:record.record_key,configuration_key:record.configuration_key,version_number:Number(record.version_number),
        model_key:record.model_key,ruleset_key:ruleset,rules_digest:loaded.domain.rulesDigest(before.roles,ruleset),
        machine_count:record.machine_count,tax_mode:record.tax_mode,...(record.tax_rate?{tax_rate:record.tax_rate}:{}),selections,
        ...(freezing?{expected_check_digest:record.check_digest}:{}),
      },
    },loaded.model);
    if(source.revision!==configuration_revision)refusal='machine-configuration-stale-target';
    else if(record.checked_date&&business_date<record.checked_date)refusal='machine-configuration-date';
  }
  if(!refusal&&changedRules)refusal='machine-configuration-stale-rules';
  if(!refusal&&tooLate)refusal='machine-configuration-date';
  let plan,outcome='';
  if(!refusal) {
    const decision=decisionFor(loaded.domain,input,before);
    if(decision.kind==='planned'){
      const [change]=decision.changes;
      requireBusiness(decision.changes.length===1&&change.role==='configuration'&&change.key===configuration_key&&
        (submitting?change.kind==='create':change.kind==='update'&&change.id===source.id&&change.revision===source.revision),
      'machine-configuration-effect-scope');
      outcome=change.record.state;
      plan=decision;
    }else refusal=decision.code;
  }
  if(refusal){
    requireBusiness(allowRefusal&&Object.hasOwn(refusalMessages,refusal),refusal);
    plan={kind:'request-refused',code:refusal,changes:[]};
  }
  const scope_sha=digest(loaded.scope);
  const semantic={protocol,scope_sha,input,authority:{
    initiator_code:command.creator_code,executor_code:entry.policy.executor_code,
    command:{app_id:command.app_id,record_id:command.record_id,submitted_revision:'1'},
    command_payload_sha:digest(command.payload),policy_sha:digest(entry.policy),
    ownership:{configuration_key,configuration_id,configuration_revision,rules_basis,outcome},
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
    reply.users.every(user => user.valid === true), 'machine-configuration-command-inactive-actor');
  return derive(loaded, entry, command, before, options);
}

function assertReceipt(loaded, before, plan, identity, receipt) {
  requireBusiness(sha(receipt?.implementation_sha) && typeof receipt.occurred_at === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(receipt.occurred_at), 'machine-configuration-receipt-integrity');
  requireBusiness(same(receipt, expectedReceipt(loaded, identity, before, plan, receipt.occurred_at,
    loaded.authentication.username, receipt.implementation_sha)), 'machine-configuration-receipt-integrity');
}

export function commandResult(loaded, identity, refusal) {
  if (refusal !== undefined) {
    requireBusiness(Object.hasOwn(refusalMessages, refusal), 'machine-configuration-refusal-code');
    return { result_status: refusalMessages[refusal], result_operation_key: identity.operation_key,
      result_configuration_key: '', result_link: '' };
  }
  const {configuration_id,configuration_key,outcome}=identity.semantic.authority.ownership;
  const status={draft:'草案已登记',checked_pass:'检查通过',checked_fail:'检查发现问题',frozen:'已冻结'}[outcome];
  requireBusiness(status,'machine-configuration-receipt-outcome');
  return {result_status:status,result_operation_key:identity.operation_key,result_configuration_key:configuration_key,
    result_link:configuration_id?`${loaded.scope.origin}/k/89/show#record=${configuration_id}`:''};
}

export function validateReceipt(loaded, entry, receipt, command, before) {
  checkAuthority(loaded, entry, command);
  requireBusiness(before && receipt?.revision === '1' && receipt.record?.entry_kind === 'operation', 'machine-configuration-receipt-invalid');
  const { identity, plan } = derive(loaded, entry, command, before);
  assertReceipt(loaded, before, plan, identity, receipt.record);
  requireBusiness(command.revision === '2' && same(command.result, commandResult(loaded, identity)), 'machine-configuration-receipt-result');
  return { identity, semantic: identity.semantic, effects: plan.changes };
}

export function nativeCommitRequest(loaded, entry, before, plan, receipt, identity, command) {
  checkAuthority(loaded, entry, command);
  pristine(command);
  const derived = derive(loaded, entry, command, before, { allowRefusal: true });
  requireBusiness(same(plan, derived.plan) && same(identity, derived.identity), 'machine-configuration-command-commit-drift');
  const refusing = plan.kind === 'request-refused';
  if (refusing) requireBusiness(receipt === null, 'machine-configuration-refusal-receipt');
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
    same(reply.results.at(-1), { records: [{ id: command.record_id, revision: '2' }] }), 'machine-configuration-command-bulk-response');
  return request.requests.length === 1 ? null : responseMapping(
    { results: reply.results.slice(0, -1) }, { requests: request.requests.slice(0, -1) }, loaded.scope, before,
  );
}

export function verifyCommandResult(loaded, identity, before, after, refusal) {
  requireBusiness(before.revision === '1' && after.revision === '2' && before.app_id === after.app_id &&
    before.record_id === after.record_id && before.creator_code === after.creator_code &&
    same(before.payload, after.payload) && same(after.result, commandResult(loaded, identity, refusal)), 'machine-configuration-command-result-readback');
  return true;
}
