import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as domain from '../tools/source-business/domains/contract-installment-billing.mjs';
import { fakeKintone } from './fixtures/source-business-runtime-fake.mjs';
import { digest } from '../tools/source-business/pure.mjs';
import { guardRecord } from '../tools/source-business/transaction.mjs';
import { auditApp } from '../tools/source-business/model.mjs';
import { encodeRecord } from '../tools/source-business/native.mjs';
import { createInstallmentBillingEntryRunner } from '../tools/installment-billing-entry/runtime.mjs';
import { configuration, contracts, pilotPolicy, plans, resultFields, target } from '../tools/installment-billing-entry/configuration.mjs';

const [parent]=Object.keys(contracts),[first,next,blocked,awaiting]=Object.keys(plans);
const date = '2026-11-19';
const fields = entries => Object.fromEntries(Object.entries(entries).map(([code, value]) => [code, { value }]));
function fixture(t) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(),'installment-billing-native-')));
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
  apps.set('109',{fields:Object.values(configuration.properties)});
  const server=fakeKintone(clock,{apps,origin:target.origin,listRequestedUsers:true});
  const seed=domain.prepare({
    contracts:Object.entries(contracts).map(([record_key,case_key])=>({
      record_key,case_key,contract_title:'合成合同',case_confirmation:record_key===parent?'confirmed':'unconfirmed',
      confirmation_evidence:'development-fixture: internal sample',currency:'CNY',contract_amount:'100.00',
    })),
    plans:Object.entries(plans).map(([record_key,plan])=>({
      record_key,contract_key:plan.contract,version_number:plan.number,...(plan.previous?{previous_plan_key:plan.previous}:{}),
      service_kind:'recurring',start_date:record_key===next?'2026-01-15':'2026-01-01',end_date:'2026-12-31',
      period_months:'12',installment_count:'3',same_month:'yes',currency:'CNY',
      sales_gross:'100.00',sales_net:'90.00',cost_gross:'62.00',cost_net:'58.00',
    })),
  });
  for(const {record,role} of seed)server.seed(target.apps.find(({id})=>id===role).app_id,
    encodeRecord(domain.definition.apps.find(({id})=>id===role),record));
  server.seed('94',encodeRecord(auditApp(),guardRecord(target,{guard:null})));
  const runner=createInstallmentBillingEntryRunner({
    stateRoot:join(workspace,'state'),now:clock.now,clock,fetch:server.fetch,implementationDigest:()=> '9'.repeat(64),
    loadBinding:async()=>({workspace,scope:target,domain,model:domain.definition,
      sourcePaths:{blueprint:files.blueprint,configuration_run:files.configuration_run},
      sourceHashes:{[files.blueprint]:hashes[files.blueprint],[files.configuration_run]:hashes[files.configuration_run]},
      authentication:{username:pilotPolicy.executor_code,password:'mock'}}),
    loadEntryBinding:async()=>({binding:{inbox_app_id:'109',creator_field:'Created_by'},policy:pilotPolicy,
      sourcePaths:{entry_binding:files.entry_binding},sourceHashes:{[files.entry_binding]:hashes[files.entry_binding]}}),
    verifyEntryBinding:async()=>({fingerprint:'f'.repeat(64)}),
  });
  const executionTarget={workspace,environmentId:target.environment_id,expectedOrigin:target.origin};
  const get=key=>server.record(key,'92'), contract=(key=parent)=>server.record(key,'91');
  const requests=()=>server.records('93').sort((a,b)=>Number(a.installment_number.value)-Number(b.installment_number.value));
  function submit(action,key,record,values={},actor){
    const row=get(key),c=contract(row.contract_key.value),previous=row.previous_plan_key.value&&get(row.previous_plan_key.value);
    const registering=action==='billing.register';
    return server.seed('109',fields({
      action,contract_id:c.$id.value,contract_revision:c.$revision.value,plan_id:row.$id.value,plan_revision:row.$revision.value,
      previous_revision:action==='billing.generate'&&previous?previous.$revision.value:'',
      registration_id:record?.$id.value||'',registration_revision:record?.$revision.value||'',
      business_date:date,registered_date:registering?date:'',registration_reference:registering?'SYN-INTERNAL-'+record.installment_number.value:'',
      ...values,...Object.fromEntries(resultFields.map(field=>[field,''])),
    }),actor??(registering?pilotPolicy.registrar_code:pilotPolicy.planner_code));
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
  return {server,get,contract,requests,submit,preview,execute,prepare,apply,
    reconcile:planned=>runner.reconcile(executionTarget,planned.run,join(output,'reconcile'))};
}

