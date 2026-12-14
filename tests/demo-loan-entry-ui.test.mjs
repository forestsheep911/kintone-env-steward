import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { configuration,equipment,loans,pilotPolicy,target } from '../tools/demo-loan-entry/configuration.mjs';

const script=readFileSync(new URL('../customizations/demo-loan-entry/entry.js',import.meta.url),'utf8');
const [first,pair,second]=Object.keys(loans);
const [a,b]=Object.entries(equipment);
const wrap=entries=>Object.fromEntries(Object.entries(entries).map(([key,value])=>[key,{value}]));
const reply=(...rows)=>({records:rows,totalCount:String(rows.length)});
const issued='2026-11-19';
class SampleDate extends Date {
  static now() { return Date.parse(issued+'T03:00:00Z'); }
}
const source=(busy=false)=>{
  const devices=[a,b].map(([key,serial],index)=>wrap({
    $id:String(21+index),$revision:busy&&index===0?'2':'1',record_key:key,serial_number:serial,
    model_name:'合成型号',home_location:index===0?'样本仓一':'样本仓二',
    state:busy&&index===0?'external':'available',available_quantity:busy&&index===0?'0':'1',
    active_loan_key:busy&&index===0?first:'',last_issue_date:busy&&index===0?issued:null,last_return_date:null,
  }));
  const records=Object.entries(loans).map(([key,serials],index)=>{
    const active=busy&&key===first;
    return wrap({
      $id:String(51+index),$revision:active?'2':'1',record_key:key,borrower_label:'合成借用人',purpose:key===pair?'双设备外借':'单设备办理',
      lending_type:key===second?'deployment':'external',issue_location:'出库台',state:active?'issued':'draft',
      issued_date:active?issued:null,returned_date:null,
      items:serials.map(serial=>({value:wrap({serial_number:serial,equipment_key:active?a[0]:''})})),
    });
  });
  return [reply(...records),reply(...devices),reply(...records)];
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
    app:{getId:()=>106,record:{getHeaderMenuSpaceElement:()=>header,setFieldShown(){}}}};
  const document={createElement:element,getElementById:id=>header.children.find(item=>item.id===id&&item.isConnected)};
  runInNewContext(script,{Date:SampleDate,document,kintone,location:{origin:target.origin},window:{confirm:()=>false}});
  const walk=item=>[item,...item.children.flatMap(walk)];
  const nodes=()=>walk(header.children.at(-1));
  const control=label=>nodes().find(item=>item.tag==='label'&&item.children[0].textContent===label)?.children[1];
  const enter=(label,value,event)=>{const item=control(label);item.value=value;item.handlers[event]();};
  return {record,calls,run:mode=>events.get('app.record.'+mode)({record}),control,enter,
    text:()=>nodes().filter(node=>node.tag!=='style').map(node=>node.textContent).join(' ')};
}
const pause=()=>new Promise(resolve=>setImmediate(resolve));
test('issue search distinguishes exact serial case and captures every device revision in the selected loan',async()=>{
  const ui=harness(pilotPolicy.issuing_code,source());
  ui.run('create.show');
  await pause();
  ui.enter('完整序列号筛选',a[1].toLowerCase(),'input');
  assert.match(ui.text(),/核对序列号大小写/);
  ui.enter('完整序列号筛选',a[1],'input');
  assert.ok(ui.control('待借出单').children.some(item=>item.value===pair));
  ui.enter('待借出单',pair,'change');
  assert.match(ui.text(),/双设备外借/);
  assert.match(ui.text(),/出库位置 出库台/);
  assert.equal(ui.run('create.submit').error,undefined);
  assert.equal(ui.record.loan_id.value,'52');
  assert.deepEqual(JSON.parse(ui.record.equipment_basis.value),[['21','1'],['22','1']]);
  assert.deepEqual(ui.calls.map(({method,body})=>[method,body.app]),[['GET',81],['GET',80],['GET',81]]);
});
test('an occupied device removes the paired choice, and the return role sees only its active loan',async()=>{
  const issuing=harness(pilotPolicy.issuing_code,source(true));
  issuing.run('create.show');
  await pause();
  issuing.enter('完整序列号筛选',b[1],'input');
  assert.match(issuing.text(),/已占用设备/);
  assert.deepEqual(issuing.control('待借出单').children.map(choice=>choice.value),['',second]);
  const returning=harness(pilotPolicy.returning_code,source(true));
  returning.run('create.show');
  await pause();
  assert.deepEqual(returning.control('活动借单').children.map(choice=>choice.value),['',first]);
  returning.enter('活动借单',first,'change');
  assert.match(returning.text(),/本次借出日期 2026-11-19/);
  returning.control('实际归还日').value='2026-11-18';
  assert.match(returning.run('create.submit').error,/超出有效范围/);
  returning.control('实际归还日').value=issued;
  assert.equal(returning.run('create.submit').error,undefined);
  assert.deepEqual(JSON.parse(returning.record.equipment_basis.value),[['21','2']]);
});

test('a loan revision changing during the equipment read leaves the selector unavailable',async()=>{
  const responses=source();
  responses[2]=structuredClone(responses[2]);
  responses[2].records[0].$revision.value='2';
  const ui=harness(pilotPolicy.issuing_code,responses);
  ui.run('create.show');
  await pause();
  assert.match(ui.text(),/无法完整核对/);
  assert.equal(ui.control('待借出单'),undefined);
  assert.match(ui.run('create.submit').error,/先选择/);
});
