import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest } from '../tools/source-business/pure.mjs';
import { createRfqEntryDeployer } from '../tools/rfq-entry/deploy.mjs';
import { RFQ_ENTRY_CONFIGURATION, desiredPermissions, RESULT_FIELDS, checkConfiguration } from '../tools/rfq-entry/configuration.mjs';

const systemTypes = ['RECORD_NUMBER','CREATOR','CREATED_TIME','MODIFIER','UPDATED_TIME','STATUS','STATUS_ASSIGNEE','CATEGORY'];
function fixture(options = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rfq-entry-'))); mkdirSync(join(root,'outputs/kintone-env-steward'), {recursive:true});
  const now = Date.parse('2026-11-15T00:00:00Z');
  const scope = { origin:'https://ndxlpzp2vhiq.cybozu.com', environment_id:'dev', system_id:'nonstandard_rfq',space_id:'17',thread_id:'17',apps:[{id:'rfq',app_id:'61'},{id:'quote',app_id:'62'},{id:'audit',app_id:'63'}] };
  const loaded = { workspace:root,scope,model:{name:'非标品询价分派与报价反馈'},authentication:{username:'moreish337@tutamail.com',password:'test'},sourceHashes:{} };
  const capacity = {schema_version:'0.1',origin:scope.origin,captured_at:new Date(now).toISOString(),app_limit:1000,app_count:3,coverage:'complete-including-undeployed',source_url:`${scope.origin}/k/admin/app/index`,app_ids:['61','62','63']};
  const capacityPath=join(root,'capacity.json'); writeFileSync(capacityPath, JSON.stringify(capacity));
  const sys = Object.fromEntries(systemTypes.map((type, i) => [`sys${i}`,{type,code:`sys${i}`,label:`sys${i}`,...(['STATUS','CATEGORY'].includes(type)?{enabled:false}:{})}]));
  const initial = {fields:{properties:sys,revision:'1'},layout:{layout:[],revision:'1'}};
  const space = {id:'17',defaultThread:'17',name:loaded.model.name,isGuest:false,isPrivate:true,permissions:{createApp:'ADMIN'},attachedApps:['61','62','63','100'].map(appId=>({appId,threadId:'17'}))};
  const permissions = desiredPermissions('sys1');
  let revision=1, sent=[], bound=false, membershipReads=0;
  const client=async (endpoint,body)=>{
    if (endpoint.startsWith('entry') && !['entryCreate'].includes(endpoint)) assert.equal(bound,true);
    if (endpoint==='entryCreate') { sent.push(endpoint); if (options.failCreate) throw Object.assign(new Error('timeout'),{code:'timeout'}); if (options.malformedCreate) return {app:'100',revision:'bad'}; return {app:'100',revision:'1'}; }
    if (['entryAddFields','entrySetLayout','entryAppPermissions','entryRecordPermissions','entryFieldPermissions'].includes(endpoint)) {sent.push(endpoint); return {revision:String(++revision)};}
    if (endpoint==='entryDeploy') {sent.push(endpoint);return {};}
    if (endpoint==='entryPreviewFields') return initial.fields;
    if (endpoint==='entryPreviewLayout') return initial.layout;
    if (endpoint==='entryDeployStatus') return {apps:[{app:'100',status:'SUCCESS'}]};
    if (endpoint==='space') return space;
    if (endpoint==='users') return {users:[{code:'moreish337@tutamail.com',valid:true}]};
    if (endpoint==='spaceMembers') { membershipReads++; const codes=['moreish337@tutamail.com','steward_test_requester','steward_test_operator','steward_test_reviewer']; if (options.driftAfter && membershipReads > options.driftAfter) codes.push('intruder'); return {members:codes.map(code=>({entity:{type:'USER',code},isAdmin:code==='moreish337@tutamail.com'}))}; }
    if (endpoint==='metadata') return {appId:'100',name:RFQ_ENTRY_CONFIGURATION.name,spaceId:'17',threadId:'17'};
    if (endpoint==='fields') return {properties:{...sys,...structuredClone(RFQ_ENTRY_CONFIGURATION.properties)},revision:String(revision)};
    if (endpoint==='layout') return {layout:structuredClone(RFQ_ENTRY_CONFIGURATION.layout),revision:String(revision)};
    if (endpoint==='appPermissions') return {rights:permissions.app,revision:String(revision)};
    if (endpoint==='recordPermissions') return {rights:permissions.record,revision:String(revision)};
    if (endpoint==='fieldPermissions') return {rights:options.badAcl ? [] : permissions.field,revision:String(revision)};
    throw Error(endpoint);
  };
  client.bindEntryApp=(value)=>{assert.deepEqual(value,{app:'100',revision:'1'});bound=true;};
  const deployer=createRfqEntryDeployer({stateRoot:join(root,'state'),now:()=>now,loadBinding:async()=>loaded,verifyBinding:async()=>({observation:{space:{scope:'baseline'}}}),verifyBasePermissions:async()=>[{safe:true}],transport:()=>client});
  return {root,deployer,sources:{blueprint:'unused',configurationRun:'unused',capacityEvidence:capacityPath}, sent};
}

