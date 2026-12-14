(function () {
  'use strict';

  const origin = 'https://ndxlpzp2vhiq.cybozu.com';
  if (location.origin !== origin) return;
  const rootId='steward-repair-warranty-entry';
  const cases=['SYN-NATIVE-REPAIR-END','SYN-NATIVE-REPAIR-LATE'];
  const rounds={
    ad2004b9de843d9b0abf286a3117ed874bededa30587e8dba0892a47b7645378:'1',
    '075e8f7e0ef63d3098535446c9b9959731cf5a41236d72b1ccdddac79a6503c4':'2',
  };
  const receiver='steward_test_requester', preparer='steward_test_operator';
  const actions={'repair.register':'登记保修','parts.prepare':'准备配件','parts.confirm':'确认配件'};
  const roundStates={draft:'待准备',prepared:'待确认',confirmed:'已确认'};
  const policyResults={in_warranty:'保内',out_of_warranty:'保外'};
  const inputs=['action','repair_case_id','repair_case_revision','round_id','round_revision','business_date','checked_lines_json'];
  const results=['result_status','result_operation_key','result_case_key','result_link'];
  const caseFields=['$id','$revision','record_key','product_name','serial_number','purchase_date','warranty_years','accepted_date',
    'state','warranty_end_date','warranty_result','registered_date'];
  const roundFields=['$id','$revision','record_key','case_key','round_number','state','prepared_date','confirmed_date','part_lines'];
  const id=value=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value);
  const val=(row,key)=>row?.[key]?.value;
  const appId=()=>String(kintone.app.getId());
  const supports=row=>[...inputs,...results].every(key=>row?.[key])&&id(appId())&&!['83','84','85'].includes(appId());
  const today=()=>new Date(Date.now()+8*60*60*1000).toISOString().slice(0,10);
  let screen;

  function node(tag,text){
    const result=document.createElement(tag);
    if(text)result.textContent=text;
    return result;
  }
  function label(text,control){
    const element=node('label');
    element.append(node('span',text),control);
    return element;
  }
  function option(select,text,key){
    const item=node('option',text);
    item.value=key;
    select.append(item);
  }

  function panel(title){
    document.getElementById(rootId)?.remove();
    const host=kintone.app.record.getHeaderMenuSpaceElement();
    if(!host)return;
    const root=node('section'),style=node('style');
    root.id=rootId;
    style.textContent=`
#steward-repair-warranty-entry{box-sizing:border-box;width:min(970px,100%);margin:12px 0;padding:18px 20px;border:1px solid #bdcdc8;border-radius:8px;background:#f4f9f7;color:#1c3b37;line-height:1.5}
#steward-repair-warranty-entry h2,#steward-repair-warranty-entry h3{margin:0 0 9px}
#steward-repair-warranty-entry p{margin:8px 0;white-space:normal}
#steward-repair-warranty-entry table{width:100%;border-collapse:collapse;text-align:left;margin:10px 0}
#steward-repair-warranty-entry th,#steward-repair-warranty-entry td{padding:6px 8px;border-bottom:1px solid #d5e2dc;white-space:normal}
#steward-repair-warranty-entry label{display:inline-flex;align-items:center;flex-wrap:wrap;gap:8px;margin:8px 12px 8px 0}
#steward-repair-warranty-entry label span{flex-shrink:0}
#steward-repair-warranty-entry input,#steward-repair-warranty-entry select,#steward-repair-warranty-entry button{font:inherit;padding:5px 7px;color:inherit}
#steward-repair-warranty-entry input[type=text]{box-sizing:border-box;width:min(125px,100%)}
#steward-repair-warranty-entry [role=status]{font-weight:600}
#steward-repair-warranty-entry a{display:inline-block;margin-right:16px}`;
    root.append(style,node('h2',title));host.append(root);
    return root;
  }

  function table(headings,rows){
    const result=node('table'),head=node('thead'),header=node('tr'),body=node('tbody');
    for(const title of headings){const th=node('th',title);th.scope='col';header.append(th);}
    head.append(header);
    for(const row of rows){
      const tr=node('tr');
      for(const value of row){const td=node('td');td.append(value);tr.append(td);}
      body.append(tr);
    }
    result.append(head,body);
    return result;
  }

  function validDate(text){
    if(typeof text!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(text)||text<'1900-01-01'||text>'2200-12-31')return false;
    const parsed=new Date(text+'T00:00:00Z');
    return !Number.isNaN(parsed.valueOf())&&parsed.toISOString().slice(0,10)===text;
  }
  function expiry(date,years){
    const [year,month,day]=date.split('-').map(Number);
    const target=year+Number(years);
    const last=new Date(Date.UTC(target,month,0)).getUTCDate();
    return [target,month,Math.min(last,day)].map(value=>String(value).padStart(2,'0')).join('-');
  }
  function quantity(text){
    if(typeof text!=='string'||!/^(0|[1-9][0-9]{0,8})(\.[0-9]{1,3})?$/.test(text))return null;
    const [whole,fraction='']=text.split('.');
    const scaled=BigInt(whole)*1000n+BigInt(fraction.padEnd(3,'0'));
    return scaled>0n&&scaled<=999999999000n?`${whole}.${fraction.padEnd(3,'0')}`:null;
  }

  const filter=keys=>keys.map(key=>`record_key = "${key}"`).join(' or ')+` limit ${keys.length+1}`;
  async function query(app,query,fields){
    const result=await kintone.api(kintone.api.url('/k/v1/records.json',true),'GET',{app,query,fields,totalCount:true});
    if(!Array.isArray(result?.records)||result.totalCount!==String(result.records.length))throw new Error('incomplete');
    return result.records;
  }

  function readCase(raw){
    const result={key:val(raw,'record_key'),id:val(raw,'$id'),revision:val(raw,'$revision'),product:val(raw,'product_name'),
      serial:val(raw,'serial_number'),purchase:val(raw,'purchase_date'),years:val(raw,'warranty_years'),accepted:val(raw,'accepted_date'),
      state:val(raw,'state'),registered:val(raw,'registered_date')||'',actual:val(raw,'warranty_result'),end:val(raw,'warranty_end_date')||''};
    if(!cases.includes(result.key)||![result.id,result.revision].every(id)||!result.product||!result.serial||
      !validDate(result.purchase)||!validDate(result.accepted)||result.accepted<result.purchase||
      !/^(0|[1-9]|1\d|20)$/.test(result.years)||!['unregistered','registered'].includes(result.state))throw new Error('case');
    result.calculated=expiry(result.purchase,result.years);
    result.outcome=result.accepted<=result.calculated?'in_warranty':'out_of_warranty';
    if(!validDate(result.calculated)||(result.state==='registered'
      ? !validDate(result.registered)||result.registered<result.accepted||result.end!==result.calculated||result.actual!==result.outcome
      : result.end||result.registered||result.actual!=='unknown'))throw new Error('warranty result');
    return result;
  }

  function readRound(raw,repairs){
    const key=val(raw,'record_key'),c=repairs.get(val(raw,'case_key')),rawLines=val(raw,'part_lines');
    const data={key,c,id:val(raw,'$id'),revision:val(raw,'$revision'),number:val(raw,'round_number'),
      state:val(raw,'state'),prepared:val(raw,'prepared_date')||'',confirmed:val(raw,'confirmed_date')||''};
    if(!Object.hasOwn(rounds,key)||rounds[key]!==data.number||c?.key!==cases[0]||![data.id,data.revision].every(id)||
      !Object.hasOwn(roundStates,data.state)||!Array.isArray(rawLines)||rawLines.length<1||rawLines.length>10||
      (data.state==='draft'?data.prepared||data.confirmed:!validDate(data.prepared)||c.state!=='registered')||
      (data.state==='confirmed'?!validDate(data.confirmed)||data.confirmed<data.prepared:data.confirmed))throw new Error('round');
    data.lines=rawLines.map(({value:line})=>{
      const row={ key:val(line,'line_key'),code:val(line,'part_code'),model:val(line,'part_model')||'',name:val(line,'part_name'),
        demand:quantity(val(line,'quantity')),prepared:quantity(val(line,'prepared_quantity')) };
      if(!row.key||!row.code||!row.name||!row.demand||(data.state==='draft'?
        ['prepared_part_code','prepared_part_model','prepared_part_name','prepared_quantity'].some(key=>Boolean(val(line,key))):
        row.prepared!==row.demand||val(line,'prepared_part_code')!==row.code||(val(line,'prepared_part_model')||'')!==row.model||
        val(line,'prepared_part_name')!==row.name))throw new Error('part');
      return row;
    });
    if(new Set(data.lines.map(row=>row.key)).size!==data.lines.length)throw new Error('duplicate');
    return data;
  }

  function unchanged(before,after){
    return before.length===after.length&&after.every(row=>before.some(previous=>
      val(previous,'$id')===val(row,'$id')&&val(previous,'$revision')===val(row,'$revision')));
  }
  async function load(state){
    const ticket=++state.ticket;
    state.current=undefined;
    state.content.replaceChildren();
    state.status.textContent='正在核对案件与配件快照…';
    try{
      const raw=await query(83,filter(cases),caseFields);
      const caseList=raw.map(readCase),repairs=new Map(caseList.map(item=>[item.key,item]));
      const roundList=(await query(84,filter(Object.keys(rounds)),roundFields)).map(row=>readRound(row,repairs));
      const confirm=await query(83,filter(cases),caseFields);
      if(caseList.length!==2||repairs.size!==2||new Set(caseList.map(item=>item.id)).size!==2||
        roundList.length!==2||new Set(roundList.map(item=>item.key)).size!==2||
        new Set(roundList.map(item=>item.id)).size!==2||!unchanged(raw,confirm))throw new Error('set');
      if(screen!==state||ticket!==state.ticket)return;
      render(state,caseList,roundList.sort((a,b)=>a.number.localeCompare(b.number)));
    }catch{
      if(screen===state&&ticket===state.ticket)state.status.textContent='案件或配件快照无法完整核对，请重新读取。';
    }
  }

  function render(state,caseList,roundList){
    state.content.append(node('h3','保修依据'),table(['设备及序列号','购机日','受理日','到期日','判定'],caseList.map(c=>
      [`${c.product} · ${c.serial}`,c.purchase,c.accepted,c.calculated,`${c.state==='registered'?'已登记':'预计'}${policyResults[c.outcome]}`]
    )),node('p','按保修年数计算到期日，闰日按当月月底截日。受理日在到期日当天仍保内。'),
    node('h3','配件轮次'),table(['案件','轮次','状态','准备日期','确认日期'],roundList.map(r=>
      [r.c.product,`第 ${r.number} 轮`,roundStates[r.state],r.prepared||'—',r.confirmed||'—']
    )));
    const options=[];
    if(state.actor===receiver){
      for(const c of caseList.filter(c=>c.state==='unregistered'))options.push({action:'repair.register',c,key:c.key});
      for(const r of roundList.filter(r=>r.state==='prepared'))options.push({action:'parts.confirm',c:r.c,r,key:r.key});
    }else{
      for(const r of roundList.filter(r=>r.state==='draft'&&r.c.state==='registered'))options.push({action:'parts.prepare',c:r.c,r,key:r.key});
    }
    if(!options.length){
      state.status.textContent=state.actor===preparer?'当前没有待准备轮次。配件准备从已登记的案件开始。':'当前没有待登记案件或待确认轮次。';
      return;
    }
    const select=node('select'),detail=node('div');
    option(select,'请选择本次操作','');
    for(const item of options)option(select,`${actions[item.action]} · ${item.c.product}${item.r?` · 第 ${item.r.number} 轮`:''}`,item.key);
    select.value='';
    state.content.append(label('办理事项',select),detail);
    state.status.textContent='选择需要办理的案件或轮次。';
    let previous='';
    select.addEventListener('change',()=>{
      if(state.current?.dirty&&!window.confirm('切换事项会清除当前输入，继续吗？')){select.value=previous;return;}
      previous=select.value;
      state.current=undefined;
      detail.replaceChildren();
      const item=options.find(item=>item.key===select.value);
      if(item)showDetail(state,detail,item);
    });
  }

  function showDetail(state,host,item){
    const {action,c,r}=item,max=today(),min=[c.accepted,c.registered,r?.prepared||''].sort().at(-1);
    const date=node('input');
    date.type='date';date.min=min;date.max=max;date.value=max;
    host.append(node('h3',actions[action]),label('业务日期',date));
    const current={...item,date,min,max,dirty:false};
    date.addEventListener('change',()=>{current.dirty=true;});
    if(action==='repair.register'){
      host.append(node('p',`受理日 ${c.accepted} · 到期日 ${c.calculated} · 预计${policyResults[c.outcome]}`));
    }else if(action==='parts.prepare'){
      host.append(table(['来源行','代码','型号及名称','需求数量'],r.lines.map(line=>[
        line.key,line.code,`${line.model} · ${line.name}`,line.demand
      ])));
    }else{
      host.append(node('p','请逐行填写实物代码和数量。'));
      current.controls=r.lines.map(line=>{
        const code=node('input'),qty=node('input');
        code.type='text';code.maxLength=128;code.setAttribute('aria-label',line.key+'实际代码');
        qty.type='text';qty.inputMode='decimal';qty.maxLength=13;qty.setAttribute('aria-label',line.key+'实际数量');
        for(const input of [code,qty])input.addEventListener('input',()=>{current.dirty=true;});
        return {line,code,qty};
      });
      host.append(table(['来源行','准备代码及型号','准备数量','实际代码','实际数量'],
        current.controls.map(({line,code,qty})=>[line.key,`${line.code} · ${line.model} · ${line.name}`,line.prepared,code,qty])));
    }
    state.current=current;
    state.status.textContent='核对本次事项后保存申请。';
  }

  function clear(record){for(const field of inputs)record[field].value='';}
  function create(event){
    screen=undefined;
    if(!supports(event.record))return event;
    clear(event.record);
    for(const field of [...inputs,...results])kintone.app.record.setFieldShown(field,false);
    const actor=kintone.getLoginUser().code,root=panel('维修保修与配件');
    if(!root)return event;
    if(![receiver,preparer].includes(actor)){root.append(node('p','当前账号没有此样本的业务角色。'));return event;}
    const button=node('button','重新读取'),status=node('p'),content=node('div');
    button.type='button';status.setAttribute('role','status');
    const state={actor,status,content,ticket:0};
    screen=state;
    button.addEventListener('click',()=>{if(!state.current?.dirty||window.confirm('重新读取会清除当前输入，继续吗？'))return load(state);});
    root.append(button,status,content);
    load(state);
    return event;
  }

  function submit(event){
    if(!supports(event.record))return event;
    clear(event.record);
    const state=screen,current=state?.current;
    const fail=message=>{event.error=message;if(state)state.status.textContent=message;return event;};
    if(!current||state.actor!==kintone.getLoginUser().code)return fail('请先选择需要办理的案件或轮次。');
    const {action,c,r,date,min,max}=current;
    if(!validDate(date.value)||date.value<min||date.value>max)return fail('业务日期超出有效范围，请重新核对。');
    const checked=[];
    for(const {line,code,qty} of current.controls||[]){
      const actual=quantity(qty.value.trim());
      if(code.value!==line.code||actual!==line.prepared)return fail(`请核对 ${line.key} 的实际代码和数量。`);
      checked.push({line_key:line.key,part_code:code.value,quantity:actual});
    }
    const values={action,repair_case_id:c.id,repair_case_revision:c.revision,round_id:r?.id||'',round_revision:r?.revision||'',
      business_date:date.value,checked_lines_json:checked.length?JSON.stringify(checked):''};
    for(const [key,value] of Object.entries(values))event.record[key].value=value;
    return event;
  }

  function detail(event){
    screen=undefined;
    if(!supports(event.record))return event;
    for(const field of [...inputs,...results])kintone.app.record.setFieldShown(field,false);
    const action=val(event.record,'action'),root=panel(actions[action]||'维修协作申请'),status=val(event.record,'result_status');
    if(!root)return event;
    root.append(node('p',status||'申请已登记。刷新此页查看处理结果。'));
    const actor=kintone.getLoginUser().code;
    if(val(event.record,'Created_by')?.code!==actor||val(event.record,'$revision')!=='2'||
      !/^[a-f0-9]{64}$/.test(val(event.record,'result_operation_key')||''))return event;
    const registering=action==='repair.register';
    const target=val(event.record,registering?'repair_case_id':'round_id'),href=`${origin}/k/${registering?'83':'84'}/show#record=${target}`;
    if(id(target)&&cases.includes(val(event.record,'result_case_key'))&&val(event.record,'result_link')===href){
      const link=node('a',registering?'查看保修依据':'查看该轮配件快照');link.href=href;root.append(link);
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
