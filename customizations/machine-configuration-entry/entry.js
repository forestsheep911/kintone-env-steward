(function () {
  'use strict';

  const origin='https://ndxlpzp2vhiq.cybozu.com';
  if(location.origin!==origin)return;
  const rootId='steward-machine-configuration-entry',ruleset='SYN-NATIVE-MACHINE-R1';
  const modelKeys=['SYN-NATIVE-MACHINE-A','SYN-NATIVE-MACHINE-B'];
  const componentKeys=['SYN-NATIVE-COMP-CAB','SYN-NATIVE-COMP-CTRL','SYN-NATIVE-COMP-PUMP'];
  const candidates={
    'SYN-NATIVE-CFG-V1':{label:'标准方案 · 第 1 版',family:'SYN-NATIVE-CFG-GOOD',version:'1'},
    'SYN-NATIVE-CFG-V2':{label:'标准方案 · 第 2 版',family:'SYN-NATIVE-CFG-GOOD',version:'2',previous:'SYN-NATIVE-CFG-V1',previousState:'frozen'},
    'SYN-NATIVE-CFG-REVIEW':{label:'核对方案 · 第 1 版',family:'SYN-NATIVE-CFG-REVIEW',version:'1'},
    'SYN-NATIVE-CFG-REVIEW-V2':{label:'核对方案 · 整改版',family:'SYN-NATIVE-CFG-REVIEW',version:'2',
      previous:'SYN-NATIVE-CFG-REVIEW',previousState:'checked_fail'},
  };
  const id=value=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value);
  const val=(row,key)=>row?.[key]?.value;
  const designer='steward_test_requester',reviewer='steward_test_operator';
  const actions={'configuration.submit':'登记草案','configuration.check':'检查相容性','configuration.freeze':'冻结配置'};
  const statuses={draft:'草案',checked_pass:'检查通过',checked_fail:'需整改',frozen:'已冻结'};
  const kinds={standard:'标准件',option:'选配件'};
  const issues={zero_quantity:'计算数量为零',incompatible_model:'不适用当前机型',prohibited_combination:'禁止组合',
    tax_rate_missing:'含税须填写税率',tax_rate_unexpected:'不含税时税率须留空'};
  const inputs=['action','configuration_key','configuration_id','configuration_revision','business_date','rules_basis','draft_json'];
  const results=['result_status','result_operation_key','result_configuration_key','result_link'];
  const appId=()=>String(kintone.app.getId());
  const supports=row=>[...inputs,...results].every(key=>row?.[key])&&id(appId())&&!['86','87','88','89','90'].includes(appId());
  const today=()=>new Date(Date.now()+8*60*60*1000).toISOString().slice(0,10);
  const masterFields=['$id','$revision','record_key','ruleset_key'];
  const cfgFields=[...masterFields,'configuration_key','version_number','previous_configuration_key','model_key','machine_count',
    'tax_mode','tax_rate','state','checked_date','frozen_date','issue_count','selections'];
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
#steward-machine-configuration-entry{box-sizing:border-box;width:min(990px,100%);margin:12px 0;padding:18px 20px;border:1px solid #bdcbd9;border-radius:8px;background:#f5f8fc;color:#203b54;line-height:1.5}
#steward-machine-configuration-entry h2,#steward-machine-configuration-entry h3{margin:0 0 8px}
#steward-machine-configuration-entry p{margin:8px 0;white-space:normal}
#steward-machine-configuration-entry table{width:100%;border-collapse:collapse;text-align:left;margin:9px 0}
#steward-machine-configuration-entry th,#steward-machine-configuration-entry td{padding:6px 8px;border-bottom:1px solid #d5e1ec;white-space:normal}
#steward-machine-configuration-entry label{display:inline-flex;align-items:center;flex-wrap:wrap;gap:8px;margin:7px 12px 7px 0}
#steward-machine-configuration-entry label span{flex-shrink:0}
#steward-machine-configuration-entry input,#steward-machine-configuration-entry button,#steward-machine-configuration-entry select{font:inherit;color:inherit;padding:5px 7px}
#steward-machine-configuration-entry input[type=text]{width:88px}
#steward-machine-configuration-entry [role=status]{font-weight:600}
#steward-machine-configuration-entry details{margin:10px 0}
#steward-machine-configuration-entry a{display:inline-block;margin-right:16px}`;
    root.append(style,node('h2',title));host.append(root);
    return root;
  }

  function dateValid(input){
    if(typeof input!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(input)||input<'1900-01-01'||input>'2200-12-31')return false;
    const value=new Date(input+'T00:00:00Z');
    return !Number.isNaN(value.valueOf())&&value.toISOString().slice(0,10)===input;
  }
  function scaled(value){
    if(typeof value!=='string'||!/^(0|[1-9][0-9]{0,8})(\.[0-9]{1,3})?$/.test(value))return null;
    const [whole,fraction='']=value.split('.');
    const result=BigInt(whole)*1000n+BigInt(fraction.padEnd(3,'0'));
    return result<=999999999000n?result:null;
  }
  const fixed=value=>`${value/1000n}.${String(value%1000n).padStart(3,'0')}`;
  const countValid=value=>typeof value==='string'&&/^(?:[1-9][0-9]{0,2}|1000)$/.test(value);
  const cfgFilter=Object.keys(candidates).map(key=>`record_key = "${key}"`).join(' or ')+' limit 5';

  async function query(app,query,fields){
    const result=await kintone.api(kintone.api.url('/k/v1/records.json',true),'GET',{app,query,fields,totalCount:true});
    if(!Array.isArray(result?.records)||result.totalCount!==String(result.records.length))throw new Error('incomplete');
    return result.records;
  }

  function identity(row){
    const data={key:val(row,'record_key'),id:val(row,'$id'),revision:val(row,'$revision')};
    if(!data.key||![data.id,data.revision].every(id)||val(row,'ruleset_key')!==ruleset)throw new Error('identity');
    return data;
  }
  function exactKeys(rows,keys){
    if(JSON.stringify(rows.map(row=>row.key).sort())!==JSON.stringify([...keys].sort())||
      new Set(rows.map(row=>row.id)).size!==rows.length)throw new Error('membership');
  }
  function model(row){
    const item={...identity(row),name:val(row,'model_name')};
    if(!item.name||val(row,'active')!=='yes')throw new Error('model');
    return item;
  }
  function component(row){
    const allowed=val(row,'allowed_models'), min=scaled(val(row,'minimum_quantity'));
    const item={...identity(row),name:val(row,'component_name'),min,allowed:allowed?.map(({value:line})=>val(line,'model_key'))};
    if(!item.name||min===null||val(row,'active')!=='yes'||!Array.isArray(item.allowed)||
      item.allowed.some(key=>!modelKeys.includes(key))||new Set(item.allowed).size!==item.allowed.length)throw new Error('component');
    return item;
  }
  function prohibition(row){
    const item={...identity(row),source:val(row,'source_component_key'),blocked:val(row,'prohibited_component_key'),reason:val(row,'reason')};
    if(item.source!==componentKeys[1]||item.blocked!==componentKeys[2]||!item.reason)throw new Error('prohibition');
    return item;
  }

  function readConfig(row){
    const key=val(row,'record_key'),expected=candidates[key],cells=val(row,'selections');
    const record={...identity(row),model:val(row,'model_key'),count:val(row,'machine_count'),state:val(row,'state'),
      check:val(row,'checked_date')||'',freeze:val(row,'frozen_date')||'',issueCount:val(row,'issue_count'),
      taxMode:val(row,'tax_mode'),tax:val(row,'tax_rate')??''};
    if(!Object.hasOwn(candidates,key)||expected.family!==val(row,'configuration_key')||expected.version!==val(row,'version_number')||
      (expected.previous||'')!==(val(row,'previous_configuration_key')||'')||!modelKeys.includes(record.model)||!countValid(record.count)||
      !Object.hasOwn(statuses,record.state)||!Array.isArray(cells)||!['included','excluded'].includes(record.taxMode)||
      (record.tax!==''&&(scaled(record.tax)===null||scaled(record.tax)>100000n))||
      (record.state==='draft'?record.check||record.freeze:!dateValid(record.check))||
      (record.state==='frozen'?!dateValid(record.freeze)||record.freeze<record.check:record.freeze))throw new Error('configuration');
    record.selection=cells.filter(cell=>val(cell.value,'row_kind')==='selection').map(({value:line})=>{
      const item={line:val(line,'line_key'),component:val(line,'component_key'),kind:val(line,'selection_kind'),
        min:scaled(val(line,'minimum_quantity')),amount:scaled(val(line,'calculated_quantity'))};
      if(!item.line||!componentKeys.includes(item.component)||!Object.hasOwn(kinds,item.kind)||
        (record.state==='draft'?item.min!==null||item.amount!==null:item.min===null||item.amount===null))throw new Error('selection');
      return item;
    });
    record.issues=cells.filter(cell=>val(cell.value,'row_kind')==='issue').map(({value:line})=>{
      const item={code:val(line,'error_code'),line:val(line,'selection_line_key')||'',related:val(line,'related_component_key')||'',
        text:val(line,'detail')||''};
      if(!Object.hasOwn(issues,item.code)||item.line&&!record.selection.some(row=>row.line===item.line)||
        item.related&&!componentKeys.includes(item.related))throw new Error('issue');
      return item;
    });
    if(!record.selection.length||new Set(record.selection.map(row=>row.line)).size!==record.selection.length||
      new Set(record.selection.map(row=>row.component)).size!==record.selection.length||
      cells.length!==record.selection.length+record.issues.length||String(record.issues.length)!==record.issueCount||
      (record.state==='checked_fail')!==Boolean(record.issues.length))throw new Error('rows');
    return record;
  }

  async function load(state){
    const request=++state.sequence;
    state.current=undefined;state.data=undefined;state.content.replaceChildren();
    state.status.textContent='正在核对规则与配置版本…';
    const ruleFilter=`ruleset_key = "${ruleset}"`;
    try{
      const models=(await query(86,ruleFilter+' limit 3',[...masterFields,'model_name','active'])).map(model);
      const parts=(await query(87,ruleFilter+' limit 4',[...masterFields,'component_name','minimum_quantity','active','allowed_models'])).map(component);
      const rules=(await query(88,ruleFilter+' limit 2',[...masterFields,'source_component_key','prohibited_component_key','reason'])).map(prohibition);
      const versions=(await query(89,cfgFilter,cfgFields)).map(readConfig);
      exactKeys(models,modelKeys);exactKeys(parts,componentKeys);
      if(rules.length!==1||new Set(versions.map(item=>item.key)).size!==versions.length||new Set(versions.map(item=>item.id)).size!==versions.length||
        versions.some(item=>candidates[item.key].previous&&!versions.some(prior=>prior.key===candidates[item.key].previous)))throw new Error('set');
      if(screen!==state||request!==state.sequence)return;
      const basis=Object.fromEntries(Object.entries({machine_model:models,component:parts,prohibition:rules}).map(([role,rows])=>[
        role,[...rows].sort((a,b)=>a.key.localeCompare(b.key,'en')).map(row=>[row.id,row.revision]),
      ]));
      state.data={models,parts,rules,versions,basis};
      render(state);
    }catch{
      if(screen===state&&request===state.sequence)state.status.textContent='规则集或配置版本无法完整核对，请重新读取。';
    }
  }

  function showConfiguration(host,record,data){
    const model=data?.models.find(item=>item.key===record.model)?.name??record.model;
    const partName=key=>data?.parts.find(item=>item.key===key)?.name??key;
    host.append(node('p',`${model} · ${record.count} 台 · ${record.taxMode==='included'?'含税':'不含税'}${record.tax===''?'':` · 税率 ${fixed(scaled(record.tax))}%`}`),
      table(['选择行','组件','类型','每台最小量','检查用量'],record.selection.map(row=>[
        row.line,partName(row.component),kinds[row.kind],row.min===null?'—':fixed(row.min),row.amount===null?'—':fixed(row.amount),
      ])));
    if(record.issues.length){
      host.append(node('h3','检查发现的问题'),table(['问题','相关选择行','关联组件','原因'],record.issues.map(item=>[
        issues[item.code],item.line||'配置税设置',item.related?partName(item.related):'—',item.text===item.code?'—':item.text,
      ])),node('p','可保留本版检查记录，再登记整改版。'));
    }
  }

  function render(state){
    const {versions,models,parts,rules}=state.data;
    const rulesBox=node('details');
    rulesBox.append(node('summary','查看机型与组件规则'),
      table(['组件','每台最小量','适用机型'],parts.map(part=>[part.name,fixed(part.min),
        part.allowed.length?part.allowed.map(key=>models.find(row=>row.key===key).name).join('、'):'全部样本机型'])),
      node('p',rules[0].reason));
    state.content.append(table(['配置版本','状态','机台数','检查问题数'],Object.entries(candidates).map(([key,candidate])=>{
      const record=versions.find(item=>item.key===key);
      return [candidate.label,record?statuses[record.state]:'待登记',record?.count||'—',record?.state&&record.state!=='draft'?record.issueCount:'—'];
    })),rulesBox);
    const choices=[];
    for(const [key,candidate] of Object.entries(candidates)){
      const record=versions.find(item=>item.key===key);
      if(state.actor===designer&&!record&&(!candidate.previous||versions.some(prior=>prior.key===candidate.previous&&prior.state===candidate.previousState))) {
        choices.push({key,action:'configuration.submit'});
      }else if(record&&state.actor===designer&&record.state!=='frozen'){
        choices.push({key,action:'configuration.check',record});
      }else if(record&&state.actor===reviewer&&record.state==='checked_pass'){
        choices.push({key,action:'configuration.freeze',record});
      }
    }
    if(!choices.length){state.status.textContent=state.actor===reviewer?'当前没有通过检查、可冻结的配置。':'当前没有待登记或待检查的配置。';return;}
    const select=node('select'),content=node('div');
    option(select,'请选择配置和操作','');
    for(const item of choices)option(select,`${actions[item.action]} · ${candidates[item.key].label}`,item.key);
    state.content.append(field('办理事项',select),content);
    state.status.textContent='选择需要办理的配置版本。';
    let previous='';
    select.addEventListener('change',()=>{
      if(state.current?.dirty&&!window.confirm('切换配置会清除当前输入，继续吗？')){select.value=previous;return;}
      previous=select.value;state.current=undefined;content.replaceChildren();
      const chosen=choices.find(item=>item.key===select.value);
      if(chosen)editor(state,content,chosen);
    });
  }

  function draftEditor(state,host,current){
    const model=node('select'),count=node('input'),taxMode=node('select'),tax=node('input'),preview=node('div');
    option(model,'请选择机型','');
    for(const row of state.data.models)option(model,row.name,row.key);
    count.type='text';count.inputMode='numeric';count.maxLength=4;count.value='1';
    option(taxMode,'不含税','excluded');option(taxMode,'含税','included');taxMode.value='excluded';
    tax.type='text';tax.maxLength=7;tax.inputMode='decimal';tax.placeholder='留空';
    const controls=state.data.parts.map(part=>{
      const select=node('select');
      option(select,'未选择','');option(select,'标准件','standard');option(select,'选配件','option');
      select.setAttribute('aria-label',part.name+'选用方式');
      return {part,line:'L'+(componentKeys.indexOf(part.key)+1),select};
    });
    const update=()=>{
      current.dirty=true;
      preview.replaceChildren();
      const selected=controls.filter(row=>Object.hasOwn(kinds,row.select.value));
      if(countValid(count.value)&&selected.length){
        preview.append(table(['组件','选择类别','预计用量'],selected.map(({part,select})=>{
          const amount=part.min*BigInt(count.value);
          return [part.name,kinds[select.value],amount>999999999000n?'超出范围':fixed(amount)];
        })));
      }
    };
    for(const control of [model,count,taxMode,tax,...controls.map(row=>row.select)]){
      control.addEventListener(control===count||control===tax?'input':'change',update);
    }
    host.append(field('机型',model),field('机台数',count),field('税选择',taxMode),field('税率（%）',tax),
      table(['组件','每台最小量','选用方式'],controls.map(({part,select})=>[part.name,fixed(part.min),select])),preview,
      node('p','草案保存后可提交相容性检查。含税时零税率可以明确填写。'));
    current.draft={model,count,taxMode,tax,controls};
  }

  function editor(state,host,item){
    const date=node('input'),max=today(),min=item.record?.check||'';
    date.type='date';date.max=max;if(min)date.min=min;date.value=max;
    const current={...item,date,min,max,dirty:false};
    date.addEventListener('change',()=>{current.dirty=true;});
    host.append(node('h3',`${actions[item.action]} · ${candidates[item.key].label}`),field('业务日期',date));
    if(item.record){
      showConfiguration(host,item.record,state.data);
      if(item.action==='configuration.freeze')host.append(node('p','保存冻结申请后，将复核配置、规则版本和上次检查结果。'));
    }else draftEditor(state,host,current);
    state.current=current;
    state.status.textContent='核对后保存申请。';
  }

  const clear=row=>{for(const code of inputs)row[code].value='';};
  function create(event){
    screen=undefined;
    if(!supports(event.record))return event;
    clear(event.record);
    for(const field of [...inputs,...results])kintone.app.record.setFieldShown(field,false);
    const actor=kintone.getLoginUser().code,root=panel('机型组件相容配置');
    if(!root)return event;
    if(![designer,reviewer].includes(actor)){root.append(node('p','当前账号没有此样本的拟案或复核角色。'));return event;}
    const button=node('button','重新读取'),status=node('p'),content=node('div');
    button.type='button';status.setAttribute('role','status');
    const state={actor,status,content,sequence:0};screen=state;
    button.addEventListener('click',()=>{if(!state.current?.dirty||window.confirm('重新读取会清除当前输入，继续吗？'))return load(state);});
    root.append(button,status,content);load(state);
    return event;
  }

  function submit(event){
    if(!supports(event.record))return event;
    clear(event.record);
    const state=screen,current=state?.current;
    const fail=message=>{event.error=message;if(state)state.status.textContent=message;return event;};
    if(!current||state.actor!==kintone.getLoginUser().code)return fail('请先选择并核对本次配置。');
    const date=current.date.value;
    if(!dateValid(date)||date<current.min||date>current.max)return fail('业务日期超出有效范围。');
    let draft='';
    if(current.draft){
      const {model,count,taxMode,tax,controls}=current.draft;
      const selected=controls.filter(row=>Object.hasOwn(kinds,row.select.value));
      if(!modelKeys.includes(model.value)||!countValid(count.value)||!selected.length)return fail('请选择机型、填写机台数并选用至少一个组件。');
      const rate=scaled(tax.value.trim());
      if(!['included','excluded'].includes(taxMode.value)||tax.value.trim()&&(rate===null||rate>100000n))return fail('税率须为 0 至 100 的数字，最多三位小数。');
      draft=JSON.stringify({model_key:model.value,machine_count:count.value,tax_mode:taxMode.value,tax_rate:rate===null?'':fixed(rate),
        selections:selected.map(row=>({line_key:row.line,component_key:row.part.key,selection_kind:row.select.value}))});
    }
    const values={action:current.action,configuration_key:current.key,configuration_id:current.record?.id||'',
      configuration_revision:current.record?.revision||'',business_date:date,rules_basis:JSON.stringify(state.data.basis),draft_json:draft};
    for(const [key,value] of Object.entries(values))event.record[key].value=value;
    return event;
  }

  function detail(event){
    screen=undefined;
    if(!supports(event.record))return event;
    for(const field of [...inputs,...results])kintone.app.record.setFieldShown(field,false);
    const root=panel(actions[val(event.record,'action')]||'机型组件申请'),status=val(event.record,'result_status');
    if(!root)return event;
    root.append(node('p',status||'申请已登记。刷新此页查看处理结果。'));
    const actor=kintone.getLoginUser().code,key=val(event.record,'configuration_key');
    if(val(event.record,'Created_by')?.code!==actor||val(event.record,'$revision')!=='2'||
      !/^[0-9a-f]{64}$/.test(val(event.record,'result_operation_key')||'')||!Object.hasOwn(candidates,key))return event;
    root.append(node('p',candidates[key].label));
    if(val(event.record,'result_configuration_key')===key){
      const nativeId=val(event.record,'configuration_id');
      query(89,`record_key = "${key}" limit 2`,cfgFields).then(rows=>{
        if(rows.length!==1||!root.isConnected)return;
        const record=readConfig(rows[0]),href=`${origin}/k/89/show#record=${record.id}`;
        if(record.key!==key||nativeId&&(nativeId!==record.id||val(event.record,'result_link')!==href))return;
        const link=node('a','查看配置与历史');link.href=href;root.append(link,node('h3','当前配置结果'));
        showConfiguration(root,record);
      }).catch(()=>{if(root.isConnected)root.append(node('p','暂时无法读取配置结果，请刷新。'));});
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