test('single inbox configuration makes ordinary results read-only and creator-scoped',()=>{
  const rights=desiredPermissions('creator');
  assert.deepEqual(rights.field.map(x=>x.code),RESULT_FIELDS);
  assert.ok(rights.field.every(x=>x.entities.find(e=>e.entity.code==='steward_test_requester').accessibility==='READ'));
  assert.ok(rights.record[0].entities.some(x=>x.entity.type==='FIELD_ENTITY' && x.entity.code==='creator' && x.viewable && !x.editable));
  assert.equal(rights.app.find(x=>x.entity.code==='steward_test_requester').recordImportable,false);
});
test('deployment binds returned ID before configuration and verifies all settings',async()=>{
  const f=fixture(), p=await f.deployer.preview({},f.sources,join(f.root,'outputs/kintone-env-steward/run'));
  assert.equal(p.kind,'previewed');
  const result=await f.deployer.execute({},f.sources,p.run,p.previewSha256);
  assert.equal(result.kind,'configuration-verified',JSON.stringify(result));
  assert.deepEqual(f.sent,['entryCreate','entryAddFields','entrySetLayout','entryAppPermissions','entryRecordPermissions','entryFieldPermissions','entryDeploy']);
  const lines=readFileSync(join(p.run,'journal.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(lines[2].result.app,'100'); assert.equal(lines[3].event,'initial-observed'); assert.equal(lines.at(-1).event,'configuration-verified');
  const repeat=await f.deployer.execute({},f.sources,p.run,p.previewSha256); assert.equal(repeat.kind,'stopped'); assert.equal(f.sent.filter(x=>x==='entryCreate').length,1);
});
test('unknown create stops permanently and never retries',async()=>{
  const f=fixture({failCreate:true}), p=await f.deployer.preview({},f.sources,join(f.root,'outputs/kintone-env-steward/run'));
  const result=await f.deployer.execute({},f.sources,p.run,p.previewSha256); assert.equal(result.kind,'stopped'); assert.equal(result.outcome_unknown,true);
  await f.deployer.execute({},f.sources,p.run,p.previewSha256); assert.deepEqual(f.sent,['entryCreate']);
});
test('ACL mismatch cannot produce verified evidence',async()=>{
  const f=fixture({badAcl:true}), p=await f.deployer.preview({},f.sources,join(f.root,'outputs/kintone-env-steward/run'));
  const result=await f.deployer.execute({},f.sources,p.run,p.previewSha256); assert.equal(result.kind,'stopped'); assert.equal(result.reason,'permission-field-mismatch');
});

test('membership drift between preview and execution refuses before creating an app',async()=>{
  const f=fixture({driftAfter:1}), p=await f.deployer.preview({},f.sources,join(f.root,'outputs/kintone-env-steward/run'));
  assert.equal(p.kind,'previewed'); const result=await f.deployer.execute({},f.sources,p.run,p.previewSha256);
  assert.equal(result.reason,'space-membership-drift'); assert.deepEqual(f.sent,[]);
});
test('capacity changed after preview refuses before creating an app',async()=>{
  const f=fixture(), p=await f.deployer.preview({},f.sources,join(f.root,'outputs/kintone-env-steward/run'));
  const capacity=JSON.parse(readFileSync(f.sources.capacityEvidence,'utf8')); capacity.app_limit=999; writeFileSync(f.sources.capacityEvidence,JSON.stringify(capacity));
  const result=await f.deployer.execute({},f.sources,p.run,p.previewSha256); assert.equal(result.reason,'preview-source-drift'); assert.deepEqual(f.sent,[]);
});

test('malformed create response is treated as unknown and not retried',async()=>{
  const f=fixture({malformedCreate:true}), p=await f.deployer.preview({},f.sources,join(f.root,'outputs/kintone-env-steward/run'));
  const result=await f.deployer.execute({},f.sources,p.run,p.previewSha256); assert.equal(result.reason,'invalid-create-result'); assert.equal(result.outcome_unknown,true);
  await f.deployer.execute({},f.sources,p.run,p.previewSha256); assert.deepEqual(f.sent,['entryCreate']);
});
test('closed preview rejects extra authority even with a matching hash',async()=>{
  const f=fixture(), p=await f.deployer.preview({},f.sources,join(f.root,'outputs/kintone-env-steward/run'));
  const path=join(p.run,'preview.json'), doc=JSON.parse(readFileSync(path,'utf8')); doc.extra_authority='attacker'; writeFileSync(path,JSON.stringify(doc));
  const result=await f.deployer.execute({},f.sources,p.run,digest(doc)); assert.equal(result.reason,'invalid-configuration-preview'); assert.deepEqual(f.sent,[]);
});
