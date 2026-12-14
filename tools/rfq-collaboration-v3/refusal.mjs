import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import { loadBinding } from '../source-business/binding.mjs';
import { readSnapshot, readAudit } from '../source-business/runtime.mjs';
import { createTransport } from '../source-business/transport.mjs';
import { acquireProcessLock } from '../source-business/process-lock.mjs';
import { canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { observationDigest } from '../source-business/evidence.mjs';
import { checkedFile, readJson, durable, secureDirectory, newRun, existingRun, exclusive, releaseOwned } from '../source-business/store.mjs';
import { loadEvolution, verifyEvolution } from './binding.mjs';
import { createReadonlyTransport } from './readonly-transport.mjs';
import { implementationDigest } from './source.mjs';
import { verifyLineage,verifyLegacyRefusal } from './history.mjs';
import * as oldContract from '../rfq-entry/contract.mjs';
import { readCommand, authorizeCommand, operationKey } from './contract.mjs';
import { classifyRefusal, refusalResult } from './refusal-contract.mjs';

const same = (a,b) => canonical(a) === canonical(b);
const schema = JSON.parse(readFileSync(new URL('../../plugins/kintone-env-steward/skills/kintone-env-steward/references/rfq-collaboration-v3-refusal-evidence.schema.json', import.meta.url)));
const ajv = new Ajv2020({ strict: true });
const valid = ajv.compile(schema);
const validClaim = ajv.compile({ ...schema, $id: undefined, oneOf: undefined, $ref: '#/$defs/refusal_claim' });
const validPointer = ajv.compile({ ...schema, $id: undefined, oneOf: undefined, $ref: '#/$defs/refusal_pointer' });
const keys = (x, names) => requireBusiness(x && typeof x === 'object' && !Array.isArray(x) && same(Object.keys(x).sort(), names.sort()), 'refusal-evidence-membership');
const errorCode = (e) => /^[a-z0-9-]+$/.test(e?.code ?? '') ? e.code : 'local-operation-failed';
export function createSuccessorRefusalRunner(dependencies = {}) {
  const now = dependencies.now ?? Date.now, env = dependencies.env ?? process.env, implementation = dependencies.implementationDigest ?? implementationDigest;
  const hostRoot = dependencies.stateRoot ?? join(homedir(), '.local', 'share', 'kintone-env-steward', 'source-business');
  const timestamp = () => new Date(now()).toISOString();
  const save = (run, name, event, data) => { const e = { schema_version:'0.1', kind:'rfq-collaboration-v3-refusal-evidence', event, created_at:timestamp(), data }; requireBusiness(valid(e),'invalid-refusal-evidence'); durable(join(run,name),e); return e; };
  function read(path, event) { const e = readJson(path); requireBusiness(valid(e) && e.event === event && Number.isFinite(Date.parse(e.created_at)), 'invalid-refusal-evidence'); return { e, data:e.data }; }
  async function load(target, sources, write = false) { return (dependencies.loadEvolution ?? loadEvolution)(target,sources,{write,env}); }
  async function session(loaded, beforeWrite, work) {
    const root = secureDirectory(hostRoot); for (const n of ['claims','refusal-history']) secureDirectory(join(root,n));
    const lock = await acquireProcessLock(join(root,'process.lock'));
    try { const client = createTransport({ origin:loaded.scope.origin, username:loaded.authentication.username, password:loaded.authentication.password, stateRoot:root, ...(dependencies.clock ? {clock:dependencies.clock}:{}), ...(dependencies.fetch ? {fetcher:dependencies.fetch}:{}), beforeWrite:async()=>{lock.assertHeld(); await beforeWrite(); lock.assertHeld();} });
      const traced=async(...args)=>{lock.assertHeld();return client(...args);};
      traced.readonly=createReadonlyTransport({origin:loaded.scope.origin,username:loaded.authentication.username,password:loaded.authentication.password,stateRoot:root,appId:loaded.evolution.binding.inbox_app_id,...(dependencies.clock?{clock:dependencies.clock}:{}),...(dependencies.fetch?{fetcher:dependencies.fetch}:{}),beforeWrite:()=>lock.assertHeld()});
      return await work(traced, root);
    } finally { await lock.release(); }
  }
  const verifyConfig = (client, entry, loaded) => (dependencies.verifyEvolution ?? verifyEvolution)(client, entry, loaded, client.readonly);
  const checkFresh = (e) => { const age = now() - Date.parse(e.created_at); requireBusiness(Number.isFinite(age) && age >= 0 && age <= 900000,'preview-expired-or-future'); };
  async function assess(client, loaded, entry, command, before) {
    requireBusiness(command.revision === '1' && Object.values(command.result).every(v => v === ''),'command-not-pristine');
    const classified=classifyRefusal(command,before);requireBusiness(classified,'no-supported-refusal');const {issues,clone,purpose}=classified;
    const lineage=await (dependencies.verifyLineage??verifyLineage)(client,loaded,entry,hostRoot,before);
    const authorized = await authorizeCommand(client,loaded,entry,clone,before,lineage,{allowNoChange:purpose==='stale-amendment-refusal'});
    const key = operationKey(loaded.scope,command.app_id,command.record_id);
    requireBusiness(!(await readAudit(client,loaded,key)) && !(await readAudit(client,loaded,oldContract.operationKey(loaded.scope,command.app_id,command.record_id))),'operation-receipt-exists');
    return { purpose, issues, authorized, result:refusalResult(loaded.scope,command,issues[0]) };
  }
  const requestFor = (command,result) => ({requests:[{method:'PUT',api:'/k/v1/records.json',payload:{app:command.app_id,records:[{id:command.record_id,revision:'1',record:Object.fromEntries(Object.entries(result).map(([k,v])=>[k,{value:v}]))}]}}]});
  const verifyAfter = (p, after) => requireBusiness(after.revision === '2' && after.app_id === p.command.app_id && after.record_id === p.command.record_id && after.creator_code === p.command.creator_code && same(after.payload,p.command.payload) && same(after.result,p.result),'refusal-readback-mismatch');
  function checkPreview(p, loaded, entry) {
    keys(p,['scope','source_paths','source_hashes','implementation_sha','configuration_sha','command','before','purpose','issues','authorized','result','request']);
    const classified = classifyRefusal(p.command,p.before);requireBusiness(classified && classified.purpose===p.purpose,'refusal-classification-mismatch');
    requireBusiness(same(classified.issues,p.issues) && p.authorized.identity.semantic.authority.command_payload_sha === digest(classified.clone.payload) && p.authorized.identity.operation_key === operationKey(loaded.scope,p.command.app_id,p.command.record_id), 'refusal-classification-mismatch');
    requireBusiness(same(p.scope,loaded.scope) && p.command.app_id === entry.binding.inbox_app_id && same(refusalResult(loaded.scope,p.command,p.issues[0]),p.result) && same(requestFor(p.command,p.result),p.request),'refusal-preview-mismatch');
  }
  function getRun(target,path) { const workspace=realpathSync(target.workspace), run=existingRun(workspace,path), preview=read(checkedFile(workspace,join(run,'preview.json')),'preview'); return {run,preview}; }
  function claimFor(p,run,sha) { return {schema_version:'0.1',kind:'rfq-refusal-claim',scope_sha:digest(p.scope),operation_key:p.result.result_operation_key,run,preview_sha:sha,nonce:randomBytes(16).toString('hex')}; }
  function checkChain(run, preview, p, claim, intent) {
    requireBusiness(validClaim(claim),'invalid-refusal-claim');
    keys(claim,['schema_version','kind','scope_sha','operation_key','run','preview_sha','nonce']); keys(intent.data,['preview_sha','claim_sha','request']);
    requireBusiness(claim.schema_version==='0.1' && claim.kind==='rfq-refusal-claim' && claim.scope_sha===digest(p.scope) && claim.operation_key===p.result.result_operation_key && claim.run===run && claim.preview_sha===digest(preview.e) && /^[a-f0-9]{32}$/.test(claim.nonce) && intent.data.preview_sha===digest(preview.e) && intent.data.claim_sha===digest(claim) && same(intent.data.request,p.request),'refusal-proof-mismatch');
  }
  function remember(root,loaded,run,preview,verification) { const path=join(root,'refusal-history',`${preview.data.result.result_operation_key}.json`), pointer={workspace:loaded.workspace,run,preview_sha:digest(preview.e),verification_sha:digest(verification.e)}; requireBusiness(validPointer(pointer),'invalid-refusal-pointer'); if(existsSync(path)) requireBusiness(same(readJson(path),pointer),'refusal-history-conflict'); else durable(path,pointer); }
  async function replay(client,root,loaded,entry,command) {
    if (command.revision === '1') return null;
    const key=operationKey(loaded.scope,command.app_id,command.record_id);
    const oldKey=oldContract.operationKey(loaded.scope,command.app_id,command.record_id);
    if(command.result.result_operation_key===oldKey){const ref=loaded.evolution.activation.legacy_refusals.find(ref=>{const e=readJson(join(ref.run,'preview.json'));return e.data.command.record_id===command.record_id;});requireBusiness(ref,'legacy-refusal-proof-missing');await verifyLegacyRefusal(client,loaded,entry,root,ref.run);const before=await readSnapshot(client,loaded,now);await (dependencies.verifyLineage??verifyLineage)(client,loaded,entry,root,before);return {kind:'already-published',operationStatus:'refused-no-write',originalRun:ref.run,operationKey:oldKey,currentStateStatus:observationDigest(before)===observationDigest(readJson(join(ref.run,'preview.json')).data.before)?'unchanged':'changed'};}
    const path=join(root,'refusal-history',`${key}.json`);
    requireBusiness(existsSync(path),'refusal-history-missing'); const pointer=readJson(path); requireBusiness(validPointer(pointer),'invalid-refusal-pointer'); keys(pointer,['workspace','run','preview_sha','verification_sha']); requireBusiness(pointer.workspace===loaded.workspace,'refusal-history-workspace');
    const run=existingRun(loaded.workspace,pointer.run), preview=read(checkedFile(loaded.workspace,join(run,'preview.json')),'preview'), p=preview.data; checkPreview(p,loaded,entry);
    const intent=read(checkedFile(loaded.workspace,join(run,'intent.json')),'intent'), verification=read(checkedFile(loaded.workspace,join(run,'verification.json')),'verification'), claim=readJson(checkedFile(loaded.workspace,join(run,'claim.json'))); checkChain(run,preview,p,claim,intent);
    keys(verification.data,['preview_sha','intent_sha','after','command_after','reconciled']);
    requireBusiness(digest(preview.e)===pointer.preview_sha && digest(verification.e)===pointer.verification_sha && verification.data.preview_sha===pointer.preview_sha && verification.data.intent_sha===digest(intent.e) && same(loaded.sourceHashes,p.source_hashes) && observationDigest(verification.data.after)===observationDigest(p.before),'refusal-history-proof-mismatch');
    verifyAfter(p,verification.data.command_after); verifyAfter(p,command);
    if (!verification.data.reconciled) { const response=read(checkedFile(loaded.workspace,join(run,'response.json')),'response'); requireBusiness(response.data.preview_sha===pointer.preview_sha && same(response.data.response,{results:[{records:[{id:p.command.record_id,revision:'2'}]}]}),'refusal-response-proof-mismatch'); }
    requireBusiness(!(await readAudit(client,loaded,key)) && !(await readAudit(client,loaded,oldContract.operationKey(loaded.scope,command.app_id,command.record_id))),'operation-receipt-exists');
    const current=await readSnapshot(client,loaded,now); await (dependencies.verifyLineage??verifyLineage)(client,loaded,entry,root,current);return {kind:'already-published',originalRun:run,operationKey:key,currentStateStatus:observationDigest(current)===observationDigest(p.before)?'unchanged':'changed'};
  }
  async function preview(target,sources,output) { let run;
    try { keys(sources,['binding','commandRecordId']); const {loaded,entry}=await load(target,sources); run=newRun(loaded.workspace,output);
      return await session(loaded,async()=>requireBusiness(false,'preview-cannot-write'),async(client,root)=>{
        const config=await verifyConfig(client,entry,loaded), command=await readCommand(client,entry,sources.commandRecordId), prior=await replay(client,root,loaded,entry,command); if(prior)return prior;
        requireBusiness(!existsSync(join(root,'claims',`${digest(loaded.scope)}.json`)),'aggregate-outcome-unresolved'); const before=await readSnapshot(client,loaded,now), assessment=await assess(client,loaded,entry,command,before);
        const p={scope:loaded.scope,source_paths:loaded.sourcePaths,source_hashes:loaded.sourceHashes,implementation_sha:implementation(),configuration_sha:config.fingerprint,command,before,...assessment,request:requestFor(command,assessment.result)};
        const e=save(run,'preview.json','preview',p); return {kind:'previewed',purpose:assessment.purpose,run,previewSha256:digest(e),operationKey:assessment.result.result_operation_key,result:assessment.result};
      });
    } catch(e) { return {kind:'refused',reason:errorCode(e),...(run?{run}:{})}; }
  }
  async function execute(target,path,sha) { let run,preview,p,claim,claimPath,release,sent=false;
    try { ({run,preview}=getRun(target,path)); requireBusiness(/^[a-f0-9]{64}$/.test(sha) && digest(preview.e)===sha,'preview-digest-mismatch'); const loadedEntry=await load(target,preview.data.source_paths,true), {loaded,entry}=loadedEntry; p=preview.data; checkPreview(p,loaded,entry);
      const beforeWrite=async()=>{ checkFresh(preview.e); const current=await load(target,p.source_paths,true); requireBusiness(same(current.loaded.sourceHashes,p.source_hashes) && implementation()===p.implementation_sha && current.loaded.authentication.username===loaded.authentication.username && current.loaded.authentication.password===loaded.authentication.password && same(readJson(claimPath),claim),'authority-or-source-drift'); requireBusiness(digest(read(join(run,'preview.json'),'preview').e)===sha && read(join(run,'intent.json'),'intent').data.claim_sha===digest(claim),'intent-drift'); };
      return await session(loaded,beforeWrite,async(client,root)=>{
        const config=await verifyConfig(client,entry,loaded), command=await readCommand(client,entry,p.command.record_id), prior=await replay(client,root,loaded,entry,command); if(prior)return prior;
        checkFresh(preview.e); requireBusiness(same(loaded.sourceHashes,p.source_hashes) && implementation()===p.implementation_sha,'preview-source-drift'); requireBusiness(config.fingerprint===p.configuration_sha,'configuration-drift'); requireBusiness(same(command,p.command),'command-drift');
        claimPath=join(root,'claims',`${digest(loaded.scope)}.json`); claim=claimFor(p,run,sha); requireBusiness(validClaim(claim),'invalid-refusal-claim'); release=exclusive(claimPath,claim); durable(join(run,'claim.json'),claim);
        const before=await readSnapshot(client,loaded,now); requireBusiness(observationDigest(before)===observationDigest(p.before),'observation-drift'); const assessment=await assess(client,loaded,entry,command,before); requireBusiness(same(assessment,{purpose:p.purpose,issues:p.issues,authorized:p.authorized,result:p.result}),'refusal-decision-drift'); requireBusiness(same(await readCommand(client,entry,command.record_id),command),'command-drift-before-write');
        const intent=save(run,'intent.json','intent',{preview_sha:sha,claim_sha:digest(claim),request:p.request}); sent=true;
        let response; try { response=await client('bulk',p.request); } catch(e) { if(e.sent===false) sent=false; throw e; }
        requireBusiness(same(response,{results:[{records:[{id:command.record_id,revision:'2'}]}]}),'invalid-refusal-bulk-response'); save(run,'response.json','response',{preview_sha:sha,response});
        const after=await readSnapshot(client,loaded,now), receipt=await readAudit(client,loaded,p.result.result_operation_key), commandAfter=await readCommand(client,entry,command.record_id); requireBusiness(!receipt && observationDigest(after)===observationDigest(before),'refusal-business-drift'); verifyAfter(p,commandAfter);
        const verification=save(run,'verification.json','verification',{preview_sha:sha,intent_sha:digest(intent),after,command_after:commandAfter,reconciled:false}); remember(root,loaded,run,preview,{e:verification}); release(); release=undefined; sent=false; return {kind:'refusal-published',run,operationKey:p.result.result_operation_key};
      });
    } catch(e) { if(release && !sent) release(); if(sent) { try { save(run,`stop-${randomBytes(5).toString('hex')}.json`,'stop',{reason:errorCode(e),operation_status:'unresolved'}); } catch {} return {kind:'outcome-unknown',run,reason:errorCode(e)}; } return {kind:'refused',...(run?{run}:{}),reason:errorCode(e)}; }
  }
  async function reconcile(target,path,output) { let run,inspection;
    try { let preview; ({run,preview}=getRun(target,path)); const {loaded,entry}=await load(target,preview.data.source_paths); const p=preview.data; checkPreview(p,loaded,entry); inspection=newRun(loaded.workspace,output);
      return await session(loaded,async()=>requireBusiness(false,'reconcile-cannot-write'),async(client,root)=>{
        await verifyConfig(client,entry,loaded); requireBusiness(same(loaded.sourceHashes,p.source_hashes),'source-drift'); const intent=read(checkedFile(loaded.workspace,join(run,'intent.json')),'intent'), claim=readJson(checkedFile(loaded.workspace,join(run,'claim.json'))); checkChain(run,preview,p,claim,intent);
        const claimPath=join(root,'claims',`${digest(loaded.scope)}.json`); requireBusiness(existsSync(claimPath) && same(readJson(claimPath),claim),'reconciliation-claim-mismatch');
        const after=await readSnapshot(client,loaded,now), receipt=await readAudit(client,loaded,p.result.result_operation_key), command=await readCommand(client,entry,p.command.record_id); requireBusiness(!receipt,'refusal-business-drift'); verifyAfter(p,command);
        let verification; if(existsSync(join(run,'verification.json'))) { verification=read(join(run,'verification.json'),'verification'); keys(verification.data,['preview_sha','intent_sha','after','command_after','reconciled']); requireBusiness(verification.data.preview_sha===digest(preview.e) && verification.data.intent_sha===digest(intent.e) && observationDigest(verification.data.after)===observationDigest(p.before),'refusal-verification-mismatch'); verifyAfter(p,verification.data.command_after); }
        else { requireBusiness(observationDigest(after)===observationDigest(p.before),'refusal-business-drift'); const e=save(run,'verification.json','verification',{preview_sha:digest(preview.e),intent_sha:digest(intent.e),after,command_after:command,reconciled:true}); verification={e}; }
        remember(root,loaded,run,preview,verification); releaseOwned(claimPath,claim); save(inspection,'history.json','history',{original_run:run,operation_key:p.result.result_operation_key}); return {kind:'reconciled-published',run:inspection,originalRun:run};
      });
    } catch(e) { return {kind:'outcome-unknown',...(inspection?{run:inspection}:{}),originalRun:run,reason:errorCode(e)}; }
  }
  return {preview,execute,reconcile};
}
