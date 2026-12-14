import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as domain from '../tools/source-business/domains/serialized-demo-loan.mjs';
import { fakeKintone } from './fixtures/source-business-runtime-fake.mjs';
import { digest } from '../tools/source-business/pure.mjs';
import { guardRecord } from '../tools/source-business/transaction.mjs';
import { auditApp } from '../tools/source-business/model.mjs';
import { encodeRecord } from '../tools/source-business/native.mjs';
import { createDemoLoanEntryRunner } from '../tools/demo-loan-entry/runtime.mjs';
import { configuration, equipment, loans, pilotPolicy, resultFields, target } from '../tools/demo-loan-entry/configuration.mjs';

const [a,b] = Object.keys(equipment), [first,pair,second,next] = Object.keys(loans);
const date = '2026-11-19';
const fields = entries => Object.fromEntries(Object.entries(entries).map(([code, value]) => [code, { value }]));
function fixture(t) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(),'demo-loan-native-')));
  t.after(() => rmSync(workspace,{recursive:true,force:true}));
  const output = join(workspace,'outputs','kintone-env-steward');
  mkdirSync(output,{recursive:true});
  const files = Object.fromEntries(['blueprint','configuration_run','entry_binding'].map(name=>[name,join(output,name+'.json')]));
  for(const path of Object.values(files))writeFileSync(path,'{}');
  const hashes = Object.fromEntries(Object.values(files).map(path=>[path,digest(Buffer.from('{}'))]));
  let epoch = Date.parse(date+'T03:00:00Z');
  const clock={now:()=>epoch,sleep:async ms=>{epoch+=ms;}};
  const apps = new Map([['80',domain.definition.apps[0]],['81',domain.definition.apps[1]],['82',auditApp()],
    ['106',{fields:Object.values(configuration.properties)}]]);
  const server=fakeKintone(clock,{apps,origin:target.origin,listRequestedUsers:true});
  const plan=domain.prepare({
    equipment:Object.entries(equipment).map(([record_key,serial_number])=>({record_key,serial_number,model_name:'合成样机',home_location:'试验仓'})),
    loans:Object.entries(loans).map(([record_key,serials])=>({
      record_key,borrower_label:'合成借用人',purpose:'合成借用',lending_type:record_key===second?'deployment':'external',issue_location:'出库台',
      items:serials.map((serial_number,index)=>({serial_number,line_key:'L'+(index+1)})),
    })),
  });
  for (const {role,record} of plan) {
    const app=role==='equipment'?'80':'81';
    server.seed(app,encodeRecord(apps.get(app),record));
  }
  server.seed('82',encodeRecord(auditApp(),guardRecord(target,{guard:null})));
  const runner=createDemoLoanEntryRunner({
    stateRoot:join(workspace,'state'),now:clock.now,clock,fetch:server.fetch,implementationDigest:()=> '9'.repeat(64),
    loadBinding:async()=>({workspace,scope:target,domain,model:domain.definition,
      sourcePaths:{blueprint:files.blueprint,configuration_run:files.configuration_run},
      sourceHashes:{[files.blueprint]:hashes[files.blueprint],[files.configuration_run]:hashes[files.configuration_run]},
      authentication:{username:pilotPolicy.executor_code,password:'mock'}}),
    loadEntryBinding:async()=>({binding:{inbox_app_id:'106',creator_field:'Created_by'},policy:pilotPolicy,
      sourcePaths:{entry_binding:files.entry_binding},sourceHashes:{[files.entry_binding]:hashes[files.entry_binding]}}),
    verifyEntryBinding:async()=>({fingerprint:'f'.repeat(64)}),
  });
  const executionTarget={workspace,environmentId:target.environment_id,expectedOrigin:target.origin};
  const device=key=>server.record(key,'80'), loan=key=>server.record(key,'81');
  function submit(key,action,values={},actor) {
    const row=loan(key);
    const basis=[...loans[key]].sort().map(serial=>{
      const item=server.records('80').find(asset=>asset.serial_number.value===serial);
      return [item.$id.value,item.$revision.value];
    });
    return server.seed('106',fields({
      action,loan_id:row.$id.value,loan_revision:row.$revision.value,effective_date:date,equipment_basis:JSON.stringify(basis),
      ...values,...Object.fromEntries(resultFields.map(field=>[field,''])),
    }),actor??(action==='loan.issue'?pilotPolicy.issuing_code:pilotPolicy.returning_code));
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
  return {server,device,loan,submit,preview,execute,prepare,apply,
    reconcile:planned=>runner.reconcile(executionTarget,planned.run,join(output,'reconcile'))};
}

