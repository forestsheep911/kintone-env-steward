import { readFileSync, writeFileSync, mkdirSync, openSync, fsyncSync, closeSync, appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { parseYaml } from '../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/yaml-lite.mjs';
import Ajv2020 from 'ajv/dist/2020.js';
import { inventoryApps } from './inventory-profile.mjs';

const origin = 'https://ndxlpzp2vhiq.cybozu.com';
const roles = Object.keys(inventoryApps);
const hash = value => createHash('sha256').update(value).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const assert = (value, message) => { if (!value) throw Error(message); };
const workspace = fileURLToPath(new URL('../', import.meta.url));
const schemaPath = fileURLToPath(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/inventory-customization.schema.json', import.meta.url));
const validate = new Ajv2020({strict:true}).compile(read(schemaPath));
const implementation = () => hash(readFileSync(fileURLToPath(import.meta.url)) + readFileSync(schemaPath));
function gate() {
  const config = parseYaml(readFileSync(resolve(workspace, '.kintone-env-steward/environments.yaml'), 'utf8'));
  const env = config.environments.find(e => e.id === config.activeEnvironmentId);
  assert(env?.baseUrl === origin && env.accessMode === 'read-write', 'Development target or access mode changed.');
  assert(env.credentialRef?.method === 'password', 'Password reference required.');
  const user = process.env[env.credentialRef.usernameEnv];
  const password = process.env[env.credentialRef.passwordEnv];
  assert(user && password && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'Runtime credential or TLS missing.');
  return Buffer.from(user + ':' + password).toString('base64');
}
function saveNew(path, data) {
  const fd = openSync(path, 'wx', 0o600);
  try { writeFileSync(fd, typeof data === 'string' ? data : json(data)); fsyncSync(fd); } finally { closeSync(fd); }
  const directory=openSync(dirname(path),'r');try {fsyncSync(directory);}finally{closeSync(directory);}
}
export function customizationBody(value, app, revision) {
  const side = v => Object.fromEntries(['js', 'css'].map(type => [type, v[type].map(f => f.type === 'URL' ? { type: 'URL', url: f.url } : { type: 'FILE', file: { fileKey: f.file.fileKey } })]));
  return { app, scope: value.scope, desktop: side(value.desktop), mobile: side(value.mobile), revision };
}
export function buildAsset(manifest, script, blueprint) {
  assert(manifest.status === 'configuration-verified' && manifest.target.origin === origin && manifest.target.space_id === '3' && manifest.target.thread_id === '3', 'Verified inventory manifest required.');
  assert(manifest.apps.length === 6, 'Six Apps required.');
  const apps = {}, names = {};
  roles.forEach((role, i) => {
    const app = manifest.apps.find(a => a.role === role);
    assert(app && app.app_id === String(i + 3) && app.phase === 'verified', 'App role or ID mismatch.');
    apps[role] = app.app_id; names[role] = app.name.replace(/^\[[^\]]+\]\s*Steward · /, '');
  });
  assert(blueprint?.apps && roles.every(role=>blueprint.apps[role]),'Bound blueprint required.');
  const fieldCodes = Object.fromEntries(roles.map(role=>[role,{root:Object.fromEntries(Object.keys(inventoryApps[role].root).map(key=>[key,blueprint.apps[role].fields[key].code])),tables:Object.fromEntries(Object.entries(inventoryApps[role].tables).map(([table,spec])=>[table,{code:blueprint.apps[role].fields[table].code,fields:Object.fromEntries(Object.keys(spec.fields).map(key=>[key,blueprint.apps[role].fields[table].fields[key].code]))}]))}]));
  return 'window.StewardInventoryConfig = ' + JSON.stringify({ origin, apps, names, profile: inventoryApps, fieldCodes }) + ';\n' + script;
}
export function createRequest(fetcher = fetch, sleep = ms => new Promise(r => setTimeout(r, ms))) {
  let last = 0;
  return async (method, path, body, binary = false) => {
    const authorization = gate();
    const wait = Math.max(0, 1000 - (Date.now() - last));
    if (wait) await sleep(wait);
    const url = new URL(path, origin);
    if (method === 'GET' && body) for (const [key, value] of Object.entries(body)) url.searchParams.set(key, value);
    const multipart = body instanceof FormData;
    last = Date.now();
    const response = await fetcher(url, { method, redirect: 'error', signal: AbortSignal.timeout(30000), headers: { 'X-Cybozu-Authorization': authorization, ...(method !== 'GET' && !multipart ? {'Content-Type':'application/json'} : {}) }, ...(method === 'GET' ? {} : {body: multipart ? body : JSON.stringify(body)}) });
    if (!response.ok) { const error = Error('http-rejected'); error.status = response.status; throw error; }
    const bytes = Buffer.from(await response.arrayBuffer());
    assert(bytes.length <= 2097152, 'Response too large.');
    return binary ? bytes : JSON.parse(bytes.toString());
  };
}
export async function equivalentCustomizations(live,draft,download) {
  const withoutKeys=value=>JSON.parse(JSON.stringify(value,(key,item)=>key==='fileKey'?undefined:item));
  if(!isDeepStrictEqual(withoutKeys(live),withoutKeys(draft))) return false;
  for(const side of ['desktop','mobile']) for(const kind of ['js','css']) for(let i=0;i<live[side][kind].length;i++) {
    const a=live[side][kind][i],b=draft[side][kind][i];
    if(a.type==='FILE' && a.file.fileKey!==b.file.fileKey && hash(await download(a.file.fileKey))!==hash(await download(b.file.fileKey))) return false;
  }
  return true;
}
async function observe(request, app) {
  const metadata = await request('GET', '/k/v1/app.json', {id:app});
  assert(metadata.appId === app && metadata.spaceId === '3' && metadata.threadId === '3', 'App ownership changed.');
  const live = await request('GET', '/k/v1/app/customize.json', {app});
  const draft = await request('GET', '/k/v1/preview/app/customize.json', {app});
  assert(await equivalentCustomizations(live,draft,async key=>request('GET','/k/v1/file.json',{fileKey:key},true)), 'Unpublished settings exist; refuse deployment.');
  return {metadata, customize:live};
}
async function deployed(request, app) {
  for (let n = 0; n < 60; n++) {
    const status = await request('GET', '/k/v1/preview/app/deploy.json', {'apps[0]':app});
    if (status.apps[0]?.status === 'SUCCESS') return;
    assert(status.apps[0]?.status === 'PROCESSING', 'App deployment failed.');
    await new Promise(r=>setTimeout(r,1000));
  }
  throw Error('Deployment not finished; stop and reconcile.');
}
export async function main(args) {
  const [mode, source, output, expected] = args;
  assert(['preview','update-preview','continuation-preview','execute','restore-preview','restore'].includes(mode), 'Expected preview, execute or restore.');
  assert(output && resolve(output).startsWith(resolve(workspace,'outputs/kintone-env-steward') + '/'), 'Output must be inside project outputs.');
  const request = createRequest();
  gate();
  if (mode === 'preview') {
    const manifest = read(source);
    assert(hash(readFileSync(expected))===read(resolve(dirname(source),'preview.json')).sources.blueprint,'Blueprint binding mismatch.');
    const js = buildAsset(manifest, readFileSync(resolve(workspace,'customizations/inventory/inventory.js'),'utf8'),read(expected));
    const css = readFileSync(resolve(workspace,'customizations/inventory/inventory.css'),'utf8');
    mkdirSync(output, {recursive:false});
    saveNew(resolve(output,'workbench.js'),js); saveNew(resolve(output,'workbench.css'),css);
    const baseline = [];
    for (const app of manifest.apps) {
      const before = await observe(request, app.app_id);
      assert(before.metadata.name === app.name, 'App name drift.');
      assert(['desktop','mobile'].every(side=>['js','css'].every(kind=>before.customize[side][kind].length === 0)), 'Existing customization requires separate merge plan.');
      baseline.push({role:app.role,app:app.app_id,before});
    }
    const preview = {schema_version:'0.1',kind:'inventory-customization-preview',created_at:new Date().toISOString(),origin,space:'3',implementation:implementation(),assets:{js:hash(js),css:hash(css)},baseline,actions:'upload two files, apply desktop customization, deploy, download and verify; repeat for six Apps',business_execution:'NOT IMPLEMENTED'};
    assert(validate(preview), 'Invalid preview contract.');
    saveNew(resolve(output,'preview.json'),preview);
    console.log(json({status:'previewed',sha256:hash(json(preview)),apps:6,writes:24})); return;
  }
  if(mode==='update-preview') {
    const previous=resolve(source),oldBytes=readFileSync(resolve(previous,'preview.json')),old=JSON.parse(oldBytes),result=read(resolve(previous,'result.json'));
    assert(validate(old) && result.status==='verified' && result.apps.length===6,'Verified previous customization required.');
    const manifest=read(expected),blueprint=read(args[4]);
    assert(hash(readFileSync(args[4]))===read(resolve(dirname(expected),'preview.json')).sources.blueprint,'Blueprint binding mismatch.');
    const js=buildAsset(manifest,readFileSync(resolve(workspace,'customizations/inventory/inventory.js'),'utf8'),blueprint),css=readFileSync(resolve(workspace,'customizations/inventory/inventory.css'),'utf8');
    assert(blueprint.apps && roles.every(role=>blueprint.apps[role]),'Complete blueprint required.');
    const baseline=[];
    for(const item of old.baseline) {
      const before=await observe(request,item.app),prior=result.apps.find(a=>a.app===item.app);
      assert(prior && isDeepStrictEqual(before,prior.after),'Existing customization changed.');
      for(const kind of ['js','css']) {assert(before.customize.desktop[kind].length===1,'Prior file count mismatch.');const bytes=await request('GET','/k/v1/file.json',{fileKey:before.customize.desktop[kind][0].file.fileKey},true);assert(hash(bytes)===old.assets[kind],'Prior file content changed.');}
      baseline.push({role:item.role,app:item.app,before});
    }
    mkdirSync(output,{recursive:false});saveNew(resolve(output,'workbench.js'),js);saveNew(resolve(output,'workbench.css'),css);
    const preview={...old,created_at:new Date().toISOString(),implementation:implementation(),assets:{js:hash(js),css:hash(css)},baseline};
    delete preview.predecessor;
    assert(validate(preview),'Invalid update contract.');saveNew(resolve(output,'preview.json'),preview);
    console.log(json({status:'previewed',sha256:hash(json(preview)),apps:6,writes:24}));return;
  }
  if(mode==='continuation-preview') {
    const previous=resolve(source),oldBytes=readFileSync(resolve(previous,'preview.json')),old=JSON.parse(oldBytes);
    assert(validate(old) && old.origin===origin,'Invalid predecessor.');
    assert(!old.predecessor && old.baseline.every(a=>!a.reused),'Only the first published-product stop is supported.');
    const events=readFileSync(resolve(previous,'journal.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    assert(events.length===9 && events[8].event==='stopped' && events.slice(0,8).every((e,i)=>e.app==='3' && e.event===(i%2?'result':'intent')),'Unsupported predecessor stop.');
    assert(events.filter(e=>e.event==='intent').map(e=>e.path).join(',')==='/k/v1/file.json,/k/v1/file.json,/k/v1/preview/app/customize.json,/k/v1/preview/app/deploy.json','Unsupported predecessor writes.');
    assert(read(resolve(previous,'execution-claim.json')).preview===hash(oldBytes),'Predecessor claim mismatch.');
    assert(events[8].category==='unverified-stop' && !events[8].http_status,'Unsupported stop category.');
    for(const [kind,index,type] of [['js',0,'text/javascript'],['css',2,'text/css']]) assert(events[index].method==='POST' && events[index].request_sha256===hash(JSON.stringify([{name:'file',filename:'steward-workbench.'+kind,type,sha256:old.assets[kind]}])),'Predecessor multipart mismatch.');
    const readback=read(resolve(previous,'stopped-readback.json'));
    assert(readback.metadata.appId==='3' && readback.live.revision==='5' && readback.draft.revision==='5' && old.baseline[0].app==='3' && old.baseline[0].before.customize.revision==='4','Unsupported predecessor revisions.');
    for(let i=0;i<8;i+=2) assert(events[i].method===events[i+1].method && events[i].path===events[i+1].path,'Predecessor pair mismatch.');
    const desktop={};
    for(const [kind,index] of [['js',0],['css',2]]) {const key=events[index+1].response.fileKey;assert(typeof key==='string' && key.length>0,'Missing predecessor upload key.');desktop[kind]=[{type:'FILE',file:{fileKey:key}}];}
    assert(events[4].method==='PUT' && events[4].request_sha256===hash(json({app:'3',revision:'4',scope:'ALL',desktop})) && events[5].response.revision==='5','Predecessor customization result mismatch.');
    assert(events[6].method==='POST' && events[6].request_sha256===hash(json({apps:[{app:'3',revision:'5'}]})),'Predecessor deploy binding mismatch.');

    const js=readFileSync(resolve(previous,'workbench.js')),css=readFileSync(resolve(previous,'workbench.css'));
    assert(hash(js)===old.assets.js && hash(css)===old.assets.css,'Predecessor assets changed.');
    const baseline=[];
    for(const app of old.baseline) {
      const current=await observe(request,app.app);
      if(app.app==='3') {
        assert(current.customize.revision==='5' && current.customize.scope==='ALL' && isDeepStrictEqual(current.customize.mobile,app.before.customize.mobile),'Reused customization scope mismatch.');
        assert(current.metadata.name===app.before.metadata.name,'Reused App name changed.');
        for(const kind of ['js','css']) { assert(current.customize.desktop[kind].length===1,'Reused file count mismatch.');const bytes=await request('GET','/k/v1/file.json',{fileKey:current.customize.desktop[kind][0].file.fileKey},true);assert(hash(bytes)===old.assets[kind],'Reused file bytes changed.'); }
        baseline.push({...app,before:current,restore_before:app.before,reused:true});
      } else {assert(isDeepStrictEqual(current,app.before),'Remaining App changed.');baseline.push(app);}
    }
    mkdirSync(output,{recursive:false});saveNew(resolve(output,'workbench.js'),js.toString());saveNew(resolve(output,'workbench.css'),css.toString());
    const predecessor={directory:previous,preview:hash(oldBytes),journal:hash(readFileSync(resolve(previous,'journal.jsonl'))),claim:hash(readFileSync(resolve(previous,'execution-claim.json'))),readback:hash(readFileSync(resolve(previous,'stopped-readback.json')))};
    const preview={...old,created_at:new Date().toISOString(),implementation:implementation(),baseline,predecessor};
    assert(validate(preview),'Invalid continuation contract.');saveNew(resolve(output,'preview.json'),preview);
    console.log(json({status:'previewed',sha256:hash(json(preview)),apps:6,reused:['3'],writes:20}));return;
  }
  const run = resolve(source);
  assert(run === resolve(output), 'Run path mismatch.');
  const previewBytes = readFileSync(resolve(run,'preview.json'));
  const preview = JSON.parse(previewBytes);
  assert(validate(preview), 'Invalid preview contract.');
  assert(preview.implementation === implementation() && preview.origin === origin, 'Preview implementation mismatch.');
  if (mode !== 'restore') assert(hash(previewBytes) === expected, 'Preview digest mismatch.');
  assert(preview.baseline.length === 6 && roles.every((role,i)=>preview.baseline.some(a=>a.role === role && a.app === String(i+3))), 'Preview App scope mismatch.');
  if (mode === 'execute') { const age = Date.now()-Date.parse(preview.created_at); assert(age >= 0 && age <= 900000, 'Preview expired.'); }
  const assets = Object.fromEntries(['js','css'].map(kind=>[kind,readFileSync(resolve(run,'workbench.'+kind))]));
  assert(['js','css'].every(k=>hash(assets[k]) === preview.assets[k]), 'Asset drift.');
  if (mode === 'restore-preview') {
    const result=read(resolve(run,'result.json'));assert(result.status==='verified','Verified deployment required.');
    const states=[];
    for(const app of result.apps) { const current=await observe(request,app.app);assert(isDeepStrictEqual(current,app.after),'Restore target drift.');states.push({app:app.app,current}); }
    const restore={kind:'inventory-customization-restore-preview',created_at:new Date().toISOString(),preview_sha256:hash(previewBytes),implementation:implementation(),states};
    saveNew(resolve(run,'restore-preview.json'),restore);console.log(json({status:'restore-previewed',sha256:hash(json(restore))}));return;
  }
  if (mode === 'execute') {
    if(preview.predecessor){const prior=preview.predecessor;for(const [file,key] of [['preview.json','preview'],['journal.jsonl','journal'],['execution-claim.json','claim'],['stopped-readback.json','readback']])assert(hash(readFileSync(resolve(prior.directory,file)))===prior[key],'Predecessor changed.');saveNew(resolve(prior.directory,'continuation-claim.json'),{preview:expected,time:new Date().toISOString()});}
    for (const app of preview.baseline) assert(isDeepStrictEqual(await observe(request,app.app),app.before), 'Precondition drift.');
    saveNew(resolve(run,'execution-claim.json'),{preview:expected,time:new Date().toISOString()});
  } else {
    const restoreBytes=readFileSync(resolve(run,'restore-preview.json'));const restore=JSON.parse(restoreBytes);
    assert(hash(restoreBytes)===expected && restore.preview_sha256===hash(previewBytes) && restore.implementation===implementation(),'Restore preview mismatch.');
    const age=Date.now()-Date.parse(restore.created_at);assert(age>=0 && age<=900000,'Restore preview expired.');
    assert(read(resolve(run,'result.json')).status === 'verified','Restore requires fully verified deployment; partial stop needs separate reconciliation.');
    for(const app of restore.states) assert(isDeepStrictEqual(await observe(request,app.app),app.current),'Restore precondition drift.');
    saveNew(resolve(run,'restore-claim.json'),{preview:expected,time:new Date().toISOString()});
  }
  const journal = resolve(run, mode === 'execute' ? 'journal.jsonl' : 'restore-journal.jsonl');
  const event = value => { const fd=openSync(journal,'a',0o600); try {appendFileSync(fd,JSON.stringify({...value,time:new Date().toISOString()})+'\n');fsyncSync(fd);}finally{closeSync(fd);} const dir=openSync(dirname(journal),'r');try{fsyncSync(dir);}finally{closeSync(dir);} };
  const mutate = async (app,method,path,body) => {
    const request_sha256 = body instanceof FormData ? hash(JSON.stringify(await Promise.all([...body.entries()].map(async ([name,file])=>({name,filename:file.name,type:file.type,sha256:hash(Buffer.from(await file.arrayBuffer()))}))))) : hash(json(body));
    event({event:'intent',app,method,path,request_sha256,revision:body?.revision ?? null});
    const response = await request(method,path,body);
    event({event:'result',app,method,path,response});return response;
  };
  const results=[];
  try {
  for (const app of preview.baseline) {
    let before = await observe(request,app.app);
    let body;
    if(mode==='execute' && app.reused){assert(isDeepStrictEqual(before,app.before),'Reused App drift.');saveNew(resolve(run,`execute-${app.app}.json`),{app:app.app,after:before});results.push({app:app.app,role:app.role,after:before});continue;}
    if (mode === 'execute') {
      assert(isDeepStrictEqual(before,app.before),'App drift before upload.');
      const attached={};
      for (const kind of ['js','css']) {
        const data = new FormData();data.append('file',new Blob([assets[kind]],{type:kind==='js'?'text/javascript':'text/css'}),'steward-workbench.'+kind);
        attached[kind]=[{type:'FILE',file:{fileKey:(await mutate(app.app,'POST','/k/v1/file.json',data)).fileKey}}];
      }
      before = await observe(request,app.app);
      assert(isDeepStrictEqual(before,app.before),'App drift after upload.');
      body={app:app.app,revision:before.customize.revision,scope:'ALL',desktop:attached};
    } else {
      const prior=read(resolve(run,'result.json')).apps.find(a=>a.app===app.app);
      assert(isDeepStrictEqual(before,prior.after),'Live customization changed since deployment.');
      body=customizationBody((app.restore_before ?? app.before).customize,app.app,before.customize.revision);
    }
    const applied=await mutate(app.app,'PUT','/k/v1/preview/app/customize.json',body);
    await mutate(app.app,'POST','/k/v1/preview/app/deploy.json',{apps:[{app:app.app,revision:applied.revision}]});
    await deployed(request,app.app);
    const after=await observe(request,app.app);
    if(mode==='execute') {
      assert(after.customize.scope==='ALL' && isDeepStrictEqual(after.customize.mobile,app.before.customize.mobile),'Customization scope mismatch.');
      for(const kind of ['js','css']) {
        assert(after.customize.desktop[kind].length===1,'Uploaded file count mismatch.');
        const bytes=await request('GET','/k/v1/file.json',{fileKey:after.customize.desktop[kind][0].file.fileKey},true);
        assert(hash(bytes)===preview.assets[kind],'Downloaded asset mismatch.');
      }
    } else assert(isDeepStrictEqual(customizationBody(after.customize,app.app,'0'),customizationBody((app.restore_before ?? app.before).customize,app.app,'0')),'Restore mismatch.');
    saveNew(resolve(run,`${mode}-${app.app}.json`),{app:app.app,after});results.push({app:app.app,role:app.role,after});
  }
  } catch(error) { event({event:'stopped',category:error.status?'http-rejected':'unverified-stop',...(error.status?{http_status:error.status}:{}),outcome_unknown:!error.status || error.status>=500});throw error; }
  saveNew(resolve(run,mode==='execute'?'result.json':'restore-result.json'),{status:'verified',apps:results,business_execution:'NOT IMPLEMENTED'});
  console.log(json({status:'verified',mode,apps:results.map(a=>a.app),business_execution:'NOT IMPLEMENTED'}));
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch(()=>{console.error('Customization stopped. Preserve preview, claim and journal; reconcile before any retry.');process.exitCode=1;});
