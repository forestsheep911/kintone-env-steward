import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {RFQ_ENTRY_CONFIGURATION} from '../tools/rfq-entry/configuration.mjs';
import {digest} from '../tools/source-business/pure.mjs';
import {expectedDefinition,verifyExpectedSettings,settingsIdentity} from '../tools/rfq-collaboration-v3/configuration.mjs';
import {createReadonlyTransport} from '../tools/rfq-collaboration-v3/readonly-transport.mjs';
import {createTransport} from '../tools/source-business/transport.mjs';
const json=v=>new Response(JSON.stringify(v),{status:200});
function settings(){const bytes=readFileSync(new URL('../customizations/rfq-entry/entry.js',import.meta.url));const raw={fields:{properties:RFQ_ENTRY_CONFIGURATION.properties,revision:'1'},layout:{layout:[...RFQ_ENTRY_CONFIGURATION.layout,{type:'ROW',fields:[{code:'Created_by',type:'CREATOR'}]}],revision:'1'},appPermissions:{rights:[],revision:'1'},recordPermissions:{rights:[],revision:'1'},fieldPermissions:{rights:[],revision:'1'},customize:{scope:'ALL',revision:'1'},files:[{surface:'desktop',type:'js',name:'acceptance.js',sha256:'a'.repeat(64),size:5},{surface:'desktop',type:'js',name:'entry.js',sha256:digest(bytes),size:bytes.length}]};return {live:structuredClone(raw),draft:structuredClone(raw)};}
test('migration defines exactly additive optional reason, action, final layout row and replacement UI',()=>{
 const old=settings();for(const raw of [old.live,old.draft]){raw.fields.properties.action.options=Object.fromEntries(['rfq.dispatch','rfq.create','quote.feedback'].map(k=>[k,raw.fields.properties.action.options[k]]));Object.assign(raw.fields.properties.title,{noLabel:false,minLength:'',expression:'',hideExpression:false,defaultValue:''});}const expected=expectedDefinition(old);assert.equal(expected.fields.properties.amendment_reason.required,false);assert.equal(expected.fields.properties.amendment_reason.maxLength,'255');assert.equal(expected.layout.at(-1).fields[0].code,'amendment_reason');assert.equal(expected.layout.at(-2).fields[0].code,'Created_by');assert.deepEqual(expected.customize.files[0],old.live.files[0]);
 const evolved=structuredClone(old);for(const raw of [evolved.live,evolved.draft]){raw.fields={...expected.fields,revision:'2'};raw.layout={layout:expected.layout,revision:'2'};raw.files=expected.customize.files;for(const k of ['appPermissions','recordPermissions','fieldPermissions','customize'])raw[k].revision='2';}assert.equal(verifyExpectedSettings(evolved,expected),true);
 for(const mutate of [x=>x.live.fields.properties.title.label='Other',x=>x.draft.layout.layout.pop(),x=>x.live.files[0].sha256='b'.repeat(64),x=>x.live.fieldPermissions.rights.push({code:'amendment_reason',entities:[]})]){const clone=structuredClone(evolved);mutate(clone);assert.throws(()=>verifyExpectedSettings(clone,expected));}
 const pending=structuredClone(old);pending.draft.fields.properties.title.label='Changed';assert.throws(()=>expectedDefinition(pending),e=>e.code==='unrelated-pending-settings');
});
test('read-only settings transport binds origin/app/file keys and shares persisted rate clock and 429 block',async t=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'rfq-readonly-')));t.after(()=>rmSync(root,{recursive:true,force:true}));let epoch=10000;const calls=[],clock={now:()=>epoch,sleep:async ms=>{epoch+=ms;}},args={origin:'https://synthetic.cybozu.com',username:'admin',password:'test-secret',stateRoot:root,clock};
 const read=createReadonlyTransport({...args,appId:'99',fetcher:async(u,o)=>{calls.push({url:new URL(u),options:o,time:epoch});if(new URL(u).pathname.endsWith('customize.json'))return json({scope:'ALL',desktop:{js:[{type:'FILE',file:{name:'entry.js',fileKey:'bound'}}],css:[]},mobile:{js:[],css:[]},revision:'1'});return new Response('hello');}});
 await assert.rejects(read('file',{fileKey:'unbound'}),e=>e.code==='unbound-customization-file');await assert.rejects(read('fields',{app:'100'}),e=>e.code==='readonly-app-mismatch');await assert.rejects(read('bulk',{requests:[]}),e=>e.code==='unsupported-readonly-endpoint');await read('customize',{app:'99'});const file=await read('file',{fileKey:'bound'});assert.equal(file.sha256,digest(Buffer.from('hello')));
 const normal=createTransport({...args,fetcher:async(u,o)=>{calls.push({url:new URL(u),options:o,time:epoch});return json({users:[]});}});await normal('users',{codes:['admin']});assert.deepEqual(calls.map(c=>c.time),[10000,11000,12000]);assert.ok(calls.every(c=>c.options.method==='GET'&&c.options.redirect==='error'));
 const limited=createReadonlyTransport({...args,appId:'99',fetcher:async()=>new Response('{}',{status:429,headers:{'Retry-After':'60'}})});await assert.rejects(limited('fields',{app:'99'}),e=>e.code==='rate-limited');await assert.rejects(normal('users',{codes:['admin']}),e=>e.code==='rate-limit-blocked');
});
test('schema action catalog, domain and native UI agree on supported actions',async()=>{
 const schema=JSON.parse(readFileSync(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/rfq-collaboration-v3-evidence.schema.json',import.meta.url))),{definition}=await import('../tools/rfq-collaboration-v3/domain.mjs'),ui=readFileSync(new URL('../customizations/rfq-collaboration-v3/entry.js',import.meta.url),'utf8');
 const actions=schema.$defs.command.properties.payload.properties.action.enum;
 assert.deepEqual(actions,['rfq.create',...definition.actions.map(a=>a.id)]);const declaration=ui.match(/const actions = (.*);/)[1];assert.deepEqual([...declaration.matchAll(/\['([^']+)',/g)].map(m=>m[1]),actions);
 const expected=expectedDefinition(settings());assert.deepEqual(Object.values(expected.fields.properties.action.options).sort((a,b)=>Number(a.index)-Number(b.index)).map(o=>o.label),actions);
});
