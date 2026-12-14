(function () {
  'use strict';

  const origin='https://ndxlpzp2vhiq.cybozu.com';
  if(location.origin!==origin)return;
  const rootId='steward-installment-billing-entry';
  const main='SYN-NATIVE-BILLING-C',pending='SYN-NATIVE-BILLING-UNCONF';
  const [v1,v2,v3,vu]=['SYN-NATIVE-BILLING-V1','SYN-NATIVE-BILLING-V2','SYN-NATIVE-BILLING-V3','SYN-NATIVE-BILLING-VU'];
  const planSpec={
    [v1]:{contract:main,version:'1',previous:''},[v2]:{contract:main,version:'2',previous:v1},
    [v3]:{contract:main,version:'3',previous:v2},[vu]:{contract:pending,version:'1',previous:''},
  };
  const planner='steward_test_requester',registrar='steward_test_operator';
  const actions={'billing.generate':'生成排期','billing.request':'创建内部申请','billing.register':'逐期内部登记'};
  const planStates={draft:'草案',generated:'已排期',requested:'已申请',superseded:'已替代'};
  const inputs=['action','contract_id','contract_revision','plan_id','plan_revision','previous_revision',
    'registration_id','registration_revision','business_date','registered_date','registration_reference'];
  const results=['result_status','result_operation_key','result_plan_key','result_link'];
  const amounts=['sales_gross','sales_net','cost_gross','cost_net'];
  const id=value=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value);
  const val=(row,key)=>row?.[key]?.value;
  const appId=()=>String(kintone.app.getId());
  const supports=row=>[...inputs,...results].every(key=>row?.[key])&&id(appId())&&!['91','92','93','94'].includes(appId());
  const today=()=>new Date(Date.now()+8*60*60*1000).toISOString().slice(0,10);
  let screen;

  function node(tag,text){
    const element=document.createElement(tag);
    if(text)element.textContent=text;
    return element;
  }
  function field(title,control){
    const label=node('label');
    label.append(node('span',title),control);
    return label;
  }
  function option(select,title,key){
    const element=node('option',title);element.value=key;select.append(element);
  }
  function table(titles,rows){
    const result=node('table'),head=node('thead'),heading=node('tr'),body=node('tbody');
    for(const title of titles){const th=node('th',title);th.scope='col';heading.append(th);}
    head.append(heading);
    for(const row of rows){const tr=node('tr');for(const item of row){const td=node('td');td.append(item);tr.append(td);}body.append(tr);}
    result.append(head,body);
    return result;
  }
  function panel(title){
    document.getElementById(rootId)?.remove();
    const host=kintone.app.record.getHeaderMenuSpaceElement();
    if(!host)return;
    const root=node('section'),style=node('style');
    root.id=rootId;
    style.textContent=`
#steward-installment-billing-entry{box-sizing:border-box;width:min(990px,100%);margin:12px 0;padding:18px 20px;border:1px solid #bdcbd9;border-radius:8px;background:#f5f8fc;color:#203b54;line-height:1.5}
#steward-installment-billing-entry h2,#steward-installment-billing-entry h3{margin:0 0 8px}
#steward-installment-billing-entry p{margin:8px 0;white-space:normal}
#steward-installment-billing-entry table{width:100%;border-collapse:collapse;text-align:left;margin:9px 0}
#steward-installment-billing-entry th,#steward-installment-billing-entry td{padding:6px 8px;border-bottom:1px solid #d5e1ec;white-space:normal}
#steward-installment-billing-entry label{display:inline-flex;align-items:center;flex-wrap:wrap;gap:8px;margin:7px 12px 7px 0}
#steward-installment-billing-entry label span{flex-shrink:0}
#steward-installment-billing-entry input,#steward-installment-billing-entry button,#steward-installment-billing-entry select{font:inherit;color:inherit;padding:5px 7px}
#steward-installment-billing-entry input[type=text]{width:88px}
#steward-installment-billing-entry [role=status]{font-weight:600}
#steward-installment-billing-entry details{margin:10px 0}
#steward-installment-billing-entry a{display:inline-block;margin-right:16px}`;
    root.append(style,node('h2',title));host.append(root);
    return root;
  }

  function dateValid(input){
    if(typeof input!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(input)||input<'1900-01-01'||input>'2200-12-31')return false;
    const value=new Date(input+'T00:00:00Z');
    return !Number.isNaN(value.valueOf())&&value.toISOString().slice(0,10)===input;
  }
  function money(text){
    if(typeof text!=='string'||!/^(0|[1-9][0-9]{0,8})(\.[0-9]{1,2})?$/.test(text))throw new Error('money');
    const [whole,fraction='']=text.split('.');
    return BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));
  }
  const fixed=cents=>`${cents/100n}.${String(cents%100n).padStart(2,'0')}`;
  function integer(value,min,max){
    if(typeof value!=='string'||!/^[1-9][0-9]{0,3}$/.test(value)||Number(value)<min||Number(value)>max)throw new Error('integer');
    return Number(value);
  }
  function month(date,offset){
    const [year,value]=date.split('-').map(Number);
    const raw=new Date(Date.UTC(year,value-1+offset,1)).toISOString().slice(0,10);
    if(!dateValid(raw))throw new Error('schedule date');return raw;
  }
  function schedule(plan){
    if(plan.months%plan.count!==0)return null;
    const interval=plan.months/plan.count,one=plan.kind==='one_off';
    const base=one?plan.end:plan.start;
    const offset=(one?1:0)+(base.endsWith('-01')?0:1)+(plan.same==='no'?interval:0);
    return {interval,items:Array.from({length:plan.count},(_,index)=>({
      number:String(index+1),date:month(base,offset+interval*index),
      amounts:plan.amounts.map(total=>{
        const portion=total/BigInt(plan.count);
        return index===plan.count-1?total-BigInt(plan.count-1)*portion:portion;
      }),
    }))};
  }
  const where=(field,keys)=>keys.map(key=>`${field} = "${key}"`).join(' or ');
  async function query(app,query,fields){
    const response=await kintone.api(kintone.api.url('/k/v1/records.json',true),'GET',{app,query,fields,totalCount:true});
    if(!Array.isArray(response?.records)||String(response.records.length)!==response.totalCount)throw new Error('incomplete');
    return response.records;
  }
  const master=['$id','$revision','record_key'];
  const contractFields=[...master,'contract_title','case_confirmation','currency','contract_amount','current_plan_key','registered_amount','billing_state'];
  const planFields=[...master,'contract_key','version_number','previous_plan_key','service_kind','same_month','start_date','end_date','currency',
    'period_months','installment_count','state','interval_months','generated_date','requested_date','installments',...amounts];
  const registrationFields=[...master,'contract_key','plan_key','installment_line_key','installment_number','scheduled_date',
    'state','registered_date','registration_reference',...amounts];
  function identity(row){
    const subject={key:val(row,'record_key'),id:val(row,'$id'),revision:val(row,'$revision')};
    if(!subject.key||![subject.id,subject.revision].every(id))throw new Error('identity');
    return subject;
  }
  function readContract(row){
    const c={...identity(row),title:val(row,'contract_title'),confirmation:val(row,'case_confirmation'),
      total:money(val(row,'contract_amount')),registered:money(val(row,'registered_amount')),current:val(row,'current_plan_key')||'',
      state:val(row,'billing_state')};
    if(![main,pending].includes(c.key)||!c.title||val(row,'currency')!=='CNY'||!['confirmed','unconfirmed'].includes(c.confirmation)||
      c.total<=0n||c.registered>c.total||c.state!==(c.registered===0n?'zero':c.registered===c.total?'complete':'partial'))throw new Error('contract');
    return c;
  }
  function readPlan(row,contracts){
    const p={...identity(row),state:val(row,'state'),start:val(row,'start_date'),end:val(row,'end_date'),kind:val(row,'service_kind'),
      same:val(row,'same_month'),months:integer(val(row,'period_months'),1,1200),count:integer(val(row,'installment_count'),1,12),
      generated:val(row,'generated_date')||'',requested:val(row,'requested_date')||'',amounts:amounts.map(key=>money(val(row,key)))};
    const spec=planSpec[p.key];
    if(!Object.hasOwn(planSpec,p.key)||spec.contract!==val(row,'contract_key')||spec.version!==val(row,'version_number')||
      spec.previous!==(val(row,'previous_plan_key')||'')||val(row,'currency')!=='CNY'||!Object.hasOwn(planStates,p.state)||
      !validRange(p.start,p.end)||!(p.kind==='one_off'?p.same==='not_applicable':p.kind==='recurring'&&['yes','no'].includes(p.same)))throw new Error('plan');
    p.contract=contracts.get(spec.contract);
    p.spec=spec;
    if(!p.contract||p.contract.total!==p.amounts[0])throw new Error('plan amount');
    const rows=val(row,'installments');
    if(!Array.isArray(rows))throw new Error('plan list');
    p.preview=schedule(p);
    if(p.state==='draft'){
      if(rows.length||p.generated||p.requested)throw new Error('draft');
      p.items=[];
      return p;
    }
    if(!p.preview||!dateValid(p.generated)||String(p.preview.interval)!==val(row,'interval_months')||
      (p.state==='requested'? !validRange(p.generated,p.requested) : p.requested)||
      (p.state!=='superseded')!==(p.contract.current===p.key)||rows.length!==p.count)throw new Error('schedule');
    p.items=rows.map(({value})=>({
      key:val(value,'line_key'),number:val(value,'installment_number'),date:val(value,'scheduled_date'),
      amounts:amounts.map(key=>money(val(value,'item_'+key))),
    })).sort((a,b)=>Number(a.number)-Number(b.number));
    if(new Set(p.items.map(item=>item.key)).size!==p.count||p.items.some((item,index)=>{
      const expected=p.preview.items[index];
      return !/^[a-f0-9]{64}$/.test(item.key)||item.number!==expected.number||item.date!==expected.date||
        item.amounts.some((value,index)=>value!==expected.amounts[index]);
    }))throw new Error('installments');
    return p;
  }
  const validRange=(start,end)=>dateValid(start)&&dateValid(end)&&start<=end;
  function readRegistration(row,plans){
    const p=plans.get(val(row,'plan_key'));
    const x={...identity(row),plan:p,state:val(row,'state'),date:val(row,'registered_date')||'',reference:val(row,'registration_reference')||''};
    const item=p?.items.find(line=>line.key===val(row,'installment_line_key'));
    if(!p||p.state!=='requested'||!item||val(row,'contract_key')!==p.contract.key||val(row,'installment_number')!==item.number||
      val(row,'scheduled_date')!==item.date||amounts.some((key,index)=>money(val(row,key))!==item.amounts[index])||
      !(x.state==='pending'?!x.date&&!x.reference:x.state==='registered'&&dateValid(x.date)&&x.reference.trim()))throw new Error('installment request');
    return {...x,item};
  }
  function unchanged(before,after){
    return before.length===after.length&&after.every(row=>before.some(prior=>val(prior,'$id')===val(row,'$id')&&val(prior,'$revision')===val(row,'$revision')));
  }
  async function load(state){
    const ticket=++state.ticket;state.current=undefined;state.content.replaceChildren();state.status.textContent='正在核对合同、排期与内部申请…';
    const filters=where('record_key',[main,pending])+' limit 3';
    try{
      const raw=await query(91,filters,contractFields);
      const cs=raw.map(readContract),contracts=new Map(cs.map(c=>[c.key,c]));
      const ps=(await query(92,where('record_key',Object.keys(planSpec))+' limit 5',planFields)).map(row=>readPlan(row,contracts));
      const plans=new Map(ps.map(p=>[p.key,p]));
      const requests=(await query(93,where('contract_key',[main,pending])+' limit 13',registrationFields)).map(row=>readRegistration(row,plans));
      const final=await query(91,filters,contractFields);
      if(cs.length!==2||contracts.size!==2||ps.length!==4||plans.size!==4||!unchanged(raw,final)||
        [cs,ps,requests].some(list=>new Set(list.map(row=>row.id)).size!==list.length)||
        new Set(requests.map(x=>x.plan.key+':'+x.item.key)).size!==requests.length||
        cs.some(c=>c.current&&plans.get(c.current)?.contract!==c)||
        ps.some(p=>p.state==='requested'&&requests.filter(x=>x.plan===p).length!==p.count)||
        cs.some(c=>requests.filter(x=>x.plan.contract===c&&x.state==='registered')
          .reduce((sum,x)=>sum+x.item.amounts[0],0n)!==c.registered))throw new Error('membership');
      if(screen!==state||ticket!==state.ticket)return;
      state.data={cs,ps,plans,requests};render(state);
    }catch{if(screen===state&&ticket===state.ticket)state.status.textContent='合同或期次无法完整核对，请重新读取。';}
  }

  function scheduleTable(box,items){
    box.append(table(['期次','计划日期','销售含税','销售未税','成本含税','成本未税'],
      items.map(item=>[item.number,item.date,...item.amounts.map(fixed)])));
  }
  function render(state){
    const {cs,ps,plans,requests}=state.data;
    state.content.append(node('p','金额以 CNY 显示。登记凭据用于内部记录。'),
      table(['合同','案件状态','当前版本','合同总额','已登记','待登记余额'],cs.map(c=>[
        c.title,c.confirmation==='confirmed'?'已确认':'未确认',plans.get(c.current)?.spec.version||'—',
        fixed(c.total),fixed(c.registered),fixed(c.total-c.registered),
      ])),
      table(['计划','状态','期数','首期日期（含草案预估）','下一步'],ps.map(p=>{
        const blocked=p.contract.confirmation!=='confirmed'?'等待案件确认':
          p.state==='draft'&&p.contract.current&&plans.get(p.contract.current)?.state==='requested'?'已有内部申请，暂不可换版':
          p.state==='draft'&&p.spec.previous!==p.contract.current?'等待前版生成':
          p.state==='draft'&&!p.preview?'期间不能按期数整分':
          p.state==='superseded'?'历史排期':p.state==='requested'?'查看内部申请':'可办理';
        return [`${p.contract.title} · 第 ${p.spec.version} 版`,planStates[p.state],String(p.count),
          p.items[0]?.date||p.preview?.items[0]?.date||'—',blocked];
      })));
    for(const p of ps.filter(p=>p.items.length)){
      const history=node('details');
      history.append(node('summary',`${p.contract.title} · 第 ${p.spec.version} 版 · ${planStates[p.state]}`));
      scheduleTable(history,p.items);
      state.content.append(history);
    }
    const choices=[];
    if(state.actor===registrar){
      for(const x of requests.filter(x=>x.state==='pending'&&x.plan.contract.current===x.plan.key)){
        choices.push({key:x.key,p:x.plan,x,action:'billing.register'});
      }
    }else for(const p of ps.filter(p=>p.contract.confirmation==='confirmed')){
      if(p.state==='draft'&&p.preview&&p.spec.previous===p.contract.current&&plans.get(p.contract.current)?.state!=='requested'){
        choices.push({key:p.key,p,action:'billing.generate'});
      }else if(p.state==='generated'&&p.contract.current===p.key)choices.push({key:p.key,p,action:'billing.request'});
    }
    if(!choices.length){
      state.status.textContent=state.actor===registrar?'当前没有待登记期次。':'当前没有可办理的计划。';
      return;
    }
    const menu=node('select'),box=node('div');
    option(menu,'请选择事项','');
    for(const item of choices)option(menu,`${actions[item.action]} · ${item.p.contract.title} · 第 ${item.p.spec.version} 版${item.x?` · 第 ${item.x.item.number} 期`:''}`,item.key);
    state.content.append(field('办理事项',menu),box);
    state.status.textContent='选择需要办理的计划或期次。';
    let previous='';
    menu.addEventListener('change',()=>{
      if(state.current?.dirty&&!window.confirm('切换事项会清除当前输入，继续吗？')){menu.value=previous;return;}
      previous=menu.value;state.current=undefined;box.replaceChildren();
      const choice=choices.find(item=>item.key===menu.value);
      if(choice)showEditor(state,box,choice);
    });
  }
  function showEditor(state,box,choice){
    const {p,x,action}=choice,previous=action==='billing.generate'&&state.data.plans.get(p.spec.previous);
    const max=today(),min=previous?.generated||(action==='billing.request'?p.generated:'');
    const date=node('input');date.type='date';date.max=max;if(min)date.min=min;date.value=max;
    const current={...choice,previous,date,min,max,dirty:false};
    date.addEventListener('change',()=>{current.dirty=true;});
    box.append(node('h3',actions[action]),field('业务日期',date));
    if(x){
      const date=node('input'),reference=node('input');
      date.type='date';date.max=max;date.value=max;reference.type='text';reference.maxLength=255;
      date.addEventListener('change',()=>{current.dirty=true;});
      reference.addEventListener('input',()=>{current.dirty=true;});
      scheduleTable(box,[x.item]);
      box.append(node('p',`完成后累计登记 ${fixed(p.contract.registered+x.item.amounts[0])}，合同总额 ${fixed(p.contract.total)}。`),
        field('内部登记日',date),field('内部参考号',reference));
      current.registration={date,reference};
    }else{
      if(previous)box.append(node('p',`本操作将以第 ${p.spec.version} 版替代当前第 ${previous.spec.version} 版，旧排期仍可查。`));
      scheduleTable(box,action==='billing.generate'?p.preview.items:p.items);
      box.append(node('p',`间隔 ${p.preview.interval} 个月。前期金额按分取整，末期承接余数。`));
      if(action==='billing.request')box.append(node('p','整组内部申请生成后，当前计划不可换版。'));
    }
    state.current=current;
    state.status.textContent='核对金额和版本后保存申请。';
  }

  const clear=row=>{for(const key of inputs)row[key].value='';};
  function create(event){
    screen=undefined;
    if(!supports(event.record))return event;
    clear(event.record);
    for(const field of [...inputs,...results])kintone.app.record.setFieldShown(field,false);
    const actor=kintone.getLoginUser().code,root=panel('合同分期开票与内部登记');
    if(!root)return event;
    if(![planner,registrar].includes(actor)){root.append(node('p','当前账号没有此样本的业务角色。'));return event;}
    const button=node('button','重新读取'),status=node('p'),content=node('div');
    button.type='button';status.setAttribute('role','status');
    const state={actor,status,content,ticket:0};screen=state;
    button.addEventListener('click',()=>{if(!state.current?.dirty||window.confirm('重新读取会清除当前输入，继续吗？'))return load(state);});
    root.append(button,status,content);load(state);
    return event;
  }
  function submit(event){
    if(!supports(event.record))return event;
    clear(event.record);
    const state=screen,s=state?.current;
    const fail=message=>{event.error=message;if(state)state.status.textContent=message;return event;};
    if(!s||state.actor!==kintone.getLoginUser().code)return fail('请先选择并核对办理事项。');
    const day=s.date.value;
    if(!dateValid(day)||day<s.min||day>s.max)return fail('业务日期超出有效范围。');
    const registered=s.registration?.date.value||'', reference=s.registration?.reference.value.trim()||'';
    if(s.x&&(!dateValid(registered)||registered>day||!reference||[...reference].length>255)){
      return fail('请填写有效的登记日和内部参考号。');
    }
    const values={action:s.action,contract_id:s.p.contract.id,contract_revision:s.p.contract.revision,plan_id:s.p.id,plan_revision:s.p.revision,
      previous_revision:s.previous?.revision||'',registration_id:s.x?.id||'',registration_revision:s.x?.revision||'',
      business_date:day,registered_date:registered,registration_reference:reference};
    for(const [key,value] of Object.entries(values))event.record[key].value=value;
    return event;
  }

  function detail(event){
    screen=undefined;
    if(!supports(event.record))return event;
    for(const field of [...inputs,...results])kintone.app.record.setFieldShown(field,false);
    const action=val(event.record,'action'),root=panel(actions[action]||'分期开票申请'),status=val(event.record,'result_status');
    if(!root)return event;
    root.append(node('p',status||'申请已登记。刷新此页查看处理结果。'));
    const actor=kintone.getLoginUser().code;
    if(val(event.record,'Created_by')?.code!==actor||val(event.record,'$revision')!=='2'||
      !/^[0-9a-f]{64}$/.test(val(event.record,'result_operation_key')||''))return event;
    const registering=action==='billing.register',recordId=val(event.record,registering?'registration_id':'plan_id');
    const href=`${origin}/k/${registering?'93':'92'}/show#record=${recordId}`;
    if(id(recordId)&&Object.hasOwn(planSpec,val(event.record,'result_plan_key'))&&val(event.record,'result_link')===href){
      const link=node('a',registering?'查看该期内部登记':'查看分期计划');link.href=href;root.append(link);
    }
    if(status?.startsWith('未处理：')){
      const link=node('a','重新核对并申请');link.href=`${origin}/k/${appId()}/edit`;root.append(link);
    }
    return event;
  }
  kintone.events.on('app.record.create.show',create);
  kintone.events.on('app.record.create.submit',submit);
  kintone.events.on('app.record.detail.show',detail);
}());
