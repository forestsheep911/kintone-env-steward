import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { candidates, configuration, pilotPolicy, products, project, quantities, target } from '../tools/licensed-quantity-entry/configuration.mjs';

const script=readFileSync(new URL('../customizations/licensed-quantity-entry/entry.js',import.meta.url),'utf8');
class SampleDate extends Date { static now(){return Date.parse('2026-11-19T03:00:00Z');} }
const wrap=entries=>Object.fromEntries(Object.entries(entries).map(([key,value])=>[key,{value}]));
const reply=(...rows)=>({records:rows,totalCount:String(rows.length)});
const native=(key,id,fields)=>wrap({$id:id,$revision:'1',record_key:key,...fields});
const [first,next]=Object.keys(candidates);
const quantitiesFor=(...values)=>Object.fromEntries(quantities.map((field,index)=>[field,values[index]]));
const initial=[['100','30','0','10'],['60','0','5','0']];
const proposed=[['120','0','31','10'],['60','12','0','22']];
function decision(key,state){
  const isFirst=key===first;
  return native(key,isFirst?'21':'22',{project_key:project,chain_key:first,version_number:isFirst?'1':'2',
    predecessor_key:isFirst?'':first,replaced_by_key:state==='superseded'?next:'',state,
    confirmed_date:state==='draft'?null:'2026-11-18',items:products.map((p,index)=>({value:wrap({
      ...p,...quantitiesFor(...(isFirst?initial:proposed)[index]),
    })}))});
}
function source(older,newer,{drift=false}={}){
  const [current,amounts]=newer==='confirmed'?[next,proposed]:older==='confirmed'?[first,initial]:['',null];
  const rows=products.map((p,index)=>native(p.product_key,String(11+index),{project_key:project,jan:p.jan,
    product_name:index?'合成摆件':'合成徽章',quantity_state:current?'current':'undecided',current_decision_key:current,
    ...quantitiesFor(...(amounts?.[index]??[null,null,null,null])),
  }));
  if(drift)rows[0].manufacturing_quantity.value='999';
  return [reply(native(project,'10',{project_name:'合成项目'})),reply(...rows),
    reply(...[older&&decision(first,older),newer&&decision(next,newer)].filter(Boolean)),reply(...rows)];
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
    app:{getId:()=>110,record:{getHeaderMenuSpaceElement:()=>header,setFieldShown(){}}}};
  const document={createElement:element,getElementById:id=>header.children.find(item=>item.id===id&&item.isConnected)};
  runInNewContext(script,{Date:SampleDate,document,kintone,location:{origin:target.origin},window:{confirm:()=>false}});
  const walk=item=>typeof item==='string'?[item]:[item,...item.children.flatMap(walk)];
  const nodes=()=>walk(header.children.at(-1));
  const control=label=>nodes().find(item=>item.tag==='label'&&item.children[0].textContent===label)?.children[1];
  const enter=(label,value,event)=>{const item=control(label);item.value=value;item.handlers[event]();};
  return {record,calls,run:mode=>events.get('app.record.'+mode)({record}),control,enter,
    aria:name=>nodes().find(item=>item.attrs?.['aria-label']===name),
    aria:name=>nodes().find(item=>item.attrs?.['aria-label']===name),
    text:()=>nodes().filter(node=>node.tag!=='style').map(node=>typeof node==='string'?node:node.textContent).join(' ')};
}
const pause=()=>new Promise(resolve=>setImmediate(resolve));

test('planner can carry prior values forward, enter zero, and submit stable operand revisions',async()=>{
  const ui=harness(pilotPolicy.planner_code,source('confirmed'));
  ui.run('create.show');
  await pause();
  assert.deepEqual(ui.control('办理事项').children.map(row=>row.value),['',next]);
  ui.enter('办理事项',next,'change');
  const manufacturing=ui.aria('合成徽章 制造数');
  assert.equal(manufacturing.value,'100');
  manufacturing.value='0';manufacturing.handlers.input();
  assert.match(ui.run('create.submit').error,/制造数须大于 0/);
  manufacturing.value='120';manufacturing.handlers.input();
  const label=ui.aria('合成徽章 日本证纸');
  label.value='0';label.handlers.input();
  assert.equal(ui.run('create.submit').error,undefined);
  assert.equal(ui.record.action.value,'quantity.submit');
  assert.equal(ui.record.previous_revision.value,'1');
  assert.deepEqual(JSON.parse(ui.record.operands_basis.value),[['10','1'],['11','1'],['12','1']]);
  assert.deepEqual(JSON.parse(ui.record.draft_json.value)[0],quantitiesFor('120','0','0','10'));
});
test('reviewer sees four independent absolute differences and cannot act on inconsistent projections',async()=>{
  const ui=harness(pilotPolicy.reviewer_code,source('confirmed','draft'));
  ui.run('create.show');
  await pause();
  ui.enter('办理事项',next,'change');
  assert.match(ui.text(),/100 → 120（\+20）\s+30 → 0（-30）\s+0 → 31（\+31）\s+10 → 10（0）/);
  assert.equal(ui.run('create.submit').error,undefined);
  assert.equal(ui.record.action.value,'quantity.supersede');
  assert.equal(ui.record.decision_id.value,'22');
  assert.equal(ui.record.draft_json.value,'');
  const finished=harness(pilotPolicy.reviewer_code,source('superseded','confirmed'));
  finished.run('create.show');
  await pause();
  assert.match(finished.text(),/第 1 版 · 已替换.*第 2 版 · 当前版/);
  assert.equal(finished.control('办理事项'),undefined);
  const drift=harness(pilotPolicy.reviewer_code,source('confirmed','draft',{drift:true}));
  drift.run('create.show');
  await pause();
  assert.match(drift.text(),/数量或版本无法完整核对/);
  assert.equal(drift.control('办理事项'),undefined);
});
