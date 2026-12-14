import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { configuration,caseKeys,rounds,pilotPolicy,target } from '../tools/repair-warranty-entry/configuration.mjs';

const script=readFileSync(new URL('../customizations/repair-warranty-entry/entry.js',import.meta.url),'utf8');
const [end,late]=caseKeys,[r1,r2]=Object.keys(rounds);
const wrap=entries=>Object.fromEntries(Object.entries(entries).map(([key,value])=>[key,{value}]));
const reply=(...rows)=>({records:rows,totalCount:String(rows.length)});
class SampleDate extends Date { static now(){return Date.parse('2026-11-19T03:00:00Z');} }
const source=(prepared=false)=>{
  const records=caseKeys.map((key,index)=>wrap({
    $id:String(21+index),$revision:prepared&&index===0?'2':'1',record_key:key,product_name:index?'合成维修乙':'合成维修甲',
    serial_number:'SYN-'+(index+1),purchase_date:'2024-02-29',warranty_years:'1',
    accepted_date:index?'2025-03-01':'2025-02-28',state:prepared&&index===0?'registered':'unregistered',
    registered_date:prepared&&index===0?'2026-11-18':null,warranty_end_date:prepared&&index===0?'2025-02-28':null,
    warranty_result:prepared&&index===0?'in_warranty':'unknown',
  }));
  const parts=Object.entries(rounds).map(([key,{case_key,number}],index)=>{
    const ready=prepared&&index===0;
    return wrap({
      $id:String(41+index),$revision:ready?'2':'1',record_key:key,case_key,round_number:number,state:ready?'prepared':'draft',
      prepared_date:ready?'2026-11-18':null,confirmed_date:null,
      part_lines:[{value:wrap({line_key:'L1',part_code:'PART-A',part_model:'A10',part_name:'合成配件 A',quantity:index?'2.5':'1.25',
        prepared_part_code:ready?'PART-A':'',prepared_part_model:ready?'A10':'',prepared_part_name:ready?'合成配件 A':'',
        prepared_quantity:ready?'1.25':null})}],
    });
  });
  return [reply(...records),reply(...parts),reply(...records)];
};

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
    app:{getId:()=>107,record:{getHeaderMenuSpaceElement:()=>header,setFieldShown(){}}}};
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
test('the intake form previews both sides of the leap boundary and isolates the registration target',async()=>{
  const ui=harness(pilotPolicy.receiver_code,source());
  ui.run('create.show');
  await pause();
  assert.match(ui.text(),/2025-02-28\s+2025-02-28\s+预计保内/);
  assert.match(ui.text(),/2025-03-01\s+2025-02-28\s+预计保外/);
  ui.enter('办理事项',late,'change');
  assert.equal(ui.run('create.submit').error,undefined);
  assert.equal(ui.record.action.value,'repair.register');
  assert.equal(ui.record.repair_case_id.value,'22');
  assert.equal(ui.record.round_id.value,'');
  assert.deepEqual(ui.calls.map(({method,body})=>[method,body.app]),[['GET',83],['GET',84],['GET',83]]);
});
test('confirmation requires line-specific actuals, and the preparer can only see the draft round',async()=>{
  const ui=harness(pilotPolicy.receiver_code,source(true));
  ui.run('create.show');
  await pause();
  assert.ok(ui.control('办理事项').children.some(item=>item.value===r1));
  assert.ok(!ui.control('办理事项').children.some(item=>item.value===r2));
  ui.enter('办理事项',r1,'change');
  assert.match(ui.text(),/1\.250/);
  ui.aria('L1实际代码').value='PART-A';
  ui.aria('L1实际数量').value='1.251';
  assert.match(ui.run('create.submit').error,/核对 L1/);
  ui.aria('L1实际数量').value='1.25';
  assert.equal(ui.run('create.submit').error,undefined);
  assert.equal(ui.record.round_id.value,'41');
  assert.equal(ui.record.round_revision.value,'2');
  assert.deepEqual(JSON.parse(ui.record.checked_lines_json.value),[{line_key:'L1',part_code:'PART-A',quantity:'1.250'}]);

  const preparing=harness(pilotPolicy.preparer_code,source(true));
  preparing.run('create.show');
  await pause();
  assert.deepEqual(preparing.control('办理事项').children.map(item=>item.value),['',r2]);
  preparing.enter('办理事项',r2,'change');
  assert.equal(preparing.run('create.submit').error,undefined);
  assert.equal(preparing.record.action.value,'parts.prepare');
  assert.equal(preparing.record.checked_lines_json.value,'');
});
test('cross-table read stops when the case version changes',async()=>{
  const records=source();
  records[2]=structuredClone(records[2]);
  records[2].records[0].$revision.value='3';
  const ui=harness(pilotPolicy.receiver_code,records);
  ui.run('create.show');
  await pause();
  assert.match(ui.text(),/无法完整核对/);
  assert.equal(ui.control('办理事项'),undefined);
});
