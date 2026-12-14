import test from 'node:test';
import assert from 'node:assert/strict';
import * as domain from '../tools/source-business/domains/machine-component-configuration.mjs';
import { harness } from './fixtures/source-domains-b.mjs';
import { guardRecord } from '../tools/source-business/transaction.mjs';
import { candidates, components, models, pilotPolicy, resultFields, ruleset, target } from '../tools/machine-configuration-entry/configuration.mjs';
import { authorizeCommand } from '../tools/machine-configuration-entry/contract.mjs';

const [first,next,review]=Object.keys(candidates);
const loaded={scope:target,model:domain.definition,domain,authentication:{username:pilotPolicy.executor_code}};
const entry={binding:{inbox_app_id:'108',creator_field:'Created_by'},policy:pilotPolicy};

function fixture() {
  const h=harness(domain);
  h.prepare({
    models:models.map((key,index)=>({record_key:key,model_name:'合成机型 '+index,ruleset_key:ruleset,active:'yes'})),
    components:components.map((key,index)=>({record_key:key,component_name:'合成组件 '+index,ruleset_key:ruleset,
      minimum_quantity:'2.000',active:'yes',allowed_models:index===1?[]:[{line_key:'A',model_key:models[index===0?0:1]}]})),
    prohibitions:[{ruleset_key:ruleset,source_component_key:components[1],prohibited_component_key:components[2],reason:'禁配测试'}],
    configurations:[],
  });
  h.before.guard={id:'99',revision:'1',record:guardRecord(target,{guard:null}),table_ids:{}};
  h.before.captured_at='2026-11-19T03:00:00Z';
  let sequence=1;
  const basis=()=>JSON.stringify(Object.fromEntries(['machine_model','component','prohibition'].map(role=>[
    role,[...h.before.roles[role]].sort((a,b)=>a.record.record_key.localeCompare(b.record.record_key,'en')).map(row=>[row.id,row.revision]),
  ])));
  function request(action,key,draft={},rulesBasis=basis()) {
    const source=action==='configuration.submit'?null:h.before.roles.configuration.find(row=>row.record.record_key===key);
    return {
      app_id:'108',record_id:String(sequence++),revision:'1',
      creator_code:action==='configuration.freeze'?pilotPolicy.reviewer_code:pilotPolicy.designer_code,
      result:Object.fromEntries(resultFields.map(field=>[field,''])),
      payload:{action,configuration_key:key,configuration_id:source?.id||'',configuration_revision:source?.revision||'',
        business_date:'2026-11-19',rules_basis:rulesBasis,
        draft_json:action==='configuration.submit'?JSON.stringify({
          model_key:models[0],machine_count:'3',tax_mode:'excluded',tax_rate:'',
          selections:[{line_key:'L1',component_key:components[0],selection_kind:'standard'}],...draft,
        }):'',
      },
    };
  }
  const client=async(endpoint,{codes})=>{
    assert.equal(endpoint,'users');
    return {users:codes.map(code=>({code,valid:true}))};
  };
  const authorize=request=>authorizeCommand(client,loaded,entry,request,h.before,{allowRefusal:true});
  const apply=async(request)=>{
    const outcome=await authorize(request);
    assert.equal(outcome.plan.kind,'planned',JSON.stringify(outcome.plan));
    h.apply(outcome.identity.semantic.input);
    return outcome;
  };
  return {h,basis,request,authorize,apply};
}

test('the adapter submits a clean draft, calculates quantities and binds rules before a reviewer freezes it',async()=>{
  const {h,basis,request,authorize,apply}=fixture();
  const unsupported=await authorize(request('configuration.submit',next));
  assert.equal(unsupported.plan.code,'machine-configuration-predecessor');
  await apply(request('configuration.submit',first));
  assert.equal(h.record('configuration',first).check_digest,'');
  const checked=await apply(request('configuration.check',first));
  assert.equal(checked.identity.semantic.authority.ownership.outcome,'checked_pass');
  assert.equal(h.record('configuration',first).selections[0].calculated_quantity,'6.000');
  const old=basis(), master=h.before.roles.component[0];
  master.revision=String(BigInt(master.revision)+1n);
  const stale=await authorize(request('configuration.freeze',first,{},old));
  assert.equal(stale.plan.code,'machine-configuration-stale-rules');
  await apply(request('configuration.freeze',first));
  const original=structuredClone(h.record('configuration',first));
  await apply(request('configuration.submit',next,{machine_count:'4',tax_mode:'included',tax_rate:'0.000'}));
  await apply(request('configuration.check',next));
  assert.equal(h.record('configuration',next).selections[0].calculated_quantity,'8.000');
  assert.deepEqual(h.record('configuration',first),original);
});

test('incompatible selections are recorded as issues and cannot freeze',async()=>{
  const {h,request,authorize,apply}=fixture();
  const selections=[components[1],components[2]].map((component_key,index)=>({line_key:'L'+(index+1),component_key,selection_kind:'standard'}));
  await apply(request('configuration.submit',review,{selections,tax_mode:'included'}));
  const outcome=await apply(request('configuration.check',review));
  assert.equal(outcome.identity.semantic.authority.ownership.outcome,'checked_fail');
  assert.deepEqual(h.record('configuration',review).selections.filter(row=>row.row_kind==='issue').map(row=>row.error_code).sort(),
    ['incompatible_model','prohibited_combination','tax_rate_missing']);
  assert.equal((await authorize(request('configuration.freeze',review))).plan.code,'configuration-not-passed');
});
