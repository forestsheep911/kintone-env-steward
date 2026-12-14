import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as domain from '../tools/source-business/domains/machine-component-configuration.mjs';
import { fakeKintone } from './fixtures/source-business-runtime-fake.mjs';
import { digest } from '../tools/source-business/pure.mjs';
import { guardRecord } from '../tools/source-business/transaction.mjs';
import { auditApp } from '../tools/source-business/model.mjs';
import { encodeRecord } from '../tools/source-business/native.mjs';
import { createMachineConfigurationEntryRunner } from '../tools/machine-configuration-entry/runtime.mjs';
import { candidates, components, configuration, models, pilotPolicy, resultFields, ruleset, target } from '../tools/machine-configuration-entry/configuration.mjs';

const [first,next,review,corrected]=Object.keys(candidates);
const defaultDraft={model_key:models[0],machine_count:'3',tax_mode:'excluded',tax_rate:'',
  selections:[{line_key:'L1',component_key:components[0],selection_kind:'standard'}]};
const date = '2026-11-19';
const fields = entries => Object.fromEntries(Object.entries(entries).map(([code, value]) => [code, { value }]));
function fixture(t) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(),'machine-configuration-native-')));
  t.after(() => rmSync(workspace,{recursive:true,force:true}));
  const output = join(workspace,'outputs','kintone-env-steward');
  mkdirSync(output,{recursive:true});
  const files = Object.fromEntries(['blueprint','configuration_run','entry_binding'].map(name=>[name,join(output,name+'.json')]));
  for(const path of Object.values(files))writeFileSync(path,'{}');
  const hashes = Object.fromEntries(Object.values(files).map(path=>[path,digest(Buffer.from('{}'))]));
  let epoch = Date.parse(date+'T03:00:00Z');
  const clock={now:()=>epoch,sleep:async ms=>{epoch+=ms;}};
  const apps=new Map(target.apps.map(({id,app_id})=>[app_id,
    id==='operation_audit'?auditApp():domain.definition.apps.find(app=>app.id===id)]));
  apps.set('108',{fields:Object.values(configuration.properties)});
  const server=fakeKintone(clock,{apps,origin:target.origin,listRequestedUsers:true});
  const plan=domain.prepare({
    models:models.map((record_key,index)=>({record_key,model_name:'合成机型 '+index,ruleset_key:ruleset,active:'yes'})),
    components:components.map((record_key,index)=>({record_key,component_name:'合成组件 '+index,ruleset_key:ruleset,
      minimum_quantity:'2.000',active:'yes',allowed_models:index===1?[]:[{line_key:'A',model_key:models[index===0?0:1]}]})),
    prohibitions:[{ruleset_key:ruleset,source_component_key:components[1],prohibited_component_key:components[2],reason:'禁配测试'}],
    configurations:[],
  });
  for(const {record,role} of plan) {
    const app=target.apps.find(({id})=>id===role).app_id;
    server.seed(app,encodeRecord(apps.get(app),record));
  }
  server.seed('90',encodeRecord(auditApp(),guardRecord(target,{guard:null})));
  const runner=createMachineConfigurationEntryRunner({
    stateRoot:join(workspace,'state'),now:clock.now,clock,fetch:server.fetch,implementationDigest:()=> '9'.repeat(64),
    loadBinding:async()=>({workspace,scope:target,domain,model:domain.definition,
      sourcePaths:{blueprint:files.blueprint,configuration_run:files.configuration_run},
      sourceHashes:{[files.blueprint]:hashes[files.blueprint],[files.configuration_run]:hashes[files.configuration_run]},
      authentication:{username:pilotPolicy.executor_code,password:'mock'}}),
    loadEntryBinding:async()=>({binding:{inbox_app_id:'108',creator_field:'Created_by'},policy:pilotPolicy,
      sourcePaths:{entry_binding:files.entry_binding},sourceHashes:{[files.entry_binding]:hashes[files.entry_binding]}}),
    verifyEntryBinding:async()=>({fingerprint:'f'.repeat(64)}),
  });
  const executionTarget={workspace,environmentId:target.environment_id,expectedOrigin:target.origin};
  const get=key=>server.record(key,'89');
  const rulesBasis=()=>JSON.stringify(Object.fromEntries(target.apps.slice(0,3).map(({id,app_id})=>[id,
    server.records(app_id).sort((a,b)=>a.record_key.value.localeCompare(b.record_key.value,'en')).map(row=>[row.$id.value,row.$revision.value]),
  ])));
  function submit(action,key,options={},actor) {
    const row=action==='configuration.submit'?null:get(key);
    return server.seed('108',fields({
      action,configuration_key:key,configuration_id:row?.$id.value||'',configuration_revision:row?.$revision.value||'',
      business_date:date,rules_basis:options.rulesBasis??rulesBasis(),draft_json:action==='configuration.submit'?
        JSON.stringify({...defaultDraft,...options.draft}):'',
      ...Object.fromEntries(resultFields.map(field=>[field,''])),
    }),actor??(action==='configuration.freeze'?pilotPolicy.reviewer_code:pilotPolicy.designer_code));
  }
  const preview=(id,label)=>runner.preview(executionTarget,{...files,commandRecordId:id},join(output,label));
  const execute=planned=>runner.execute(executionTarget,planned.run,planned.previewSha256);
  const prepare=async(id,label)=>{
    const result=await preview(id,label);
    assert.equal(result.kind,'previewed',JSON.stringify(result));
    return result;
  };
  const apply=async(id,label)=>{
    const evidence=await prepare(id,label);
    const result=await execute(evidence);
    assert.equal(result.kind,'business-action-verified',JSON.stringify(result));
    return evidence;
  };
  return {server,get,rulesBasis,submit,preview,execute,prepare,apply,
    reconcile:planned=>runner.reconcile(executionTarget,planned.run,join(output,'reconcile'))};
}

