import {readFileSync,writeFileSync,mkdirSync,openSync,closeSync,fsyncSync,unlinkSync,existsSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import Ajv2020 from 'ajv/dist/2020.js';
import {createRequest} from './deploy-inventory-customization.mjs';
import {inventoryApps} from './inventory-profile.mjs';
import {parseYaml} from '../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/yaml-lite.mjs';
import {planInventoryAction} from './inventory-business.mjs';
const workspace=fileURLToPath(new URL('../',import.meta.url));
const origin='https://ndxlpzp2vhiq.cybozu.com';
const hash=v=>createHash('sha256').update(v).digest('hex');
const json=v=>JSON.stringify(v,null,2)+'\n';
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const demand=(v,code)=>{if(!v)throw Error(code);};
const blueprintPath=resolve(workspace,'outputs/kintone-env-steward/inventory-continuation-preparation/2026-11-12/blueprint.json');
const deploymentPath=resolve(workspace,'outputs/kintone-env-steward/inventory-continuation-run/2026-11-12/preview.json');
const schemaPath=fileURLToPath(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/inventory-state-execution.schema.json',import.meta.url));
const schema=read(schemaPath),ajv=new Ajv2020({strict:true});ajv.addSchema(schema);
const checkCommand=ajv.compile({$ref:schema.$id+'#/$defs/command'}),checkPreview=ajv.compile({$ref:schema.$id+'#/$defs/preview'});
const implementation=()=>hash(['run-inventory-state-action.mjs','inventory-business.mjs','inventory-profile.mjs','inventory-payload.mjs','deploy-inventory-customization.mjs'].map(f=>readFileSync(new URL(f,import.meta.url))).join('')+readFileSync(schemaPath)+readFileSync(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/inventory-business.schema.json',import.meta.url)));
function durable(path,data){const fd=openSync(path,'wx',0o600);try{writeFileSync(fd,json(data));fsyncSync(fd);}finally{closeSync(fd);}const d=openSync(dirname(path),'r');try{fsyncSync(d);}finally{closeSync(d);}}
function blueprint(){const bp=read(blueprintPath);demand(hash(readFileSync(blueprintPath))===read(deploymentPath).sources.blueprint,'blueprint-drift');return bp;}
export function decodeInventoryRecord(role,native,bp){
 const definition=inventoryApps[role],fields={};demand(definition&&native.$id?.value&&native.$revision?.value,'record-binding-missing');
 const scalar=(container,code,spec)=>{const raw=container[code]?.value;demand(raw!==undefined,'native-field-missing');if(spec.type==='user'){demand(Array.isArray(raw)&&raw.length<=1,'native-user-multiple');return raw[0]?.code??null;}demand(raw===null||typeof raw==='string','native-field-type');return raw;};
 for(const [name,spec]of Object.entries(definition.root))fields[name]=scalar(native,bp.apps[role].fields[name].code,spec);
 for(const [table,spec]of Object.entries(definition.tables)){
  const mapping=bp.apps[role].fields[table],rows=native[mapping.code]?.value;demand(Array.isArray(rows),'native-table-missing');
  fields[table]=rows.map(row=>({id:row.id,value:Object.fromEntries(Object.entries(spec.fields).map(([name,leaf])=>[name,scalar(row.value,mapping.fields[name].code,leaf)]))}));
 }
 return {id:native.$id.value,revision:native.$revision.value,fields};
}
export function encodeInventoryFields(role,fields,bp){
 const definition=inventoryApps[role],result={};
 for(const [name,value]of Object.entries(fields)){
  const mapping=bp.apps[role].fields[name];demand(mapping,'unknown-logical-field');
  if(definition.tables[name])result[mapping.code]={value:value.map(row=>({...row.id?{id:row.id}:{},value:Object.fromEntries(Object.entries(row.value).map(([key,item])=>{const spec=definition.tables[name].fields[key];demand(spec&&mapping.fields[key],'unknown-logical-child');return[mapping.fields[key].code,{value:spec.type==='user'?(item?[{code:item}]:[]):item}];}))}))};
  else {const spec=definition.root[name];demand(spec,'unknown-logical-field');result[mapping.code]={value:spec.type==='user'?(value?[{code:value}]:[]):value};}
 }
 return result;
}
function identityBinding(){const bytes=readFileSync(resolve(workspace,'.kintone-env-steward/environments.yaml'));const cfg=parseYaml(bytes.toString());const env=cfg.environments.find(e=>e.id===cfg.activeEnvironmentId);demand(env?.baseUrl===origin&&env.accessMode==='read-write'&&env.credentialRef?.method==='password'&&env.credentialRef.usernameEnv==='STEWARD_DEV_USERNAME'&&env.credentialRef.passwordEnv==='STEWARD_DEV_PASSWORD','operator-credential-reference-drift');return hash(bytes);}
async function principal(request,username){
 demand(typeof username==='string'&&username.length>0,'runtime-identity-missing');
 const response=await request('GET','/v1/users.json',{'codes[0]':username});
 demand(response.users?.length===1&&response.users[0].code===username&&response.users[0].valid===true,'runtime-identity-unverified');
 return {code:response.users[0].code,roles:['purchase_maker'],credential_username_sha256:hash(username),authority:'trusted-local-development-operator; no browser or approver authority'};
}
async function load(request,command,username,bp){
 const configHash=identityBinding(),actor=await principal(request,username),metadata={};
 for(const [role,id]of [['products','3'],['purchase_orders','4']]){const app=await request('GET','/k/v1/app.json',{id});demand(app.appId===id&&app.spaceId==='3'&&app.threadId==='3','execution-target-drift');metadata[role]=app;}
 const source=decodeInventoryRecord('purchase_orders',(await request('GET','/k/v1/record.json',{app:'4',id:command.source_record_id})).record,bp),products=[];
 demand(source.fields.po_lines.length>=1&&source.fields.po_lines.length<=20,'native-row-limit');
 const ids=[...new Set(source.fields.po_lines.map(row=>row.value.product_id).filter(Boolean))];
 for(const id of ids){demand(/^[a-f0-9-]{36}$/.test(id),'product-identity-invalid');const records=await request('GET','/k/v1/records.json',{app:'3',query:bp.apps.products.fields.product_id.code+' = '+JSON.stringify(id)+' limit 2'});demand(records.records.length===1,'product-reference-missing-or-duplicate');products.push(decodeInventoryRecord('products',records.records[0],bp));}
 demand(identityBinding()===configHash,'configuration-changed-during-read');
 return {configHash,actor,metadata,context:{source,products,po:null,lots:[],existingPosting:null,originalPost:null,originalPayload:null,unresolvedAttempt:existsSync(resolve(workspace,'.kintone-env-steward/inventory-operations',hash(origin+'|4|'+command.source_record_id)+'.lock'))}};
}
function decision(command,loaded,time){return planInventoryAction({action:command.action,sourceRevision:command.source_revision,confirmedAt:time,...command.reason?{reason:command.reason}:{}},{code:loaded.actor.code,roles:loaded.actor.roles},loaded.context);}
export async function main(args){
 const[mode,source,directory,digest]=args;demand(['preview','execute'].includes(mode),'state-mode-invalid');
 const run=resolve(directory);demand(run.startsWith(resolve(workspace,'outputs/kintone-env-steward')+'/'),'state-output-invalid');const request=createRequest(),bp=blueprint();
 if(mode==='preview'){
  const command=read(source);demand(checkCommand(command),'command-invalid');
  const loaded=await load(request,command,process.env.STEWARD_DEV_USERNAME,bp),time=new Date().toISOString().replace(/\.\d{3}Z$/,'Z'),plan=decision(command,loaded,time);
  demand(plan.status==='planned'&&plan.writes.length===1&&plan.writes[0].kind==='update'&&plan.writes[0].role==='purchase_orders','command-refused:'+plan.errors.join(','));
  const preview={schema_version:'0.1',kind:'inventory-local-state-preview',origin,space_id:'3',app_id:'4',created_at:time,implementation:implementation(),blueprint_sha256:hash(readFileSync(blueprintPath)),command,loaded,plan,readiness:'local-operator-po-submit-cancel-only'};
  demand(checkPreview(preview),'preview-invalid');mkdirSync(run);durable(resolve(run,'preview.json'),preview);console.log(json({status:'previewed',sha256:hash(json(preview)),action:command.action,from:plan.audit.from,to:plan.audit.to,writes:1}));return;
 }
 demand(resolve(source)===run,'run-directory-mismatch');
 const bytes=readFileSync(resolve(run,'preview.json')),preview=JSON.parse(bytes);
 demand(checkPreview(preview)&&hash(bytes)===digest&&preview.implementation===implementation()&&preview.blueprint_sha256===hash(readFileSync(blueprintPath)),'preview-drift');
 const age=Date.now()-Date.parse(preview.created_at);demand(age>=0&&age<900000,'preview-expired');
 const loaded=await load(request,preview.command,process.env.STEWARD_DEV_USERNAME,bp);
 demand(same(loaded,preview.loaded)&&same(decision(preview.command,loaded,preview.created_at),preview.plan),'execution-precondition-drift');
 const lockRoot=resolve(workspace,'.kintone-env-steward/inventory-operations');mkdirSync(lockRoot,{recursive:true});
 const lock=resolve(lockRoot,hash(origin+'|4|'+preview.command.source_record_id)+'.lock');
 durable(resolve(run,'execution-claim.json'),{preview:digest});durable(lock,{run,preview:digest,source_revision:preview.command.source_revision});
 const journal=resolve(run,'journal.jsonl');let seq=0;
 const event=value=>{const fd=openSync(journal,'a',0o600);try{writeFileSync(fd,JSON.stringify({seq:++seq,time:new Date().toISOString(),...value})+'\n');fsyncSync(fd);}finally{closeSync(fd);}const d=openSync(run,'r');try{fsyncSync(d);}finally{closeSync(d);}};
 try{
  const write=preview.plan.writes[0],record=encodeInventoryFields(write.role,write.fields,bp),body={requests:[{method:'PUT',api:'/k/v1/record.json',payload:{app:'4',id:write.id,revision:write.revision,record}}]};
  demand(write.id===preview.command.source_record_id&&write.revision===preview.command.source_revision,'write-binding-mismatch');
  const latest=(await request('GET','/k/v1/record.json',{app:'4',id:write.id})).record;
  demand(same(decodeInventoryRecord('purchase_orders',latest,bp),preview.loaded.context.source),'source-changed-after-lock');
  event({event:'frozen-intent',request_sha256:hash(json(body)),source:write.id,revision:write.revision,audit:preview.plan.audit,source_snapshot_sha256:hash(json(preview.loaded.context.source))});
  demand(identityBinding()===preview.loaded.configHash&&hash(process.env.STEWARD_DEV_USERNAME)===preview.loaded.actor.credential_username_sha256,'operator-binding-changed-before-write');
  const response=await request('POST','/k/v1/bulkRequest.json',body);event({event:'result',response});
  const after=decodeInventoryRecord('purchase_orders',(await request('GET','/k/v1/record.json',{app:'4',id:write.id})).record,bp);
  demand(BigInt(after.revision)===BigInt(write.revision)+1n,'verification-revision-mismatch');
  for(const[name,value]of Object.entries(write.fields))demand(same(after.fields[name],value),'verification-value-mismatch');
  for(const[name,value]of Object.entries(preview.loaded.context.source.fields))if(!Object.hasOwn(write.fields,name))demand(same(after.fields[name],value),'verification-unrelated-field-changed');
  durable(resolve(run,'verification.json'),{status:'verified',action:preview.command.action,actor:loaded.actor.code,audit:preview.plan.audit,source_id:write.id,before:preview.loaded.context.source,after,limitations:['Trusted local operator only.','No hosted business identity, approval, posting, reversal or direct-API permissions acceptance.']});event({event:'verified'});
  demand(read(lock).run===run&&read(lock).preview===digest,'lock-ownership-changed');unlinkSync(lock);
  console.log(json({status:'verified',action:preview.command.action,source_id:write.id,state:after.fields.po_state,revision:after.revision}));
 }catch(error){event({event:'stopped',http_status:error.status??null,outcome_unknown:true,source_locked:true});throw error;}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main(process.argv.slice(2)).catch(()=>{console.error('State action stopped. Keep preview, claim, source lock and journal for reconciliation.');process.exitCode=1;});