test('the old return never releases a new loan, and a blocked pair leaves its second device available',async t=>{
  const f=fixture(t);
  const prePair=f.submit(pair,'loan.issue');
  await f.apply(f.submit(first,'loan.issue'),'first');
  assert.equal(f.device(a).available_quantity.value,'0');
  assert.equal(f.device(a).active_loan_key.value,first);
  const staleIssue=await f.prepare(prePair,'pre-pair');
  assert.equal(staleIssue.refusal,'demo-loan-stale-target',JSON.stringify(staleIssue));
  assert.equal(staleIssue.requests,1);
  await f.execute(staleIssue);
  const busy=await f.prepare(f.submit(pair,'loan.issue'),'busy-pair');
  assert.equal(busy.refusal,'equipment-unavailable');
  assert.equal((await f.execute(busy)).kind,'business-refusal-verified');
  assert.equal(f.device(b).available_quantity.value,'1');

  const staleReturn=f.submit(first,'loan.return');
  const returned=await f.apply(f.submit(first,'loan.return'),'return');
  assert.equal(f.device(a).available_quantity.value,'1');
  assert.equal(f.loan(first).items.value[0].value.equipment_key.value,a);
  await f.apply(f.submit(next,'loan.issue'),'next');
  const now=f.device(a);
  const old=await f.prepare(staleReturn,'old-return');
  assert.equal(old.refusal,'demo-loan-stale-target');
  assert.equal((await f.execute(old)).kind,'business-refusal-verified');
  assert.equal((await f.execute(returned)).currentStateStatus,'changed');
  assert.deepEqual(f.device(a),now);
  assert.equal(now.active_loan_key.value,next);
});

test('deployment and paired lending keep exact equipment identities, including after a lost response',async t=>{
  const f=fixture(t);
  const denied=await f.preview(f.submit(second,'loan.issue',{},pilotPolicy.returning_code),'wrong-role');
  assert.equal(denied.reason,'demo-loan-requester-role',JSON.stringify(denied));
  const forged=await f.preview(f.submit(pair,'loan.issue',{equipment_basis:JSON.stringify([['20','1'],['21','1']])}),'wrong-devices');
  assert.equal(forged.reason,'demo-loan-equipment-basis',JSON.stringify(forged));
  assert.equal(f.server.bulkCount,0);
  await f.apply(f.submit(second,'loan.issue'),'deploy');
  assert.equal(f.device(b).state.value,'deployed');
  await f.apply(f.submit(second,'loan.return'),'deploy-return');
  const issue=await f.prepare(f.submit(pair,'loan.issue'),'pair');
  f.server.fault='postcommit-loss';
  assert.equal((await f.execute(issue)).kind,'outcome-unknown');
  assert.equal((await f.reconcile(issue)).kind,'reconciled-committed');
  assert.equal(f.server.bulkCount,3);
  assert.equal(f.device(a).active_loan_key.value,pair);
  assert.equal(f.device(b).active_loan_key.value,pair);
  const predate=await f.prepare(f.submit(pair,'loan.return',{effective_date:'2026-11-18'}),'predate');
  assert.equal(predate.refusal,'loan-date-order');
  assert.equal((await f.execute(predate)).kind,'business-refusal-verified');
  await f.apply(f.submit(pair,'loan.return'),'pair-return');
  assert.equal(f.device(a).state.value,'available');
  assert.equal(f.device(b).state.value,'available');
});