test('native drafts, checks, rejections, corrections and freezes preserve every prior version',async t=>{
  const f=fixture(t);
  await f.apply(f.submit('configuration.submit',first),'submit-1');
  assert.equal(f.get(first).state.value,'draft');
  const baseRow=f.get(first).selections.value[0].id;
  await f.apply(f.submit('configuration.check',first),'check-1');
  assert.equal(f.get(first).selections.value[0].id,baseRow);
  assert.equal(f.get(first).selections.value[0].value.calculated_quantity.value,'6.000');
  await f.apply(f.submit('configuration.freeze',first),'freeze-1');
  const frozen=f.get(first);
  await f.apply(f.submit('configuration.submit',next,{draft:{machine_count:'4',tax_mode:'included',tax_rate:'0.000'}}),'submit-2');
  await f.apply(f.submit('configuration.check',next),'check-2');
  await f.apply(f.submit('configuration.freeze',next),'freeze-2');
  assert.equal(f.get(next).selections.value[0].value.calculated_quantity.value,'8.000');
  assert.deepEqual(f.get(first),frozen);
  const selections=[components[1],components[2]].map((component_key,index)=>({line_key:'L'+(index+2),component_key,selection_kind:'standard'}));
  await f.apply(f.submit('configuration.submit',review,{draft:{selections,tax_mode:'included'}}),'submit-review');
  const checkId=f.submit('configuration.check',review);
  const attempt=await f.apply(checkId,'check-review');
  const blocked=f.get(review);
  assert.equal(f.server.records('108').find(row=>row.$id.value===checkId).result_status.value,'检查发现问题');
  assert.deepEqual(blocked.selections.value.filter(row=>row.value.row_kind.value==='issue').map(row=>row.value.error_code.value).sort(),
    ['incompatible_model','prohibited_combination','tax_rate_missing']);
  const rejected=await f.prepare(f.submit('configuration.freeze',review),'refuse-review-freeze');
  assert.equal(rejected.refusal,'configuration-not-passed');
  assert.equal((await f.execute(rejected)).kind,'business-refusal-verified');
  await f.apply(f.submit('configuration.submit',corrected,{draft:{tax_mode:'included',tax_rate:'0.000'}}),'submit-correction');
  await f.apply(f.submit('configuration.check',corrected),'check-correction');
  await f.apply(f.submit('configuration.freeze',corrected),'freeze-correction');
  assert.deepEqual(f.get(review),blocked);
  assert.equal((await f.execute(attempt)).currentStateStatus,'changed');
});

test('master drift and lost submission responses are resolved without repeating the original write',async t=>{
  const f=fixture(t);
  const bad=await f.preview(f.submit('configuration.submit',first,{},pilotPolicy.reviewer_code),'wrong-role');
  assert.equal(bad.reason,'machine-configuration-requester-role');
  const submission=await f.prepare(f.submit('configuration.submit',first),'submit');
  f.server.fault='postcommit-loss';
  assert.equal((await f.execute(submission)).kind,'outcome-unknown');
  assert.equal((await f.reconcile(submission)).kind,'reconciled-committed');
  assert.equal(f.server.bulkCount,1);
  await f.apply(f.submit('configuration.check',first),'check-old');
  const oldRules=f.rulesBasis();
  f.server.mutate(components[0],row=>{
    row.minimum_quantity.value='3.000';
    row.$revision.value=String(BigInt(row.$revision.value)+1n);
  },'87');
  const old=await f.prepare(f.submit('configuration.freeze',first,{rulesBasis:oldRules}),'old-rule-version');
  assert.equal(old.refusal,'machine-configuration-stale-rules');
  assert.equal((await f.execute(old)).kind,'business-refusal-verified');
  const reread=await f.prepare(f.submit('configuration.freeze',first),'need-recheck');
  assert.equal(reread.refusal,'stale-check-digest');
  assert.equal((await f.execute(reread)).kind,'business-refusal-verified');
  await f.apply(f.submit('configuration.check',first),'check-new');
  assert.equal(f.get(first).selections.value[0].value.calculated_quantity.value,'9.000');
  await f.apply(f.submit('configuration.freeze',first),'freeze');
});
