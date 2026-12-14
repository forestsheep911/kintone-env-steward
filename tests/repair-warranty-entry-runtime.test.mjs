import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as domain from '../tools/source-business/domains/repair-warranty-parts.mjs';
import { fakeKintone } from './fixtures/source-business-runtime-fake.mjs';
import { digest } from '../tools/source-business/pure.mjs';
import { guardRecord } from '../tools/source-business/transaction.mjs';
import { auditApp } from '../tools/source-business/model.mjs';
import { encodeRecord } from '../tools/source-business/native.mjs';
import { createRepairWarrantyEntryRunner } from '../tools/repair-warranty-entry/runtime.mjs';
import { caseKeys, configuration, pilotPolicy, resultFields, rounds, target } from '../tools/repair-warranty-entry/configuration.mjs';

const [end,late]=caseKeys, [r1,r2]=Object.keys(rounds);
const demand=[{line_key:'L1',part_code:'PART-A',part_model:'A10',part_name:'合成配件 A',quantity:'1.250'}];
const prepared=quantity=>JSON.stringify([{line_key:'L1',part_code:'PART-A',quantity}]);
const date = '2026-11-19';
const fields = entries => Object.fromEntries(Object.entries(entries).map(([code, value]) => [code, { value }]));
function fixture(t) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(),'repair-warranty-native-')));
  t.after(() => rmSync(workspace,{recursive:true,force:true}));
  const output = join(workspace,'outputs','kintone-env-steward');
  mkdirSync(output,{recursive:true});
  const files = Object.fromEntries(['blueprint','configuration_run','entry_binding'].map(name=>[name,join(output,name+'.json')]));
  for(const path of Object.values(files))writeFileSync(path,'{}');
  const hashes = Object.fromEntries(Object.values(files).map(path=>[path,digest(Buffer.from('{}'))]));
  let epoch = Date.parse(date+'T03:00:00Z');
  const clock={now:()=>epoch,sleep:async ms=>{epoch+=ms;}};
  const apps = new Map([['83',domain.definition.apps[0]],['84',domain.definition.apps[1]],['85',auditApp()],
    ['107',{fields:Object.values(configuration.properties)}]]);
  const server=fakeKintone(clock,{apps,origin:target.origin,listRequestedUsers:true});
  const plan=domain.prepare({
    cases:caseKeys.map((record_key,index)=>({record_key,product_name:'合成维修设备',serial_number:'SYN-REPAIR-'+index,
      purchase_date:'2024-02-29',warranty_years:1,accepted_date:index?'2025-03-01':'2025-02-28'})),
    rounds:[{case_key:end,round_number:1,demand_lines:demand},
      {case_key:end,round_number:2,demand_lines:[{...demand[0],quantity:'2.500'}]}],
  });
  for (const {role,record} of plan) {
    const app=role==='repair_case'?'83':'84';
    server.seed(app,encodeRecord(apps.get(app),record));
  }
  server.seed('85',encodeRecord(auditApp(),guardRecord(target,{guard:null})));
  const runner=createRepairWarrantyEntryRunner({
    stateRoot:join(workspace,'state'),now:clock.now,clock,fetch:server.fetch,implementationDigest:()=> '9'.repeat(64),
    loadBinding:async()=>({workspace,scope:target,domain,model:domain.definition,
      sourcePaths:{blueprint:files.blueprint,configuration_run:files.configuration_run},
      sourceHashes:{[files.blueprint]:hashes[files.blueprint],[files.configuration_run]:hashes[files.configuration_run]},
      authentication:{username:pilotPolicy.executor_code,password:'mock'}}),
    loadEntryBinding:async()=>({binding:{inbox_app_id:'107',creator_field:'Created_by'},policy:pilotPolicy,
      sourcePaths:{entry_binding:files.entry_binding},sourceHashes:{[files.entry_binding]:hashes[files.entry_binding]}}),
    verifyEntryBinding:async()=>({fingerprint:'f'.repeat(64)}),
  });
  const executionTarget={workspace,environmentId:target.environment_id,expectedOrigin:target.origin};
  const repair=key=>server.record(key,'83'), round=key=>server.record(key,'84');
  function submit(action,caseKey,roundKey,values={},actor) {
    const c=repair(caseKey), r=roundKey?round(roundKey):null;
    return server.seed('107',fields({
      action,repair_case_id:c.$id.value,repair_case_revision:c.$revision.value,round_id:r?.$id.value||'',
      round_revision:r?.$revision.value||'',business_date:date,checked_lines_json:'',
      ...values,...Object.fromEntries(resultFields.map(field=>[field,''])),
    }),actor??(action==='parts.prepare'?pilotPolicy.preparer_code:pilotPolicy.receiver_code));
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
  return {server,repair,round,submit,preview,execute,prepare,apply,
    reconcile:planned=>runner.reconcile(executionTarget,planned.run,join(output,'reconcile'))};
}

