import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { readRole } from '../source-business/native.mjs';
import { auditApp } from '../source-business/model.mjs';
import { readAudit, readSnapshot } from '../source-business/runtime.mjs';
import { observationDigest } from '../source-business/evidence.mjs';
import { expectedReceipt, verifyEffects, decisionFor } from '../source-business/transaction.mjs';
import { checkedFile, readJson, existingRun } from '../source-business/store.mjs';
import * as oldContract from '../rfq-entry/contract.mjs';
import * as contract from './contract.mjs';
import * as oldDomain from '../source-business/domains/nonstandard-rfq.mjs';
import * as domain from './domain.mjs';
import { predecessorImplementationDigest, implementationDigest } from './source.mjs';
const same = (a,b) => canonical(a) === canonical(b);
const schemas = ['rfq-entry-evidence', 'rfq-collaboration-v3-evidence'].map(name => JSON.parse(readFileSync(new URL(`../../plugins/kintone-env-steward/skills/kintone-env-steward/references/${name}.schema.json`, import.meta.url))));
const checks = schemas.map(s => new Ajv2020({strict:true,allErrors:true}).compile(s));
export function legacyCommand(command) {
  requireBusiness(command.payload.amendment_reason === undefined || command.payload.amendment_reason === '', 'legacy-reason-not-blank');
  const copy = structuredClone(command); delete copy.payload.amendment_reason; return copy;
}
export function readVerifiedProof(loaded, entry, root, run, legacy = false) {
  run = existingRun(loaded.workspace, run);
  const read = (name,event) => { const v=readJson(checkedFile(loaded.workspace,join(run,name))); requireBusiness(checks[legacy?0:1](v) && v.event===event && Number.isFinite(Date.parse(v.created_at)), 'history-evidence-invalid');return v; };
  const preview=read('preview.json','preview'), p=preview.data, intent=read('intent.json','intent'), verification=read('verification.json','verification'), v=verification.data;
  const c=legacy?oldContract:contract, originalLoaded={...loaded,domain:legacy?oldDomain:domain,model:legacy?oldDomain.definition:domain.definition,sourceHashes:legacy?loaded.originalSourceHashes:loaded.sourceHashes};
  requireBusiness(same(p.source_hashes,originalLoaded.sourceHashes) && same(p.scope,loaded.scope), 'history-source-drift');
  requireBusiness(p.implementation_sha === (legacy ? predecessorImplementationDigest() : implementationDigest()), 'history-implementation-drift');
  const key=c.operationKey(loaded.scope,p.command_before.app_id,p.command_before.record_id);
  const pointer=readJson(join(root,'native-history',`${key}.json`));
  requireBusiness(same(pointer,{workspace:loaded.workspace,run,preview_sha:digest(preview),verification_sha:digest(verification)}),'history-pointer-mismatch');
  requireBusiness(p.identity.operation_key===key && p.identity.semantic_sha===digest(p.identity.semantic) && p.identity.scope_sha===digest(loaded.scope),'history-identity-mismatch');
  c.validateReceipt(originalLoaded,entry,v.receipt,p.command_before);
  const input=p.identity.semantic.input;
  requireBusiness(p.command_before.revision==='1'&&Object.values(p.command_before.result).every(v=>v===''),'history-command-not-pristine');
  const parsed=contract.payloadFor(legacy?{...p.command_before,payload:{...p.command_before.payload,amendment_reason:''}}:p.command_before,entry.policy);
  if(['quote.feedback','quote.amend'].includes(input.action_id))parsed.line_key=p.before.roles.quote.find(q=>q.record.record_key===p.command_before.payload.quote_key)?.record.line_key;
  requireBusiness(same(parsed,input.payload),'history-command-payload-mismatch');
  requireBusiness(input.source_key===(input.action_id==='rfq.create'?`rfqc:${p.command_before.app_id}:${p.command_before.record_id}`:input.action_id==='rfq.dispatch'?p.command_before.payload.rfq_key:p.command_before.payload.quote_key),'history-command-source-mismatch');
  const authority=p.identity.semantic.authority;requireBusiness(input.action_id==='rfq.create'||input.action_id==='rfq.dispatch'?entry.policy.requester_codes.includes(authority.initiator_code):authority.initiator_code===entry.policy.operator_code,'history-role-mismatch');
  const plan=decisionFor(originalLoaded.domain,input.action_id==='rfq.create'?{kind:'source-business-preparation',payload:{rfqs:[{record_key:input.source_key,...input.payload}]}}:{kind:'source-business-command',...input},p.before);
  requireBusiness(plan.kind==='planned' && same(plan,p.plan),'history-plan-mismatch');
  const receipt=expectedReceipt(originalLoaded,p.identity,p.before,p.plan,preview.created_at,entry.policy.executor_code,p.implementation_sha);
  requireBusiness(same(receipt,p.receipt) && same(c.nativeCommitRequest(originalLoaded,entry,p.before,p.plan,receipt,p.identity,p.command_before),p.request),'history-request-mismatch');
  const claim=readJson(checkedFile(loaded.workspace,join(run,'claim.json')));
  requireBusiness(same(Object.keys(claim).sort(),['schema_version','kind','scope_sha','operation_key','run','preview_sha','nonce'].sort()) && claim.schema_version===(legacy?'0.2':'0.3') && claim.kind===(legacy?'rfq-entry-claim':'rfq-collaboration-v3-claim') && /^[a-f0-9]{32}$/.test(claim.nonce) && claim.scope_sha===digest(loaded.scope) && claim.operation_key===key && claim.run===run && claim.preview_sha===digest(preview),'history-claim-mismatch');
  requireBusiness(intent.data.preview_sha===digest(preview) && intent.data.claim_sha===digest(claim) && same(intent.data.request,p.request) && v.preview_sha===digest(preview) && v.intent_sha===digest(intent) && v.operation_status==='committed','history-proof-mismatch');
  let returned=null;
  if(!v.reconciled){const response=read('response.json','response');requireBusiness(response.data.preview_sha===digest(preview),'history-response-mismatch');returned=c.nativeResponseMapping(response.data.response,p.request,originalLoaded,p.before,p.command_before);}
  verifyEffects(loaded.scope,originalLoaded.model,p.before,v.after,p.plan,p.receipt,v.receipt,returned);c.verifyCommandResult(originalLoaded,p.identity,p.command_before,v.command_after);
  return {run,preview,verification,p,v,legacy};
}
function addProof(lineage,proof) {
  const {p,v}=proof, input=p.identity.semantic.input,a=p.identity.semantic.authority,key=p.identity.operation_key;
  if(input.action_id==='rfq.create') {
    requireBusiness(a.ownership.creation_operation_key===key && a.ownership.rfq_key===input.source_key && a.ownership.requester_code===a.initiator_code,'history-root-authority');
    requireBusiness(!lineage.ownership.has(input.source_key),'history-duplicate-root');
    requireBusiness(same(a.ownership.line_owners,input.payload.items.map(r=>({line_key:r.line_key,buyer_code:r.buyer_label}))),'history-root-line-owners');
    lineage.ownership.set(input.source_key,a.ownership);
  } else {
    requireBusiness(same(lineage.ownership.get(a.ownership.rfq_key),a.ownership),'history-ownership-mismatch');
    if(input.action_id==='rfq.dispatch') requireBusiness(a.initiator_code===a.ownership.requester_code,'history-dispatch-owner');
    else {
      const quote=v.after.roles.quote.find(q=>q.record.record_key===input.source_key)?.record;
      requireBusiness(quote && a.ownership.line_owners.some(o=>o.line_key===quote.line_key&&o.buyer_code===a.initiator_code),'history-feedback-owner');
      const prior=lineage.quoteHeads.get(input.source_key);
      if(input.action_id==='quote.amend') {
        const old=p.before.roles.quote.find(q=>q.record.record_key===input.source_key), source=p.before.roles.rfq.find(r=>r.record.record_key===quote.rfq_key), amendment=a.amendment;
        requireBusiness(prior && same(prior.quote,old.record),'history-amendment-head');
        const expected={creation_operation_key:a.ownership.creation_operation_key,original_feedback_operation_key:prior.originalFeedbackKey,previous_operation_key:prior.operationKey,previous_receipt_sha:prior.receiptSha,previous_quote:old.record,previous_source_line:source.record.items.find(r=>r.line_key===quote.line_key),previous_quote_revision:old.revision,previous_rfq_revision:source.revision,from_quote_version:old.record.quote_version,to_quote_version:quote.quote_version,reason:input.payload.amendment_reason,replacement:Object.fromEntries(contract.feedbackFields.map(f=>[f,input.payload[f]]))};
        requireBusiness(same(amendment,expected),'history-amendment-lineage');
      } else requireBusiness(!prior && quote.quote_version==='2','history-feedback-head');
      lineage.quoteHeads.set(input.source_key,{quote,operationKey:key,receiptSha:digest(v.receipt),originalFeedbackKey:prior?.originalFeedbackKey??key});
    }
  }
  lineage.proofs.set(key,proof);
}
export async function collectAudit(client,loaded) {
  const guard=await readAudit(client,loaded,'guard'), app=auditApp(), id=loaded.scope.apps.find(a=>a.id===app.id).app_id;
  const result=await readRole(client,app,id);
  requireBusiness(same(guard,await readAudit(client,loaded,'guard')),'audit-guard-drift');
  const guards=result.entities.filter(e=>e.record.entry_kind==='guard');
  requireBusiness(guard ? guards.length===1 && same(guards[0],guard) : guards.length===0,'audit-guard-mismatch');
  const receipts=result.entities.filter(e=>e.record.entry_kind==='operation');
  requireBusiness(result.entities.length===receipts.length+guards.length,'audit-kind-invalid');
  const generations=new Set();
  for(const receipt of receipts){const r=receipt.record;requireBusiness(r.scope_json===canonical(loaded.scope)&&r.record_key!=='guard'&&/^[1-9][0-9]*$/.test(r.generation)&&!generations.has(r.generation),'audit-generation-fork');generations.add(r.generation);}
  requireBusiness(BigInt(receipts.length)===BigInt(guard?.record.generation??'0'),'audit-history-gap');
  for(let i=1;i<=receipts.length;i++)requireBusiness(generations.has(String(i)),'audit-history-gap');
  return {guard,receipts,manifest:result.manifest};
}
export async function establishCutover(client,loaded,entry,root,manifest,before,evolved=false) {
  const audit=await collectAudit(client,loaded);requireBusiness(same(audit.guard,before.guard),'cutover-guard-drift');
  const lineage={ownership:new Map(),quoteHeads:new Map(),proofs:new Map()}, proofs=manifest.business_runs.map(run=>readVerifiedProof(loaded,entry,root,run,true)).sort((a,b)=>Number(BigInt(a.v.receipt.record.generation)-BigInt(b.v.receipt.record.generation)));
  const latest=new Map();
  for(const proof of proofs){
    requireBusiness(audit.receipts.some(r=>same(r,proof.v.receipt)),'cutover-receipt-missing');
    const command=evolved ? legacyCommand(await contract.readCommand(client,entry,proof.p.command_before.record_id)) : await oldContract.readCommand(client,entry,proof.p.command_before.record_id);oldContract.verifyCommandResult(loaded,proof.p.identity,proof.p.command_before,command);
    addProof(lineage,proof);
    for(const change of proof.p.plan.changes)latest.set(`${change.role}/${change.key}`,{role:change.role,entity:proof.v.after.roles[change.role].find(e=>e.record.record_key===change.key)});
  }
  for(const {role,entity}of latest.values()) requireBusiness(same(before.roles[role].find(e=>e.id===entity.id),entity),'cutover-owned-state-drift');
  const ownedKeys=new Set(proofs.map(p=>p.p.identity.operation_key));
  for(const receipt of audit.receipts){let semantic;try{semantic=JSON.parse(receipt.record.semantic_json);}catch{requireBusiness(false,'audit-semantic-invalid');}if(semantic.protocol===oldContract.protocol)requireBusiness(ownedKeys.has(receipt.record.record_key),'cutover-native-proof-missing');}
  domain.consistent(before.roles);
  return {audit,proofs:proofs.map(p=>({run:p.run,preview_sha:digest(p.preview),verification_sha:digest(p.verification)}))};
}
export async function verifyLineage(client,loaded,entry,root,before) {
  const activation=loaded.evolution.activation, baseline=activation.baseline;
  const audit=await collectAudit(client,loaded);requireBusiness(same(audit.guard,before.guard),'lineage-guard-drift');
  const lineage={ownership:new Map(),quoteHeads:new Map(),proofs:new Map()};
  for(const ref of activation.legacy_proofs){const p=readVerifiedProof(loaded,entry,root,ref.run,true);requireBusiness(digest(p.preview)===ref.preview_sha&&digest(p.verification)===ref.verification_sha,'legacy-proof-drift');const command=legacyCommand(await contract.readCommand(client,entry,p.p.command_before.record_id));oldContract.verifyCommandResult(loaded,p.p.identity,p.p.command_before,command);addProof(lineage,p);}
  for(const old of activation.audit.receipts)requireBusiness(audit.receipts.some(r=>same(r,old)),'baseline-audit-drift');
  let expected=baseline;
  const later=audit.receipts.filter(r=>BigInt(r.record.generation)>BigInt(baseline.guard?.record.generation??'0')).sort((a,b)=>Number(BigInt(a.record.generation)-BigInt(b.record.generation)));
  for(const receipt of later){
    requireBusiness(BigInt(receipt.record.generation)===BigInt(expected.guard?.record.generation??'0')+1n,'lineage-generation-gap');
    const pointerPath=join(root,'native-history',`${receipt.record.record_key}.json`);requireBusiness(existsSync(pointerPath),'lineage-local-proof-missing');
    const proof=readVerifiedProof(loaded,entry,root,readJson(pointerPath).run);
    requireBusiness(same(proof.v.receipt,receipt)&&observationDigest(proof.p.before)===observationDigest(expected),'lineage-prestate-mismatch');
    const command=await contract.readCommand(client,entry,proof.p.command_before.record_id);contract.verifyCommandResult(loaded,proof.p.identity,proof.p.command_before,command);
    addProof(lineage,proof);expected=proof.v.after;
  }
  requireBusiness(observationDigest(expected)===observationDigest(before),'lineage-current-state-drift');
  domain.consistent(before.roles);return lineage;
}

