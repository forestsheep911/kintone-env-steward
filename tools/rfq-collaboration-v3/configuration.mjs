import { readFileSync } from 'node:fs';
import { canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { compareSubsystemFields, normalizeSubsystemLayout } from '../subsystem-configuration.mjs';
import { customizationPath } from './source.mjs';
const same=(a,b)=>canonical(a)===canonical(b);
export const reasonField={type:'SINGLE_LINE_TEXT',code:'amendment_reason',label:'更正原因',required:false,unique:false,maxLength:'255'};
export const reasonRow={type:'ROW',fields:[{code:'amendment_reason',type:'SINGLE_LINE_TEXT'}]};
const noRevision=value=>Object.fromEntries(Object.entries(value).filter(([k])=>k!=='revision'));
export async function observeSettings(client,app) {
  const result={};
  for(const [state,prefix]of [['live',''],['draft','preview']]){
    const raw={};
    for(const name of ['fields','layout','appPermissions','recordPermissions','fieldPermissions','customize'])raw[name]=await client(prefix?prefix+name[0].toUpperCase()+name.slice(1):name,{app,...(name==='fields'?{lang:'default'}:{})});
    raw.files=[];
    requireBusiness(['ALL','ADMIN','NONE'].includes(raw.customize.scope),'customization-scope-invalid');
    for(const surface of ['desktop','mobile'])for(const type of ['js','css']){
      requireBusiness(Array.isArray(raw.customize[surface]?.[type])&&raw.customize[surface][type].length<=10,'customization-shape');
      for(const item of raw.customize[surface][type]){
        requireBusiness(item.type==='FILE'&&typeof item.file?.name==='string'&&typeof item.file.fileKey==='string','customization-file-required');
        const bytes=await client('file',{fileKey:item.file.fileKey});
        requireBusiness(bytes.size===Buffer.from(bytes.base64,'base64').length&&bytes.sha256===digest(Buffer.from(bytes.base64,'base64')),'customization-bytes-invalid');
        raw.files.push({surface,type,name:item.file.name,...bytes});
      }
    }
    result[state]=raw;
  }
  result.status=await client('deployStatus',{apps:[app]});
  requireBusiness(result.status.apps?.length===1&&String(result.status.apps[0].app)===app&&result.status.apps[0].status==='SUCCESS','migration-deployment-pending');
  return result;
}
export function settingsIdentity(raw) {
  return {fields:noRevision(raw.fields),layout:normalizeSubsystemLayout(raw.layout.layout),appPermissions:noRevision(raw.appPermissions),recordPermissions:noRevision(raw.recordPermissions),fieldPermissions:noRevision(raw.fieldPermissions),customize:{scope:raw.customize.scope,files:raw.files.map(({surface,type,name,sha256,size})=>({surface,type,name,sha256,size}))}};
}
export function expectedDefinition(settings) {
  requireBusiness(same(settingsIdentity(settings.live),settingsIdentity(settings.draft)),'unrelated-pending-settings');
  const value=settingsIdentity(settings.live), properties=structuredClone(value.fields.properties);
  requireBusiness(!Object.hasOwn(properties,'amendment_reason')&&same(Object.keys(properties.action.options).sort(),['rfq.create','rfq.dispatch','quote.feedback'].sort()) && ['rfq.create','rfq.dispatch','quote.feedback'].every((key,index)=>properties.action.options[key].label===key&&String(properties.action.options[key].index)===String(index)),'migration-original-form-required');
  properties.amendment_reason=reasonField;properties.action.options['quote.amend']={label:'quote.amend',index:'3'};
  const customize=structuredClone(value.customize),matches=customize.files.filter(f=>f.surface==='desktop'&&f.type==='js'&&f.name==='entry.js');
  requireBusiness(matches.length===1&&matches[0].sha256===digest(readFileSync(new URL('../../customizations/rfq-entry/entry.js',import.meta.url))),'migration-old-ui-mismatch');
  const bytes=readFileSync(customizationPath);matches[0].sha256=digest(bytes);matches[0].size=bytes.length;
  return {...value,fields:{properties},layout:[...value.layout,reasonRow],customize};
}
export function verifyExpectedSettings(settings,expected) {
  for(const raw of [settings.live,settings.draft]){
    const actual=settingsIdentity(raw);
    compareSubsystemFields(actual.fields.properties,expected.fields.properties);
    requireBusiness(same({...actual,fields:expected.fields},{...expected}),'migration-exact-delta-mismatch');
    const revisions=['fields','layout','appPermissions','recordPermissions','fieldPermissions','customize'].map(k=>raw[k].revision);
    requireBusiness(revisions.every(r=>typeof r==='string'&&r===revisions[0]),'migration-revision-mismatch');
    requireBusiness(!raw.fieldPermissions.rights.some(r=>r.code==='amendment_reason'),'reason-field-permission-drift');
  }
  return true;
}
