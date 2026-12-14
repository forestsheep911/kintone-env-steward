import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { candidates,components,configuration,models,pilotPolicy,ruleset,target } from '../tools/machine-configuration-entry/configuration.mjs';

const script=readFileSync(new URL('../customizations/machine-configuration-entry/entry.js',import.meta.url),'utf8');
const [first,next,review,corrected]=Object.keys(candidates);
const wrap=entries=>Object.fromEntries(Object.entries(entries).map(([key,value])=>[key,{value}]));
const reply=(...rows)=>({records:rows,totalCount:String(rows.length)});
class SampleDate extends Date { static now(){return Date.parse('2026-11-19T03:00:00Z');} }
const native=(key,id,fields)=>wrap({$id:id,$revision:'1',record_key:key,ruleset_key:ruleset,...fields});
const source=(configurations=[])=>[
    reply(...models.map((key,index)=>native(key,String(index+11),{model_name:'合成机型 '+(index?'B':'A'),active:'yes'}))),
    reply(...[2,0,1].map(index=>native(components[index],String(index+21),{
      component_name:['机柜','控制器','泵组'][index],minimum_quantity:index===1?'1.25':'2',active:'yes',
      allowed_models:index===1?[]:[{value:wrap({model_key:models[index===0?0:1]})}],
    }))),
    reply(native('SYN-RULE','31',{source_component_key:components[1],prohibited_component_key:components[2],reason:'合成禁配规则'})),
    reply(...configurations),
];
function config(key,state){
  const bad=state==='checked_fail', ready=state==='checked_pass';
  const rows=bad?[
    {row_kind:'selection',line_key:'L3',component_key:components[2],selection_kind:'standard',minimum_quantity:'2',calculated_quantity:'6'},
    {row_kind:'issue',error_code:'incompatible_model',selection_line_key:'L3',related_component_key:components[2],detail:'incompatible_model'},
  ]:[{row_kind:'selection',line_key:'L1',component_key:components[0],selection_kind:'standard',minimum_quantity:ready?'2':null,calculated_quantity:ready?'6':null}];
  return native(key,key===first?'41':'42',{
    configuration_key:candidates[key].family,version_number:String(candidates[key].version),
    previous_configuration_key:candidates[key].previous,model_key:models[0],machine_count:'3',state,issue_count:bad?'1':'0',
    tax_mode:'excluded',tax_rate:null,checked_date:state==='draft'?null:'2026-11-18',frozen_date:null,
    selections:rows.map(value=>({value:wrap(value)})),
  });
}

function element(tag){
  return {tag,children:[],attrs:{},handlers:{},value:'',isConnected:true,
    append(...items){this.children.push(...items);},
    replaceChildren(...items){this.children=items;},
    setAttribute(key,value){this.attrs[key]=value;},
    addEventListener(name,fn){this.handlers[name]=fn;},
    remove(){this.isConnected=false;},
    set textContent(text){this.text=text;this.children=[];},
    get textContent(){return this.text??'';},
  };
}
function harness(actor,responses){
  const events=new Map(),header=element('header'),calls=[];
  const record=wrap(Object.fromEntries(Object.keys(configuration.properties).map(key=>[key,''])));
  const api=async(url,method,body)=>{calls.push({url,method,body});return responses.shift();};
  api.url=path=>target.origin+path;
  const kintone={api,getLoginUser:()=>({code:actor}),events:{on(name,handler){events.set(name,handler);}},
    app:{getId:()=>108,record:{getHeaderMenuSpaceElement:()=>header,setFieldShown(){}}}};
  const document={createElement:element,getElementById:id=>header.children.find(item=>item.id===id&&item.isConnected)};
  runInNewContext(script,{Date:SampleDate,document,kintone,location:{origin:target.origin},window:{confirm:()=>false}});
  const walk=item=>typeof item==='string'?[item]:[item,...item.children.flatMap(walk)];
  const nodes=()=>walk(header.children.at(-1));
  const control=label=>nodes().find(item=>item.tag==='label'&&item.children[0].textContent===label)?.children[1];
  const enter=(label,value,event)=>{const item=control(label);item.value=value;item.handlers[event]();};
  return {record,calls,run:mode=>events.get('app.record.'+mode)({record}),control,enter,
    aria:name=>nodes().find(item=>item.attrs?.['aria-label']===name),
    text:()=>nodes().filter(node=>node.tag!=='style').map(node=>typeof node==='string'?node:node.textContent).join(' ')};
}
const pause=()=>new Promise(resolve=>setImmediate(resolve));
test('draft preview computes three-machine quantity, preserves zero tax and binds sorted rule identities',async()=>{
  const ui=harness(pilotPolicy.designer_code,source());
  ui.run('create.show');
  await pause();
  assert.deepEqual(ui.control('办理事项').children.map(row=>row.value),['',first,review]);
  ui.enter('办理事项',first,'change');
  assert.match(ui.run('create.submit').error,/请选择机型/);
  ui.enter('机型',models[0],'change');
  ui.enter('机台数','3','input');
  ui.enter('税选择','included','change');
  ui.enter('税率（%）','0','input');
  ui.aria('机柜选用方式').value='standard';
  ui.aria('机柜选用方式').handlers.change();
  assert.match(ui.text(),/机柜\s+标准件\s+6\.000/);
  assert.equal(ui.run('create.submit').error,undefined);
  assert.equal(ui.record.action.value,'configuration.submit');
  assert.deepEqual(JSON.parse(ui.record.draft_json.value),{
    model_key:models[0],machine_count:'3',tax_mode:'included',tax_rate:'0.000',
    selections:[{line_key:'L1',component_key:components[0],selection_kind:'standard'}],
  });
  assert.deepEqual(JSON.parse(ui.record.rules_basis.value),{
    machine_model:[['11','1'],['12','1']],component:[['21','1'],['22','1'],['23','1']],prohibition:[['31','1']],
  });
});
test('failed checks retain a readable issue and expose the correction, while only a passed check can freeze',async()=>{
  const bad=config(review,'checked_fail'),ok=config(first,'checked_pass');
  const designing=harness(pilotPolicy.designer_code,source([bad,ok]));
  designing.run('create.show');
  await pause();
  assert.ok(designing.control('办理事项').children.some(row=>row.value===corrected));
  assert.ok(!designing.control('办理事项').children.some(row=>row.value===next));
  designing.enter('办理事项',review,'change');
  assert.match(designing.text(),/不适用当前机型\s+L3\s+泵组/);
  const reviewing=harness(pilotPolicy.reviewer_code,source([bad,ok]));
  reviewing.run('create.show');
  await pause();
  assert.deepEqual(reviewing.control('办理事项').children.map(row=>row.value),['',first]);
  reviewing.enter('办理事项',first,'change');
  assert.equal(reviewing.run('create.submit').error,undefined);
  assert.equal(reviewing.record.action.value,'configuration.freeze');
  assert.equal(reviewing.record.configuration_id.value,'41');
});
