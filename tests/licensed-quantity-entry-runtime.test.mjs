import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as domain from '../tools/source-business/domains/licensed-quantity-decision.mjs';
import { fakeKintone } from './fixtures/source-business-runtime-fake.mjs';
import { digest } from '../tools/source-business/pure.mjs';
import { guardRecord } from '../tools/source-business/transaction.mjs';
import { auditApp } from '../tools/source-business/model.mjs';
import { encodeRecord } from '../tools/source-business/native.mjs';
import { createLicensedQuantityEntryRunner } from '../tools/licensed-quantity-entry/runtime.mjs';
import { candidates, configuration, pilotPolicy, products, project, quantities, resultFields, target } from '../tools/licensed-quantity-entry/configuration.mjs';

const [first,next]=Object.keys(candidates);
const date = '2026-11-19';
const fields = entries => Object.fromEntries(Object.entries(entries).map(([code, value]) => [code, { value }]));
function fixture(t) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(),'licensed-quantity-native-')));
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
  apps.set('110',{fields:Object.values(configuration.properties)});
  const server=fakeKintone(clock,{apps,origin:target.origin,listRequestedUsers:true});
  const seed=domain.prepare({
    projects:[{record_key:project,project_name:'合成授权项目'}],
    products:products.map(item=>({project_key:project,jan:item.jan,product_name:'合成商品'})),decisions:[],
  });
  for(const {record,role} of seed)server.seed(target.apps.find(({id})=>id===role).app_id,
    encodeRecord(domain.definition.apps.find(({id})=>id===role),record));
  server.seed('98',encodeRecord(auditApp(),guardRecord(target,{guard:null})));
  const runner=createLicensedQuantityEntryRunner({
    stateRoot:join(workspace,'state'),now:clock.now,clock,fetch:server.fetch,implementationDigest:()=> '9'.repeat(64),
    loadBinding:async()=>({workspace,scope:target,domain,model:domain.definition,
      sourcePaths:{blueprint:files.blueprint,configuration_run:files.configuration_run},
      sourceHashes:{[files.blueprint]:hashes[files.blueprint],[files.configuration_run]:hashes[files.configuration_run]},
      authentication:{username:pilotPolicy.executor_code,password:'mock'}}),
    loadEntryBinding:async()=>({binding:{inbox_app_id:'110',creator_field:'Created_by'},policy:pilotPolicy,
      sourcePaths:{entry_binding:files.entry_binding},sourceHashes:{[files.entry_binding]:hashes[files.entry_binding]}}),
    verifyEntryBinding:async()=>({fingerprint:'f'.repeat(64)}),
  });
  const executionTarget={workspace,environmentId:target.environment_id,expectedOrigin:target.origin};
  const get=key=>server.record(key,'97'), current=(index=0)=>server.record(products[index].product_key,'96');
  const operandBasis=()=>JSON.stringify([server.record(project,'95'),...products.map((_,index)=>current(index))]
    .map(row=>[row.$id.value,row.$revision.value]));
  function submit(action,key,values={},actor){
    const row=get(key),previous=candidates[key].previous?get(candidates[key].previous):undefined;
    const planning=action==='quantity.submit';
    const quantitiesFor=values.amounts??[['100','30','0','10'],['60','0','5','0']];
    const payload={
      action,decision_key:key,decision_id:planning?'':row.$id.value,decision_revision:planning?'':row.$revision.value,
      previous_revision:previous?.$revision.value||'',business_date:date,operands_basis:operandBasis(),
      draft_json:planning?JSON.stringify(quantitiesFor.map(row=>Object.fromEntries(quantities.map((code,index)=>[code,row[index]])))):'',
      ...values.fields,...Object.fromEntries(resultFields.map(field=>[field,''])),
    };
    return server.seed('110',fields(payload),actor??(planning?pilotPolicy.planner_code:pilotPolicy.reviewer_code));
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
  return {server,get,current,operandBasis,submit,preview,execute,prepare,apply,
    reconcile:planned=>runner.reconcile(executionTarget,planned.run,join(output,'reconcile'))};
}

test('planner and reviewer replace absolute quantities, preserve zero and retain historical quantities',async t=>{
  const f=fixture(t);
  await f.apply(f.submit('quantity.submit',first),'draft-1');
  assert.equal(f.get(first).state.value,'draft');
  assert.equal(f.current().quantity_state.value,'undecided');
  const saved=f.get(first).items;
  const wrong=await f.preview(f.submit('quantity.confirm',first,{},pilotPolicy.planner_code),'wrong-role');
  assert.equal(wrong.reason,'licensed-quantity-requester-role');
  const confirmation=await f.apply(f.submit('quantity.confirm',first),'confirm-1');
  assert.equal(f.current().manufacturing_quantity.value,'100');
  assert.equal(f.current().label_cn.value,'0');
  const stale=JSON.parse(f.operandBasis());
  stale[1][1]='1';
  const staleDraft=await f.prepare(f.submit('quantity.submit',next,{fields:{operands_basis:JSON.stringify(stale)}}),'stale-draft');
  assert.equal(staleDraft.refusal,'licensed-quantity-stale-operands');
  assert.equal((await f.execute(staleDraft)).kind,'business-refusal-verified');
  await f.apply(f.submit('quantity.submit',next,{amounts:[['120','0','31','10'],['60','12','0','22']]}),'draft-2');
  assert.equal(f.current().manufacturing_quantity.value,'100');
  const replacement=await f.prepare(f.submit('quantity.supersede',next),'replace-2');
  f.server.fault='postcommit-loss';
  assert.equal((await f.execute(replacement)).kind,'outcome-unknown');
  assert.equal((await f.reconcile(replacement)).kind,'reconciled-committed');
  assert.equal(f.current().manufacturing_quantity.value,'120');
  assert.deepEqual(['label_jp','label_cn','label_kr'].map(key=>f.current()[key].value),['0','31','10']);
  assert.equal(f.get(first).state.value,'superseded');
  assert.deepEqual(f.get(first).items,saved);
  assert.equal((await f.execute(confirmation)).currentStateStatus,'changed');
  assert.equal(f.current().manufacturing_quantity.value,'120');
  assert.equal(f.server.bulkCount,5);
});

test('malformed quantities and duplicate drafts leave the business records unchanged',async t=>{
  const f=fixture(t);
  const invalid=await f.preview(f.submit('quantity.submit',first,{amounts:[['0','1','2','3'],['60','0','5','0']]}),'zero-manufacturing');
  assert.equal(invalid.reason,'licensed-quantity-draft-values');
  await f.apply(f.submit('quantity.submit',first),'draft');
  const duplicate=await f.prepare(f.submit('quantity.submit',first),'duplicate');
  assert.equal(duplicate.refusal,'licensed-quantity-duplicate-draft');
  assert.equal((await f.execute(duplicate)).kind,'business-refusal-verified');
  assert.equal(f.current().quantity_state.value,'undecided');
});