test('replacement preserves the old schedule and internal registration cumulatively preserves exact cents',async t=>{
  const f=fixture(t);
  const refused=await f.prepare(f.submit('billing.generate',awaiting),'unconfirmed');
  assert.equal(refused.refusal,'billing-case-unconfirmed');
  assert.equal((await f.execute(refused)).kind,'business-refusal-verified');
  await f.apply(f.submit('billing.generate',first),'generate-1');
  assert.deepEqual(f.get(first).installments.value.map(item=>item.value.scheduled_date.value),['2026-01-01','2026-05-01','2026-09-01']);
  const history=f.get(first).installments;
  await f.apply(f.submit('billing.generate',next),'generate-2');
  assert.equal(f.get(first).state.value,'superseded');
  assert.deepEqual(f.get(first).installments,history);
  assert.deepEqual(f.get(next).installments.value.map(item=>item.value.scheduled_date.value),['2026-02-01','2026-06-01','2026-10-01']);
  const old=await f.prepare(f.submit('billing.request',first),'old-request');
  assert.equal(old.refusal,'billing-plan-not-current');
  assert.equal((await f.execute(old)).kind,'business-refusal-verified');
  const request=await f.apply(f.submit('billing.request',next),'request');
  assert.deepEqual(f.requests().map(row=>row.sales_gross.value),['33.33','33.33','33.34']);
  const afterRequest=await f.prepare(f.submit('billing.generate',blocked),'blocked-replacement');
  assert.equal(afterRequest.refusal,'billing-requests-block-version');
  assert.equal((await f.execute(afterRequest)).kind,'business-refusal-verified');

  for(const [index,total] of ['33.33','66.66','100.00'].entries()){
    await f.apply(f.submit('billing.register',next,f.requests()[index]),'register-'+index);
    assert.equal(f.contract().registered_amount.value,total);
  }
  assert.equal(f.contract().billing_state.value,'complete');
  const duplicate=await f.prepare(f.submit('billing.register',next,f.requests()[0]),'already-registered');
  assert.equal(duplicate.refusal,'billing-request-not-pending');
  assert.equal((await f.execute(duplicate)).kind,'business-refusal-verified');
  assert.equal((await f.execute(request)).currentStateStatus,'changed');
  assert.equal(f.contract().registered_amount.value,'100.00');
});

test('registration binds the exact contract, plan and installment, even when a response is lost',async t=>{
  const f=fixture(t);
  await f.apply(f.submit('billing.generate',first),'generate');
  await f.apply(f.submit('billing.request',first),'request');
  const [one,two]=f.requests();
  const wrong=await f.preview(f.submit('billing.register',first,one,{},pilotPolicy.planner_code),'wrong-role');
  assert.equal(wrong.reason,'installment-billing-requester-role');
  const differentPlan=await f.preview(f.submit('billing.register',next,one),'different-plan');
  assert.equal(differentPlan.reason,'installment-billing-request-association');
  const stale=f.submit('billing.register',first,two);
  const firstRegistration=await f.prepare(f.submit('billing.register',first,one),'first-registration');
  f.server.fault='postcommit-loss';
  assert.equal((await f.execute(firstRegistration)).kind,'outcome-unknown');
  assert.equal((await f.reconcile(firstRegistration)).kind,'reconciled-committed');
  assert.equal(f.server.bulkCount,3);
  const blocked=await f.prepare(stale,'stale-cumulative');
  assert.equal(blocked.refusal,'installment-billing-stale-target');
  assert.equal((await f.execute(blocked)).kind,'business-refusal-verified');
  assert.equal(f.contract().registered_amount.value,'33.33');
});