export async function verifyLegacyRefusal(client,loaded,entry,root,run,evolved=true){
  const schema=JSON.parse(readFileSync(new URL('../../plugins/kintone-env-steward/skills/kintone-env-steward/references/rfq-refusal-evidence.schema.json',import.meta.url))),check=new Ajv2020({strict:true,allErrors:true}).compile(schema);
  const {assessCreate,refusalResult}=await import('../rfq-entry/refusal-contract.mjs'),{refusalImplementationDigest}=await import('../rfq-entry/refusal.mjs');
  run=existingRun(loaded.workspace,run);const read=(name,event)=>{const v=readJson(checkedFile(loaded.workspace,join(run,name)));requireBusiness(check(v)&&v.event===event,'legacy-refusal-evidence');return v;};
  const preview=read('preview.json','preview'),p=preview.data,intent=read('intent.json','intent'),verification=read('verification.json','verification'),v=verification.data,claim=readJson(checkedFile(loaded.workspace,join(run,'claim.json'))),key=oldContract.operationKey(loaded.scope,p.command.app_id,p.command.record_id);
  const pointer=readJson(join(root,'refusal-history',`${key}.json`));requireBusiness(same(pointer,{workspace:loaded.workspace,run,preview_sha:digest(preview),verification_sha:digest(verification)}),'legacy-refusal-pointer');
  const classified=assessCreate(p.command),result=refusalResult(loaded.scope,p.command,classified.issues[0]),request={requests:[{method:'PUT',api:'/k/v1/records.json',payload:{app:p.command.app_id,records:[{id:p.command.record_id,revision:'1',record:Object.fromEntries(Object.entries(result).map(([k,v])=>[k,{value:v}]))}]}}]};
  requireBusiness(same(p.source_hashes,loaded.originalSourceHashes)&&p.implementation_sha===refusalImplementationDigest()&&same(p.scope,loaded.scope)&&same(p.issues,classified.issues)&&same(p.result,result)&&same(p.request,request)&&p.authorized.identity.semantic.authority.command_payload_sha===digest(classified.clone.payload),'legacy-refusal-preview');
  requireBusiness(claim.kind==='rfq-refusal-claim'&&claim.schema_version==='0.1'&&claim.scope_sha===digest(loaded.scope)&&claim.operation_key===key&&claim.run===run&&claim.preview_sha===digest(preview)&&intent.data.claim_sha===digest(claim)&&intent.data.preview_sha===digest(preview)&&same(intent.data.request,p.request)&&v.preview_sha===digest(preview)&&v.intent_sha===digest(intent)&&observationDigest(v.after)===observationDigest(p.before),'legacy-refusal-proof');
  const command=evolved?legacyCommand(await contract.readCommand(client,entry,p.command.record_id)):await oldContract.readCommand(client,entry,p.command.record_id);
  for(const after of [v.command_after,command])requireBusiness(after.revision==='2'&&after.app_id===p.command.app_id&&after.record_id===p.command.record_id&&after.creator_code===p.command.creator_code&&same(after.payload,p.command.payload)&&same(after.result,result),'legacy-refusal-command');
  if(!v.reconciled){const response=read('response.json','response');requireBusiness(response.data.preview_sha===digest(preview)&&same(response.data.response,{results:[{records:[{id:p.command.record_id,revision:'2'}]}]}),'legacy-refusal-response');}
  requireBusiness(!(await readAudit(client,loaded,key)),'legacy-refusal-receipt-conflict');
  return {run,preview_sha:digest(preview),verification_sha:digest(verification)};
}
