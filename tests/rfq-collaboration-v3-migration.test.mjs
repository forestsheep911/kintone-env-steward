import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {harness,creation} from './fixtures/rfq-collaboration-v3.mjs';
import {createCollaborationMigration} from '../tools/rfq-collaboration-v3/migration.mjs';
import {RFQ_ENTRY_CONFIGURATION} from '../tools/rfq-entry/configuration.mjs';
import {digest} from '../tools/source-business/pure.mjs';
function migration(t){
 const h=harness(t),members={members:[{entity:{type:'USER',code:'administrator'},isAdmin:true}]},metadata={appId:'64',name:'询价协作请求',spaceId:'17',threadId:'17',modifiedAt:'2026-11-15T00:00:00Z'};
 const bytes={'old-entry':readFileSync(new URL('../customizations/rfq-entry/entry.js',import.meta.url)),'new-entry':readFileSync(new URL('../customizations/rfq-collaboration-v3/entry.js',import.meta.url)),acceptance:Buffer.from('acceptance')};
 let evolved=false,fields=structuredClone(RFQ_ENTRY_CONFIGURATION.properties),layout=structuredClone(RFQ_ENTRY_CONFIGURATION.layout),reasonAcl=false;
 const acl=app=>({revision:'1',rights:[{entity:{type:'GROUP',code:'everyone'},appEditable:false,recordAddable:false,recordEditable:false,recordDeletable:false,recordImportable:false,recordExportable:false,recordViewable:false},...(app==='63'?[]:['requester','operator','reviewer'].map(code=>({entity:{type:'USER',code},appEditable:false,recordAddable:false,recordEditable:false,recordDeletable:false,recordImportable:false,recordExportable:false,recordViewable:true})))]});
 const fetcher=async(raw,options)=>{const url=new URL(raw),app=url.searchParams.get('app'),rev=evolved?'2':'1';let data;
  if(url.pathname==='/k/v1/file.json')return new Response(bytes[url.searchParams.get('fileKey')]);
  if(url.pathname.endsWith('/customize.json'))data={scope:'ALL',revision:rev,desktop:{js:['acceptance',evolved?'new-entry':'old-entry'].map(key=>({type:'FILE',file:{name:key==='acceptance'?'acceptance.js':'entry.js',fileKey:key,size:String(bytes[key].length)}})),css:[]},mobile:{js:[],css:[]}};
  else if(url.pathname.endsWith('/form/fields.json'))data={properties:fields,revision:rev};
  else if(url.pathname.endsWith('/form/layout.json'))data={layout,revision:rev};
  else if(url.pathname.endsWith('/app/deploy.json'))data={apps:[{app:'64',status:'SUCCESS'}]};
  else if(url.pathname.endsWith('/app/acl.json'))data=app==='64'?{rights:[],revision:rev}:acl(app);
  else if(url.pathname.endsWith('/record/acl.json'))data={rights:[],revision:app==='64'?rev:'1'};
  else if(url.pathname.endsWith('/field/acl.json'))data={rights:reasonAcl&&app==='64'?[{code:'amendment_reason'}]:[],revision:app==='64'?rev:'1'};
  else if(url.pathname==='/k/v1/app.json')data={...metadata,...(evolved?{modifiedAt:'2026-11-16T00:00:00Z'}:{})};
  else if(url.pathname==='/k/v1/space/members.json')data=members;
  else if(url.pathname==='/k/v1/space.json')data={id:'17',defaultThread:'17',name:'非标品询价分派与报价反馈',isGuest:false,isPrivate:true,permissions:{createApp:'ADMIN'},attachedApps:['61','62','63','64'].map(appId=>({appId,threadId:'17'}))};
  else return h.server.fetch(raw,options);
  assert.equal(options.method,'GET');return new Response(JSON.stringify(data));
 };
 const entryPromise=h.entryLoader();
 const loadOriginal=async()=>{const loaded=await h.bindingLoader(),entry=await entryPromise;entry.policy.reviewer_code='reviewer';loaded.compiledApps=[];loaded.sourcePaths={...loaded.sourcePaths,...entry.sourcePaths};loaded.sourceHashes={...loaded.sourceHashes,...entry.sourceHashes};loaded.originalSourceHashes=structuredClone(loaded.sourceHashes);return {loaded,entry};};
 const verify=async()=>({fingerprint:'a'.repeat(64),observation:{members,businessPermissions:['61','62','63'].map(app=>({app,acl:acl(app),record:{rights:[],revision:'1'},field:{rights:[],revision:'1'}})),current:{metadata}}});
 const runner=createCollaborationMigration({loadOriginal,verifyEntryBinding:verify,stateRoot:h.stateRoot,now:h.clock.now,clock:h.clock,fetch:fetcher});
 const manifest=join(h.base,'legacy-proofs.json');writeFileSync(manifest,JSON.stringify({schema_version:'0.1',kind:'rfq-collaboration-legacy-proofs',business_runs:[],refusal_runs:[]}));
 return {h,runner,sources:{...h.files,legacy_proofs:manifest},publish(expected){evolved=true;fields=expected.fields.properties;layout=expected.layout;},tamper(){reasonAcl=true;}};
}
test('migration holds shared claim until exact published readback and activation is repeatable',async t=>{
 const m=migration(t),{h,runner}=m,p=await runner.preview(h.target,m.sources,h.output());assert.equal(p.kind,'migration-previewed',JSON.stringify(p));assert.equal((await runner.begin(h.target,p.run,p.previewSha256)).kind,'migration-begun');
 const claim=join(h.stateRoot,'claims',`${digest(h.scope)}.json`);assert.ok(existsSync(claim));assert.equal((await h.preview(h.server.submit(creation()))).reason,'aggregate-outcome-unresolved');const pending=await runner.activate(h.target,p.run,h.output());assert.equal(pending.kind,'outcome-unknown');assert.ok(existsSync(claim));
 m.publish(JSON.parse(readFileSync(p.expectedDefinition)));const done=await runner.activate(h.target,p.run,h.output());assert.equal(done.kind,'migration-activated',JSON.stringify(done));assert.equal(existsSync(claim),false);assert.ok(existsSync(done.binding));
 const again=await runner.activate(h.target,p.run,h.output());assert.equal(again.kind,'migration-activated',JSON.stringify(again));assert.equal(h.server.bulkCount,0);
});
test('migration refuses drift and retains its claim after changed reason ACL',async t=>{
 const m=migration(t),{h,runner}=m,p=await runner.preview(h.target,m.sources,h.output());assert.equal(p.kind,'migration-previewed',JSON.stringify(p));assert.equal((await runner.begin(h.target,p.run,p.previewSha256)).kind,'migration-begun');m.publish(JSON.parse(readFileSync(p.expectedDefinition)));m.tamper();assert.equal((await runner.activate(h.target,p.run,h.output())).kind,'outcome-unknown');assert.ok(existsSync(join(h.stateRoot,'claims',`${digest(h.scope)}.json`)));assert.equal(h.server.bulkCount,0);
});
