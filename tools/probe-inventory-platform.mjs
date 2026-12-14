import {readFileSync,writeFileSync,mkdirSync,openSync,closeSync,fsyncSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import Ajv2020 from 'ajv/dist/2020.js';
import {createRequest} from './deploy-inventory-customization.mjs';
const origin='https://ndxlpzp2vhiq.cybozu.com';
const workspace=fileURLToPath(new URL('../',import.meta.url));
const hash=b=>createHash('sha256').update(b).digest('hex');
const json=v=>JSON.stringify(v,null,2)+'\n';
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const demand=(condition,code)=>{if(!condition)throw Error(code);};
const schemaPath=fileURLToPath(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/inventory-platform-probe.schema.json',import.meta.url));
const validate=new Ajv2020({strict:true}).compile(read(schemaPath));
const implementation=()=>hash(readFileSync(fileURLToPath(import.meta.url))+readFileSync(new URL('./deploy-inventory-customization.mjs',import.meta.url))+readFileSync(schemaPath));
function durable(path,data){const fd=openSync(path,'wx',0o600);try{writeFileSync(fd,typeof data==='string'?data:json(data));fsyncSync(fd);}finally{closeSync(fd);}const dir=openSync(dirname(path),'r');try{fsyncSync(dir);}finally{closeSync(dir);}}
const field=v=>({value:v});
export function syntheticProbeRecords(label,maker,uuids){
 demand(/^[a-f0-9]{12}$/.test(label)&&typeof maker==='string'&&maker.length>0&&uuids.length===4&&uuids.every(id=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))&&new Set(uuids).size===4,'probe-input-invalid');
 const product=(suffix,id)=>({app:'3',record:{product_id:field(id),product_code:field('ST-PRIMITIVE-'+label+'-'+suffix),product_name:field('平台原语验证 '+suffix),base_unit:field('件'),product_state:field('active'),note:field('primitive:'+label+':initial')}});
 return [product('A',uuids[0]),product('B',uuids[1]),{app:'4',record:{po_id:field(uuids[2]),po_no:field('PO-PRIMITIVE-'+label),supplier_label:field('primitive:'+label+':initial'),maker:field([{code:maker}]),po_state:field('draft'),po_lines:field([{value:{po_lines_line_id:field(uuids[3]),po_lines_net_received_qty:field('0'),po_lines_remaining_qty:field('0')}}])}}];
}
export function validateProbeRecords(records){
 try{demand(Array.isArray(records)&&records.length===3,'probe-record-count');const label=/^ST-PRIMITIVE-([a-f0-9]{12})-A$/.exec(records[0].record.product_code.value)?.[1];
 const maker=records[2].record.maker.value[0].code,ids=[records[0].record.product_id.value,records[1].record.product_id.value,records[2].record.po_id.value,records[2].record.po_lines.value[0].value.po_lines_line_id.value];
 demand(same(records,syntheticProbeRecords(label,maker,ids)),'probe-record-shape');return true;}catch{return false;}
}
const update=(app,id,revision,code,value)=>({method:'PUT',api:'/k/v1/record.json',payload:{app,id,revision,record:{[code]:field(value)}}});
export function failingBulk(position,bindings,duplicate){
 demand([0,1,2].includes(position)&&bindings.length===2&&bindings[0].app==='3'&&bindings[1].app==='4','probe-binding-invalid');
 const requests=bindings.map((b,i)=>update(b.app,b.id,b.revision,i===0?'note':'supplier_label','must-rollback'));
 requests.splice(position,0,{method:'POST',api:'/k/v1/record.json',payload:duplicate});
 return {requests};
}
async function observe(request){const result=[];for(const app of ['3','4']){const metadata=await request('GET','/k/v1/app.json',{id:app});demand(metadata.appId===app&&metadata.spaceId==='3'&&metadata.threadId==='3','probe-target-mismatch');const fields=await request('GET','/k/v1/app/form/fields.json',{app});const draft=await request('GET','/k/v1/preview/app/form/fields.json',{app});demand(same(fields,draft),'probe-unpublished-settings');result.push({app,metadata,fields});}demand(result[0].fields.properties.product_code.unique===true&&result[0].fields.properties.product_id.unique===true,'probe-unique-config-missing');return result;}
export async function runPrimitiveChecks(request,records,bindings,evidence){
 demand(validateProbeRecords(records)&&Array.isArray(bindings)&&bindings.length===3&&bindings.every((b,i)=>b.app===records[i].app&&/^[1-9][0-9]*$/.test(b.id)&&b.id!=='1')&&new Set(bindings.map(b=>b.app+':'+b.id)).size===3,'probe-binding-invalid');
 const readRecord=async b=>(await request('GET','/k/v1/record.json',{app:b.app,id:b.id})).record;
 const state=async b=>{const r=await readRecord(b);return {revision:r.$revision.value,value:r[b.app==='3'?'note':'supplier_label'].value};};
 const states=async()=>{const result=[];for(const item of active)result.push(await state(item));return result;};
 const duplicate=structuredClone(records[0]);duplicate.record.product_id.value=randomUUID();
 const reject=async body=>{try{await request('POST','/k/v1/bulkRequest.json',body);}catch(error){demand(error.status===400||error.status===409,'probe-unexpected-failure');return error.status;}throw Error('probe-expected-rejection-not-observed');};
 const active=[bindings[0],bindings[2]];
 for(let i=0;i<bindings.length;i++){const native=await readRecord(bindings[i]);for(const key of i<2?['product_id','product_code']:['po_id','po_no'])demand(native[key].value===records[i].record[key].value,'probe-record-identity-mismatch');}
 const before=await states();
 demand(before.every(s=>s.revision==='1'),'probe-initial-revision-mismatch');
 await request('POST','/k/v1/bulkRequest.json',{requests:active.map((b,i)=>update(b.app,b.id,'1',i===0?'note':'supplier_label','success'))});
 const successful=await states();demand(successful.every(s=>s.revision==='2'&&s.value==='success'),'probe-success-not-persisted');
 evidence.push({test:'cross-app-success',status:'passed',after:successful});
 const bound=active.map(b=>({...b,revision:'2'}));
 for(const position of [0,1,2]){const status=await reject(failingBulk(position,bound,duplicate));const after=await states();demand(same(after,successful),'probe-partial-write-detected');evidence.push({test:'rollback-'+['first','middle','last'][position],status:'passed',http_status:status,after});}
 let duplicateStatus;try{await request('POST','/k/v1/record.json',duplicate);}catch(error){demand(error.status===400||error.status===409,'probe-unexpected-unique-failure');duplicateStatus=error.status;}
 demand(duplicateStatus,'probe-duplicate-accepted');
 const matching=await request('GET','/k/v1/records.json',{app:'3',query:'product_code = '+JSON.stringify(records[0].record.product_code.value)+' limit 2'});
 demand(matching.records.length===1&&matching.records[0].$id.value===bindings[0].id,'probe-duplicate-persisted');evidence.push({test:'unique-text-reject',status:'passed',http_status:duplicateStatus});
 const first=update('3',bindings[0].id,'2','note','same-revision-first');await request(first.method,first.api,first.payload);
 let staleStatus;try{const second=update('3',bindings[0].id,'2','note','same-revision-second');await request(second.method,second.api,second.payload);}catch(error){demand(error.status===400||error.status===409,'probe-unexpected-revision-failure');staleStatus=error.status;}
 demand(staleStatus,'probe-stale-revision-accepted');const after=await state(bindings[0]);demand(after.revision==='3'&&after.value==='same-revision-first','probe-stale-write-persisted');evidence.push({test:'same-read-revision-conflict',status:'passed',http_status:staleStatus,after});
 return evidence;
}
export async function main(args){
 const [mode,directory,digest]=args;demand(['preview','execute'].includes(mode),'probe-mode-invalid');
 const run=resolve(directory);demand(run.startsWith(resolve(workspace,'outputs/kintone-env-steward')+'/'),'probe-output-invalid');
 const request=createRequest();
 if(mode==='preview'){
  const observations=await observe(request);const sample=await request('GET','/k/v1/record.json',{app:'4',id:'1'});const maker=sample.record.maker.value[0]?.code;demand(maker,'probe-maker-reference-missing');
  const label=randomUUID().replaceAll('-','').slice(0,12);const records=syntheticProbeRecords(label,maker,[randomUUID(),randomUUID(),randomUUID(),randomUUID()]);
  const preview={schema_version:'0.1',kind:'inventory-platform-probe',origin,space_id:'3',created_at:new Date().toISOString(),implementation:implementation(),observations,records,tests:['cross-app-success','rollback-first','rollback-middle','rollback-last','unique-text-reject','same-read-revision-conflict'],recovery:'retain-three-marked-synthetic-records; preserve-original-records; no-automatic-retry',business_execution:'NOT IMPLEMENTED'};
  demand(validate(preview)&&validateProbeRecords(preview.records),'probe-preview-schema');mkdirSync(run);durable(resolve(run,'preview.json'),preview);console.log(json({status:'previewed',sha256:hash(json(preview)),creates:3,target_apps:['3','4'],request_estimate:{minimum:40,maximum:45},record_writes:'three creates, one successful bulk, three rejected bulks, one rejected duplicate, two competing revisions'}));return;
 }
 const bytes=readFileSync(resolve(run,'preview.json')),preview=JSON.parse(bytes);demand(validate(preview)&&validateProbeRecords(preview.records)&&hash(bytes)===digest&&preview.implementation===implementation(),'probe-preview-mismatch');
 const age=Date.now()-Date.parse(preview.created_at);demand(age>=0&&age<900000,'probe-preview-expired');demand(same(await observe(request),preview.observations),'probe-config-drift');
 durable(resolve(run,'claim.json'),{preview:digest,time:new Date().toISOString()});
 const journal=resolve(run,'journal.jsonl');let seq=0;
 const event=value=>{const fd=openSync(journal,'a',0o600);try{writeFileSync(fd,JSON.stringify({seq:++seq,time:new Date().toISOString(),...value})+'\n');fsyncSync(fd);}finally{closeSync(fd);}const dir=openSync(run,'r');try{fsyncSync(dir);}finally{closeSync(dir);}};
 const logged=async(method,path,body)=>{if(method==='GET')return request(method,path,body);event({event:'intent',method,path,request_sha256:hash(json(body)),apps:body.requests?body.requests.map(r=>r.payload.app):[body.app]});try{const response=await request(method,path,body);event({event:'result',method,path,response});return response;}catch(error){event({event:'failure',method,path,http_status:error.status??null,outcome_unknown:!error.status||error.status>=500});throw error;}};
 const bindings=[],evidence=[];
 try{
  for(const record of preview.records){const response=await logged('POST','/k/v1/record.json',record);demand(/^\d+$/.test(response.id)&&response.revision==='1','probe-create-response-invalid');const binding={app:record.app,id:response.id};bindings.push(binding);durable(resolve(run,'created-'+bindings.length+'.json'),binding);}
  await runPrimitiveChecks(logged,preview.records,bindings,evidence);
  durable(resolve(run,'verification.json'),{status:'verified',captured_at:new Date().toISOString(),bindings,tests:evidence,business_execution:'NOT IMPLEMENTED',limitations:['Unique text tested on product_code, not business operation_key.','Competing writes use same pre-read revision sequentially, not simultaneous network traffic.','No approval, posting, reversal or permissions acceptance.']});
  console.log(json({status:'verified',tests:evidence.map(e=>e.test),retained_synthetic_records:bindings,business_execution:'NOT IMPLEMENTED'}));
 }catch(error){event({event:'stopped',completed_tests:evidence.map(e=>e.test),created:bindings,outcome_unknown:!error.status||error.status>=500});throw error;}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main(process.argv.slice(2)).catch(()=>{console.error('Platform probe stopped. Preserve claim and journal, inspect before any new mutation.');process.exitCode=1;});
