import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { loadBinding, verifyBinding } from '../source-business/binding.mjs';
import { loadEntryBinding, verifyBasePermissions } from '../rfq-entry/binding.mjs';
import { canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { checkedFile, readJson, existingRun } from '../source-business/store.mjs';
import { compareSubsystemFields,normalizeSubsystemLayout } from '../subsystem-configuration.mjs';
import { definition } from './domain.mjs';
import * as domain from './domain.mjs';
import { implementationDigest, predecessorImplementationDigest } from './source.mjs';
import { verifyExpectedSettings, observeSettings, expectedDefinition } from './configuration.mjs';
const same=(a,b)=>canonical(a)===canonical(b);
const validators=new Map();
export function validateArtifact(name,value){if(!validators.has(name))validators.set(name,new Ajv2020({strict:true,allErrors:true}).compile(JSON.parse(readFileSync(new URL(`../../plugins/kintone-env-steward/skills/kintone-env-steward/references/rfq-collaboration-${name}.schema.json`,import.meta.url)))));requireBusiness(validators.get(name)(value),`invalid-collaboration-${name}`);return value;}
export async function loadOriginal(target,sources,{write=false,env=process.env}={}){
  const loaded=await loadBinding({...target,blueprintPath:sources.blueprint,configurationRun:sources.configuration_run},{write,env});
  const entry=await loadEntryBinding(loaded,{entryBinding:sources.entry_binding,policy:sources.policy});
  requireBusiness(loaded.model.id==='nonstandard_rfq','collaboration-system-mismatch');
  loaded.sourcePaths={...loaded.sourcePaths,...entry.sourcePaths};loaded.sourceHashes={...loaded.sourceHashes,...entry.sourceHashes};loaded.originalSourceHashes=structuredClone(loaded.sourceHashes);
  return {loaded,entry};
}
export async function loadEvolution(target,sources,{write=false,env=process.env}={}){
  const path=checkedFile(target.workspace,sources.binding), binding=validateArtifact('evolution',readJson(path));
  const {loaded,entry}=await loadOriginal(target,binding.sources,{write,env});
  requireBusiness(same(binding.scope,loaded.scope)&&binding.inbox_app_id===entry.binding.inbox_app_id&&same(binding.original_source_hashes,loaded.originalSourceHashes),'evolution-original-mismatch');
  requireBusiness(binding.predecessor_implementation_sha===predecessorImplementationDigest()&&binding.successor_implementation_sha===implementationDigest(),'evolution-implementation-drift');
  const run=existingRun(loaded.workspace,binding.migration_run),preview=validateArtifact('migration',readJson(checkedFile(loaded.workspace,join(run,'preview.json')))),activation=validateArtifact('migration',readJson(checkedFile(loaded.workspace,join(run,'activation.json')))),claim=validateArtifact('migration',readJson(checkedFile(loaded.workspace,join(run,'claim.json'))));
  requireBusiness(preview.kind==='rfq-collaboration-migration-preview'&&activation.kind==='rfq-collaboration-activation'&&claim.kind==='rfq-collaboration-migration-claim'&&digest(preview)===binding.preview_sha&&digest(activation)===binding.activation_sha&&activation.preview_sha===binding.preview_sha&&activation.claim_sha===digest(claim)&&claim.preview_sha===binding.preview_sha&&claim.run===run&&claim.scope_sha===digest(loaded.scope),'evolution-proof-mismatch');
  requireBusiness(same(preview.sources,binding.sources)&&same(preview.original_source_hashes,loaded.originalSourceHashes)&&preview.implementation_sha===binding.successor_implementation_sha&&same(expectedDefinition(preview.settings),preview.expected_definition),'evolution-preview-mismatch');
  requireBusiness(same(activation.baseline,preview.baseline)&&same(activation.audit,preview.audit)&&same(activation.legacy_proofs,preview.legacy_proofs)&&same(activation.legacy_refusals,preview.legacy_refusals),'evolution-cutover-drift');
  requireBusiness(same(activation.configuration.members,preview.configuration.observation.members)&&same(activation.configuration.businessPermissions,preview.configuration.observation.businessPermissions),'evolution-activation-authority-drift');
  compareSubsystemFields(preview.settings.live.fields.properties,entry.readback.fields.properties);
  requireBusiness(same(normalizeSubsystemLayout(preview.settings.live.layout.layout),normalizeSubsystemLayout(entry.readback.layout.layout)),'evolution-original-layout-drift');
  for(const key of ['appPermissions','recordPermissions','fieldPermissions'])requireBusiness(same(preview.settings.live[key].rights,entry.readback[key].rights),'evolution-original-acl-drift');
  verifyExpectedSettings(activation.settings,preview.expected_definition);
  for(const [source,sha]of Object.entries(preview.source_hashes))requireBusiness(digest(readFileSync(checkedFile(loaded.workspace,source)))===sha,'evolution-source-drift');
  requireBusiness(same(loaded.model.apps.map(({id,fields})=>({id,fields})),definition.apps.map(({id,fields})=>({id,fields}))),'successor-physical-projection-mismatch');
  loaded.domain=domain;loaded.model=definition;loaded.evolution={binding,preview,activation};
  loaded.sourcePaths={...loaded.sourcePaths,binding:path};
  loaded.sourceHashes={...loaded.sourceHashes,...preview.source_hashes,[path]:digest(readFileSync(path))};
  for(const name of ['preview.json','activation.json','claim.json'])loaded.sourceHashes[join(run,name)]=digest(readFileSync(join(run,name)));
  return {loaded,entry};
}
export async function verifyEvolution(client,entry,loaded,readonly){
  const base=await verifyBinding(client,loaded,{additionalApps:[entry.binding.inbox_app_id]}),members=await client('spaceMembers',{id:loaded.scope.space_id}),businessPermissions=await verifyBasePermissions(client,loaded,entry.policy),metadata=await client('metadata',{id:entry.binding.inbox_app_id});
  const expectedMembers=[{code:entry.policy.executor_code,admin:true},...[...entry.policy.requester_codes,entry.policy.operator_code,entry.policy.reviewer_code].map(code=>({code,admin:false}))].sort((a,b)=>a.code.localeCompare(b.code));
  requireBusiness(Array.isArray(members.members)&&same(members.members.map(member=>({code:member.entity?.type==='USER'?member.entity.code:'',admin:member.isAdmin})).sort((a,b)=>a.code.localeCompare(b.code)),expectedMembers),'evolution-space-membership-drift');
  const prior=loaded.evolution.activation.configuration;
  requireBusiness(same(members,prior.members)&&same(businessPermissions,prior.businessPermissions)&&same(metadata,prior.metadata),'evolution-permissions-or-metadata-drift');
  const settings=await observeSettings(readonly,entry.binding.inbox_app_id);verifyExpectedSettings(settings,loaded.evolution.preview.expected_definition);
  return {fingerprint:digest({base:base.fingerprint,members,businessPermissions,metadata,settings}),observation:{base:base.observation,members,businessPermissions,metadata,settings}};
}