test('registration freezes the leap warranty boundary and separate round confirmations preserve source identity',async t=>{
  const f=fixture(t);
  const pending=f.submit('parts.prepare',end,r1);
  const prereg=await f.prepare(pending,'pre-registration');
  assert.equal(prereg.refusal,'case-not-registered');
  assert.equal((await f.execute(prereg)).kind,'business-refusal-verified');
  const registration=await f.apply(f.submit('repair.register',end),'register-end');
  await f.apply(f.submit('repair.register',late),'register-late');
  assert.equal(f.repair(end).warranty_end_date.value,'2025-02-28');
  assert.equal(f.repair(end).warranty_result.value,'in_warranty');
  assert.equal(f.repair(late).warranty_result.value,'out_of_warranty');
  const line=f.round(r1).part_lines.value[0];
  const preparedRequest=await f.apply(f.submit('parts.prepare',end,r1),'prepare-first');
  assert.equal(f.round(r1).part_lines.value[0].id,line.id);
  const wrong=await f.prepare(f.submit('parts.confirm',end,r1,{checked_lines_json:prepared('1.251')}),'wrong-actual');
  assert.equal(wrong.refusal,'prepared-snapshot-mismatch');
  assert.equal(wrong.requests,1);
  assert.equal((await f.execute(wrong)).kind,'business-refusal-verified');
  assert.equal(f.round(r1).state.value,'prepared');
  const old=f.submit('parts.confirm',end,r1,{checked_lines_json:prepared('1.250')});
  await f.apply(f.submit('parts.confirm',end,r1,{checked_lines_json:prepared('1.25')}),'confirm-first');
  const snapshot=f.round(r1);
  assert.equal(snapshot.state.value,'confirmed');
  assert.equal(snapshot.part_lines.value[0].id,line.id);
  await f.apply(f.submit('parts.prepare',end,r2),'prepare-second');
  await f.apply(f.submit('parts.confirm',end,r2,{checked_lines_json:prepared('2.5')}),'confirm-second');
  assert.equal(f.round(r2).state.value,'confirmed');
  assert.deepEqual(f.round(r1),snapshot);
  const stale=await f.prepare(old,'old-confirmation');
  assert.equal(stale.refusal,'repair-warranty-stale-target');
  assert.equal((await f.execute(stale)).kind,'business-refusal-verified');
  assert.equal((await f.execute(preparedRequest)).currentStateStatus,'changed');
  assert.equal((await f.execute(registration)).currentStateStatus,'changed');
  assert.deepEqual(f.round(r1),snapshot);
});

test('ordinary roles cannot substitute a different case or source row, and lost preparation is read back once',async t=>{
  const f=fixture(t);
  await f.apply(f.submit('repair.register',end),'register');
  const wrongRole=await f.preview(f.submit('parts.prepare',end,r1,{},pilotPolicy.receiver_code),'wrong-role');
  assert.equal(wrongRole.reason,'repair-warranty-requester-role',JSON.stringify(wrongRole));
  const wrongCase=await f.preview(f.submit('parts.prepare',late,r1),'wrong-case');
  assert.equal(wrongCase.reason,'repair-warranty-round-association');
  const prep=await f.prepare(f.submit('parts.prepare',end,r1),'prepare');
  f.server.fault='postcommit-loss';
  assert.equal((await f.execute(prep)).kind,'outcome-unknown');
  assert.equal((await f.reconcile(prep)).kind,'reconciled-committed');
  assert.equal(f.server.bulkCount,2);
  const badRow=await f.preview(f.submit('parts.confirm',end,r1,{checked_lines_json:prepared('1.25').replace('L1','L2')}),'bad-row');
  assert.equal(badRow.reason,'repair-warranty-checked-line-key',JSON.stringify(badRow));
  assert.equal(f.round(r1).state.value,'prepared');
});
