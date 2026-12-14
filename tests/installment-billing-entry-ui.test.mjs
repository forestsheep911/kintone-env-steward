import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { configuration, pilotPolicy, target } from '../tools/installment-billing-entry/configuration.mjs';

const script=readFileSync(new URL('../customizations/installment-billing-entry/entry.js',import.meta.url),'utf8');
class SampleDate extends Date { static now(){return Date.parse('2026-11-19T03:00:00Z');} }
const wrap=entries=>Object.fromEntries(Object.entries(entries).map(([key,value])=>[key,{value}]));
const reply=(...rows)=>({records:rows,totalCount:String(rows.length)});
const native=(key,id,fields)=>wrap({$id:id,$revision:'1',record_key:key,...fields});
const [confirmed,unconfirmed]=['SYN-NATIVE-BILLING-C','SYN-NATIVE-BILLING-UNCONF'];
const [v1,v2,v3,vu]=['SYN-NATIVE-BILLING-V1','SYN-NATIVE-BILLING-V2','SYN-NATIVE-BILLING-V3','SYN-NATIVE-BILLING-VU'];
const totals={sales_gross:'100',sales_net:'90',cost_gross:'62',cost_net:'58'};
const dates=['2026-02-01','2026-06-01','2026-10-01'];
const lineKey=index=>String(index+1).repeat(64);
function item(index,dates){
  const final=index===2;
  return {line_key:lineKey(index),installment_number:String(index+1),scheduled_date:dates[index],
    item_sales_gross:final?'33.34':'33.33',item_sales_net:'30',item_cost_gross:final?'20.68':'20.66',item_cost_net:final?'19.34':'19.33'};
}
function plan(key,id,contract,version,previous,state='draft'){
  const requested=state==='requested';
  return native(key,id,{contract_key:contract,version_number:version,previous_plan_key:previous,
    service_kind:'recurring',same_month:'yes',start_date:key===v2?'2026-01-15':'2026-01-01',end_date:'2026-12-31',
    currency:'CNY',period_months:'12',installment_count:'3',state,interval_months:state==='draft'?null:'4',
    generated_date:state==='draft'?null:'2026-11-17',requested_date:requested?'2026-11-18':null,
    installments:state==='draft'?[]:(key===v2?dates:['2026-01-01','2026-05-01','2026-09-01']).map((_,index,all)=>({value:wrap(item(index,all))})),...totals});
}
function source(current='',bad=false){
  const completed=current===v2;
  const contracts=[
    native(confirmed,'11',{contract_title:'设备服务',case_confirmation:'confirmed',contract_amount:'100',registered_amount:completed?'33.33':'0',billing_state:completed?'partial':'zero',current_plan_key:current,currency:'CNY'}),
    native(unconfirmed,'12',{contract_title:'待确认服务',case_confirmation:'unconfirmed',contract_amount:'100',registered_amount:'0',billing_state:'zero',currency:'CNY'}),
  ];
  const plans=[
    plan(v1,'21',confirmed,'1','',completed?'superseded':current===v1?'generated':'draft'),
    plan(v2,'22',confirmed,'2',v1,completed?'requested':'draft'),
    plan(v3,'23',confirmed,'3',v2),
    plan(vu,'24',unconfirmed,'1',''),
  ];
  const registers=completed?dates.map((_,index)=>{
    const row=item(index,dates);
    return native('SYN-REGISTER-'+index,String(31+index),{contract_key:confirmed,plan_key:v2,installment_line_key:row.line_key,
      installment_number:row.installment_number,scheduled_date:row.scheduled_date,sales_gross:bad&&index===2?'33.33':row.item_sales_gross,
      sales_net:row.item_sales_net,cost_gross:row.item_cost_gross,cost_net:row.item_cost_net,
      state:index===0?'registered':'pending',registered_date:index===0?'2026-11-18':null,registration_reference:index===0?'SAMPLE-1':''});
  }):[];
  return [reply(...contracts),reply(...plans),reply(...registers),reply(...contracts)];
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
    app:{getId:()=>109,record:{getHeaderMenuSpaceElement:()=>header,setFieldShown(){}}}};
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

test('planner sees the dates and cent remainder and can change only the current unrequested version',async()=>{
  const initial=harness(pilotPolicy.planner_code,source());
  initial.run('create.show');
  await pause();
  assert.deepEqual(initial.control('办理事项').children.map(row=>row.value),['',v1]);
  initial.enter('办理事项',v1,'change');
  assert.match(initial.text(),/2026-01-01.*2026-05-01.*2026-09-01\s+33\.34/);
  assert.equal(initial.run('create.submit').error,undefined);
  assert.equal(initial.record.action.value,'billing.generate');
  assert.equal(initial.record.plan_id.value,'21');
  const replacing=harness(pilotPolicy.planner_code,source(v1));
  replacing.run('create.show');
  await pause();
  assert.deepEqual(replacing.control('办理事项').children.map(row=>row.value),['',v1,v2]);
  replacing.enter('办理事项',v2,'change');
  assert.match(replacing.text(),/替代当前第 1 版.*2026-02-01.*2026-06-01.*2026-10-01\s+33\.34/);
  assert.equal(replacing.run('create.submit').error,undefined);
  assert.equal(replacing.record.previous_revision.value,'1');
  const requested=harness(pilotPolicy.planner_code,source(v2));
  requested.run('create.show');
  await pause();
  assert.match(requested.text(),/已有内部申请，暂不可换版.*历史排期|历史排期.*已有内部申请，暂不可换版/);
  assert.equal(requested.control('办理事项'),undefined);
});
test('registrar submits a specific available installment and discrepancies block the form',async()=>{
  const ui=harness(pilotPolicy.registrar_code,source(v2));
  ui.run('create.show');
  await pause();
  assert.deepEqual(ui.control('办理事项').children.map(row=>row.value),['','SYN-REGISTER-1','SYN-REGISTER-2']);
  ui.enter('办理事项','SYN-REGISTER-2','change');
  assert.match(ui.text(),/累计登记 66\.67，合同总额 100\.00/);
  assert.match(ui.run('create.submit').error,/内部参考号/);
  ui.enter('内部参考号',' SAMPLE-3 ','input');
  assert.equal(ui.run('create.submit').error,undefined);
  assert.equal(ui.record.registration_reference.value,'SAMPLE-3');
  assert.equal(ui.record.plan_id.value,'22');
  assert.equal(ui.record.registration_id.value,'33');
  const drift=harness(pilotPolicy.registrar_code,source(v2,true));
  drift.run('create.show');
  await pause();
  assert.match(drift.text(),/期次无法完整核对/);
  assert.equal(drift.control('办理事项'),undefined);
});
