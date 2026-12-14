import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { canonical,digest,requireBusiness } from '../source-business/pure.mjs';
import { newRun,existingRun,checkedFile,readJson,durable,secureDirectory,exclusive,releaseOwned } from '../source-business/store.mjs';
import { acquireProcessLock } from '../source-business/process-lock.mjs';
import { createTransport } from '../source-business/transport.mjs';
import { readSnapshot } from '../source-business/runtime.mjs';
import { observationDigest } from '../source-business/evidence.mjs';
import { verifyEntryBinding,verifyBasePermissions } from '../rfq-entry/binding.mjs';
import { verifyBinding } from '../source-business/binding.mjs';
import { loadOriginal,validateArtifact } from './binding.mjs';
import { observeSettings,expectedDefinition,verifyExpectedSettings } from './configuration.mjs';
import { createReadonlyTransport } from './readonly-transport.mjs';
import { establishCutover,verifyLegacyRefusal } from './history.mjs';
import { implementationDigest,predecessorImplementationDigest } from './source.mjs';
const same=(a,b)=>canonical(a)===canonical(b),code=e=>/^[a-z0-9-]+$/.test(e?.code??'')?e.code:'local-operation-failed';
export function createCollaborationMigration(dependencies={}){
  const now=dependencies.now??Date.now,root=dependencies.stateRoot??join(homedir(),'.local','share','kintone-env-steward','source-business'),load=dependencies.loadOriginal??loadOriginal;
  const timestamp=()=>new Date(now()).toISOString();
  async function session(loaded,entry,run,work){
    secureDirectory(root);secureDirectory(join(root,'claims'));const lock=await acquireProcessLock(join(root,'process.lock'));
    try{
      const args={origin:loaded.scope.origin,username:loaded.authentication.username,password:loaded.authentication.password,stateRoot:root,...(dependencies.clock?{clock:dependencies.clock}:{}),...(dependencies.fetch?{fetcher:dependencies.fetch}:{})};
      const native=createTransport({...args,beforeWrite:()=>requireBusiness(false,'migration-readonly')}),readonly=createReadonlyTransport({...args,appId:entry.binding.inbox_app_id,beforeWrite:()=>lock.assertHeld()});let n=0;
      const trace=secureDirectory(join(run,`reads-${randomBytes(5).toString('hex')}`));
      const wrap=fn=>async(endpoint,body)=>{lock.assertHeld();const response=await fn(endpoint,body);durable(join(trace,`${++n}.json`),{endpoint,body,response});return response;};
      return await work(wrap(native),wrap(readonly));
    }finally{await lock.release();}
  }
  async function preview(target,sources,output){let run;try{
    requireBusiness(same(Object.keys(sources).sort(),['blueprint','configuration_run','entry_binding','policy','legacy_proofs'].sort()),'migration-source-membership');
    const {loaded,entry}=await load(target,sources,{env:dependencies.env??process.env});run=newRun(loaded.workspace,output);
    return await session(loaded,entry,run,async(client,readonly)=>{
      requireBusiness(!existsSync(join(root,'claims',`${digest(loaded.scope)}.json`)),'aggregate-outcome-unresolved');
      const configuration=await (dependencies.verifyEntryBinding??verifyEntryBinding)(client,entry,loaded),settings=await observeSettings(readonly,entry.binding.inbox_app_id),expected=expectedDefinition(settings),baseline=await readSnapshot(client,loaded,now);
      const manifest=validateArtifact('legacy-proofs',readJson(checkedFile(loaded.workspace,sources.legacy_proofs))),cutover=await establishCutover(client,loaded,entry,root,manifest,baseline),refusals=[];
      for(const path of manifest.refusal_runs)refusals.push(await verifyLegacyRefusal(client,loaded,entry,root,path,false));
      requireBusiness(observationDigest(await readSnapshot(client,loaded,now))===observationDigest(baseline),'migration-baseline-drift');
      const sourceHashes={...loaded.sourceHashes,[sources.legacy_proofs]:digest(readFileSync(checkedFile(loaded.workspace,sources.legacy_proofs)))};
      for(const proof of [...cutover.proofs,...refusals])for(const name of ['preview.json','intent.json','claim.json','verification.json','response.json']){const path=join(proof.run,name);if(existsSync(path))sourceHashes[path]=digest(readFileSync(checkedFile(loaded.workspace,path)));}
      const p=validateArtifact('migration',{schema_version:'0.1',kind:'rfq-collaboration-migration-preview',created_at:timestamp(),sources,source_hashes:sourceHashes,original_source_hashes:loaded.originalSourceHashes,scope:loaded.scope,inbox_app_id:entry.binding.inbox_app_id,implementation_sha:implementationDigest(),predecessor_implementation_sha:predecessorImplementationDigest(),configuration,settings,expected_definition:expected,baseline,audit:cutover.audit,legacy_proofs:cutover.proofs,legacy_refusals:refusals});
      durable(join(run,'preview.json'),p);durable(join(run,'expected-definition.json'),expected);
      return {kind:'migration-previewed',run,previewSha256:digest(p),expectedDefinition:join(run,'expected-definition.json')};
    });
  }catch(e){return {kind:'refused',reason:code(e),...(run?{run}:{})};}}
  async function begin(target,path,sha){let run;try{
    run=existingRun(target.workspace,path);const p=validateArtifact('migration',readJson(join(run,'preview.json')));requireBusiness(p.kind==='rfq-collaboration-migration-preview'&&digest(p)===sha,'migration-preview-digest');
    const age=now()-Date.parse(p.created_at);requireBusiness(age>=0&&age<=900000,'preview-expired-or-future');
    const {loaded,entry}=await load(target,p.sources,{env:dependencies.env??process.env});
    return await session(loaded,entry,run,async(client,readonly)=>{
      requireBusiness(p.implementation_sha===implementationDigest()&&p.predecessor_implementation_sha===predecessorImplementationDigest(),'migration-source-drift');
      for(const [path,hash]of Object.entries(p.source_hashes))requireBusiness(digest(readFileSync(checkedFile(loaded.workspace,path)))===hash,'migration-source-drift');
      const configuration=await (dependencies.verifyEntryBinding??verifyEntryBinding)(client,entry,loaded),settings=await observeSettings(readonly,entry.binding.inbox_app_id),before=await readSnapshot(client,loaded,now);
      requireBusiness(configuration.fingerprint===p.configuration.fingerprint&&same(settings,p.settings)&&observationDigest(before)===observationDigest(p.baseline),'migration-preview-drift');
      const claim=validateArtifact('migration',{schema_version:'0.1',kind:'rfq-collaboration-migration-claim',scope_sha:digest(loaded.scope),operation_key:digest({purpose:'rfq-collaboration-migration',preview_sha:sha}),run,preview_sha:sha,nonce:randomBytes(16).toString('hex')});
      exclusive(join(root,'claims',`${digest(loaded.scope)}.json`),claim);durable(join(run,'claim.json'),claim);
      return {kind:'migration-begun',run,previewSha256:sha};
    });
  }catch(e){return {kind:'refused',reason:code(e),...(run?{run}:{})};}}
  async function activate(target,path,output){let run,inspection;try{
    run=existingRun(target.workspace,path);const p=validateArtifact('migration',readJson(join(run,'preview.json'))),claim=validateArtifact('migration',readJson(join(run,'claim.json')));const {loaded,entry}=await load(target,p.sources,{env:dependencies.env??process.env});inspection=newRun(loaded.workspace,output);
    return await session(loaded,entry,inspection,async(client,readonly)=>{
      const claimPath=join(root,'claims',`${digest(loaded.scope)}.json`),active=existsSync(join(run,'evolution-binding.json'));
      requireBusiness(claim.run===run&&claim.preview_sha===digest(p)&&claim.scope_sha===digest(loaded.scope)&&(existsSync(claimPath)?same(readJson(claimPath),claim):active),'migration-claim-mismatch');
      requireBusiness(p.implementation_sha===implementationDigest(),'migration-source-drift');for(const [path,hash]of Object.entries(p.source_hashes))requireBusiness(digest(readFileSync(checkedFile(loaded.workspace,path)))===hash,'migration-source-drift');
      const base=await verifyBinding(client,loaded,{additionalApps:[entry.binding.inbox_app_id]}),members=await client('spaceMembers',{id:loaded.scope.space_id}),businessPermissions=await verifyBasePermissions(client,loaded,entry.policy),metadata=await client('metadata',{id:entry.binding.inbox_app_id});
      requireBusiness(same(members,p.configuration.observation.members)&&same(businessPermissions,p.configuration.observation.businessPermissions),'migration-authority-drift');
      const oldMetadata=p.configuration.observation.current.metadata;
      requireBusiness(same(Object.keys(metadata).sort(),Object.keys(oldMetadata).sort())&&Object.keys(metadata).every(k=>['modifiedAt','updatedAt'].includes(k)?Number.isFinite(Date.parse(metadata[k])):same(metadata[k],oldMetadata[k])),'migration-metadata-drift');
      const settings=await observeSettings(readonly,entry.binding.inbox_app_id);verifyExpectedSettings(settings,p.expected_definition);const baseline=await readSnapshot(client,loaded,now);requireBusiness(observationDigest(baseline)===observationDigest(p.baseline),'migration-business-drift');
      const manifest=validateArtifact('legacy-proofs',readJson(checkedFile(loaded.workspace,p.sources.legacy_proofs))),cutover=await establishCutover(client,loaded,entry,root,manifest,baseline,true),refusals=[];for(const path of manifest.refusal_runs)refusals.push(await verifyLegacyRefusal(client,loaded,entry,root,path));
      requireBusiness(same(cutover.audit,p.audit)&&same(cutover.proofs,p.legacy_proofs)&&same(refusals,p.legacy_refusals),'migration-cutover-drift');
      const activation=validateArtifact('migration',{schema_version:'0.1',kind:'rfq-collaboration-activation',created_at:timestamp(),preview_sha:digest(p),claim_sha:digest(claim),settings,configuration:{base,members,businessPermissions,metadata},baseline:p.baseline,audit:cutover.audit,legacy_proofs:cutover.proofs,legacy_refusals:refusals});
      if(existsSync(join(run,'activation.json')))requireBusiness(same(readJson(join(run,'activation.json')),{...activation,created_at:readJson(join(run,'activation.json')).created_at}),'activation-conflict');else durable(join(run,'activation.json'),activation);
      const saved=readJson(join(run,'activation.json')),binding=validateArtifact('evolution',{schema_version:'0.1',kind:'rfq-collaboration-evolution',active_protocol:'rfq-native-command/0.3',scope:loaded.scope,inbox_app_id:entry.binding.inbox_app_id,sources:p.sources,original_source_hashes:p.original_source_hashes,migration_run:run,preview_sha:digest(p),activation_sha:digest(saved),predecessor_implementation_sha:p.predecessor_implementation_sha,successor_implementation_sha:p.implementation_sha});
      if(existsSync(join(run,'evolution-binding.json')))requireBusiness(same(readJson(join(run,'evolution-binding.json')),binding),'evolution-binding-conflict');else durable(join(run,'evolution-binding.json'),binding);
      durable(join(inspection,'activation-reference.json'),{migration_run:run,activation_sha:digest(saved)});if(existsSync(claimPath))releaseOwned(claimPath,claim);
      return {kind:'migration-activated',run:inspection,binding:join(run,'evolution-binding.json')};
    });
  }catch(e){return {kind:'outcome-unknown',reason:code(e),...(inspection?{run:inspection}:{})};}}
  return {preview,begin,activate,reconcile:activate};
}
