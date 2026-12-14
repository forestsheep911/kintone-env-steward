(function () {
  'use strict';

  const origin='https://ndxlpzp2vhiq.cybozu.com';
  if(location.origin!==origin)return;
  const rootId='steward-licensed-quantity-entry';
  const project='SYN-NATIVE-QUANTITY-PROJECT';
  const first='SYN-NATIVE-QUANTITY-V1',next='SYN-NATIVE-QUANTITY-V2';
  const planner='steward_test_requester',reviewer='steward_test_operator';
  const goods=[
    {jan:'4900000100001',key:'aec05ec994f990dd8975acf8d189ac33e9535d1dd7de5845e7915f0ed6478792',line:'L1'},
    {jan:'4900000100002',key:'7c4d36c7c22f2becdceef94a426ed0a57a7886f325c82964af15526638b0d222',line:'L2'},
  ];
  const quantities=['manufacturing_quantity','label_jp','label_cn','label_kr'];
  const labels=['制造数','日本证纸','中国证纸','韩国证纸'];
  const actions={'quantity.submit':'登记拟案','quantity.confirm':'确认首版','quantity.supersede':'替换当前版本'};
  const inputs=['action','decision_key','decision_id','decision_revision','previous_revision','business_date','operands_basis','draft_json'];
  const results=['result_status','result_operation_key','result_decision_key','result_link'];
  const id=value=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value);
  const val=(row,key)=>row?.[key]?.value;
  const appId=()=>String(kintone.app.getId());
  const supports=row=>[...inputs,...results].every(key=>row?.[key])&&id(appId())&&!['95','96','97','98'].includes(appId());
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
#steward-licensed-quantity-entry{box-sizing:border-box;width:min(990px,100%);margin:12px 0;padding:18px 20px;border:1px solid #bdcbd9;border-radius:8px;background:#f5f8fc;color:#203b54;line-height:1.5}
#steward-licensed-quantity-entry h2,#steward-licensed-quantity-entry h3{margin:0 0 8px}
#steward-licensed-quantity-entry p{margin:8px 0;white-space:normal}
#steward-licensed-quantity-entry table{width:100%;border-collapse:collapse;text-align:left;margin:9px 0}
#steward-licensed-quantity-entry th,#steward-licensed-quantity-entry td{padding:6px 8px;border-bottom:1px solid #d5e1ec;white-space:normal}
#steward-licensed-quantity-entry label{display:inline-flex;align-items:center;flex-wrap:wrap;gap:8px;margin:7px 12px 7px 0}
#steward-licensed-quantity-entry label span{flex-shrink:0}
#steward-licensed-quantity-entry input,#steward-licensed-quantity-entry button,#steward-licensed-quantity-entry select{font:inherit;color:inherit;padding:5px 7px}
#steward-licensed-quantity-entry input[type=text]{width:88px}
#steward-licensed-quantity-entry [role=status]{font-weight:600}
#steward-licensed-quantity-entry details{margin:10px 0}
#steward-licensed-quantity-entry a{display:inline-block;margin-right:16px}`;
    root.append(style,node('h2',title));host.append(root);
    return root;
  }

  const selection=(field,value)=>field+' = "'+value+'"';
  const identity=row=>{
    const pair=[val(row,'$id'),val(row,'$revision')];
    if(!pair.every(id))throw new Error('identity');
    return pair;
  };
  const master=['$id','$revision','record_key'];
  const projectFields=[...master,'project_name'];
  const productFields=[...master,'product_name','project_key','jan','quantity_state','current_decision_key',...quantities];
  const decisionFields=[...master,'project_key','chain_key','version_number','predecessor_key','state','confirmed_date','replaced_by_key','items'];

  async function records(app,filter,fields,maximum){
    const response=await kintone.api(kintone.api.url('/k/v1/records.json',true),'GET',{app,query:filter+' limit '+(maximum+1),fields,totalCount:true});
    const rows=response?.records;
    if(!Array.isArray(rows)||rows.length>maximum||String(rows.length)!==response.totalCount||
      new Set(rows.map(row=>identity(row)[0])).size!==rows.length)throw new Error('records');
    return rows;
  }
  function validNumber(value,index){
    return typeof value==='string'&&/^(0|[1-9][0-9]{0,8})$/.test(value)&&(index!==0||value!=='0');
  }
  function validDate(value){
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||value<'1900-01-01'||value>'2200-12-31')return false;
    const date=new Date(value+'T00:00:00Z');
    return Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===value;
  }
  const readNumbers=row=>quantities.map(code=>val(row,code)??'');
  function decision(row){
    const key=val(row,'record_key'),version=key===first?'1':'2',previous=key===first?'':first;
    const state=val(row,'state'),date=val(row,'confirmed_date')||'',replacement=val(row,'replaced_by_key')||'';
    const rows=val(row,'items');
    if(![first,next].includes(key)||val(row,'project_key')!==project||val(row,'chain_key')!==first||
      val(row,'version_number')!==version||(val(row,'predecessor_key')||'')!==previous||
      !['draft','confirmed','superseded'].includes(state)||(state==='draft'?date:!validDate(date))||
      replacement!==(state==='superseded'?next:'')||!Array.isArray(rows)||rows.length!==goods.length)throw new Error('decision');
    const items=goods.map(item=>{
      const matches=rows.map(row=>row.value).filter(row=>val(row,'product_key')===item.key&&val(row,'jan')===item.jan&&val(row,'line_key')===item.line);
      if(matches.length!==1)throw new Error('item');
      const values=readNumbers(matches[0]);
      if(!values.every(validNumber))throw new Error('quantity');
      return values;
    });
    return {key,version,state,date,items,basis:identity(row)};
  }
  function projections(rows,current){
    if(rows.length!==goods.length)throw new Error('products');
    return goods.map((item,index)=>{
      const row=rows.find(row=>val(row,'record_key')===item.key);
      const currentKey=val(row,'current_decision_key')||'',title=val(row,'product_name');
      const values=readNumbers(row);
      if(!row||val(row,'jan')!==item.jan||val(row,'project_key')!==project||!title||currentKey!==(current?.key||'')||
        val(row,'quantity_state')!==(current?'current':'undecided')||
        values.some((value,field)=>value!==(current?.items[index]?.[field]??'')))throw new Error('projection');
      return {title,jan:item.jan,quantities:values,basis:identity(row)};
    });
  }
  function signatures(rows){
    return rows.map(row=>identity(row).join(':')).sort().join(',');
  }
  async function load(state){
    const ticket=++state.ticket;
    state.current=undefined;state.content.replaceChildren();state.status.textContent='正在核对项目、商品与当前版本…';
    const q=selection('project_key',project);
    const byKey=selection('record_key',first)+' or '+selection('record_key',next);
    try{
      const [pr]=await records(95,selection('record_key',project),projectFields,1);
      if(!pr||!val(pr,'project_name')||val(pr,'record_key')!==project)throw new Error('project');
      const initial=await records(96,q,productFields,goods.length);
      const ds=(await records(97,byKey,decisionFields,2)).map(decision);
      const final=await records(96,q,productFields,goods.length);
      const older=ds.find(d=>d.key===first),newer=ds.find(d=>d.key===next);
      if(signatures(initial)!==signatures(final)||new Set(ds.map(d=>d.key)).size!==ds.length||
        (newer&&(newer.state==='confirmed'?older?.state!=='superseded':newer.state!=='draft'||older?.state!=='confirmed'))||
        (older?.state==='superseded'&&newer?.state!=='confirmed'))throw new Error('version');
      const current=ds.find(d=>d.state==='confirmed');
      const products=projections(final,current);
      if(screen!==state||state.ticket!==ticket)return;
      state.data={title:val(pr,'project_name'),products,older,newer,current,basis:[identity(pr),...products.map(p=>p.basis)]};
      render(state);
    }catch{if(screen===state&&state.ticket===ticket)state.status.textContent='商品、数量或版本无法完整核对，请重新读取。';}
  }

  function render(state){
    const {title,products,older,newer,current}=state.data;
    const status={draft:'待复核',confirmed:'当前版',superseded:'已替换'};
    state.content.append(node('h3',title),
      table(['商品','JAN',...labels],products.map(p=>[p.title,p.jan,...p.quantities.map(value=>value||'—')])));
    for(const d of [older,newer].filter(Boolean)){
      const details=node('details');
      details.append(node('summary',`第 ${d.version} 版 · ${status[d.state]}`),
        table(['商品',...labels],products.map((p,i)=>[p.title,...d.items[i]])));
      state.content.append(details);
    }
    const d=state.actor===planner?(!older?{key:first,version:'1'}:!newer&&current?.key===first?{key:next,version:'2'}:null)
      :[older,newer].find(item=>item?.state==='draft');
    if(!d){state.status.textContent=state.actor===planner?'当前没有可登记的新版本。':'当前没有待复核的版本。';return;}
    const action=state.actor===planner?'quantity.submit':d.key===first?'quantity.confirm':'quantity.supersede';
    const menu=node('select'),box=node('div');
    option(menu,'请选择事项','');option(menu,`${actions[action]} · 第 ${d.version} 版`,d.key);
    menu.addEventListener('change',()=>{
      if(state.current?.dirty&&!window.confirm('离开会清除当前输入，继续吗？')){menu.value=d.key;return;}
      state.current=undefined;box.replaceChildren();
      if(menu.value===d.key)edit(state,box,d,action);
    });
    state.content.append(field('办理事项',menu),box);
    state.status.textContent='请选择办理事项。';
  }

  function edit(state,box,d,action){
    const {products,older}=state.data,previous=d.key===next?older:null;
    const date=node('input');date.type='date';date.max=today();date.value=date.max;
    if(previous?.date)date.min=previous.date;
    const selected={d,action,date,previous,dirty:false};
    date.addEventListener('change',()=>{selected.dirty=true;});
    box.append(node('h3',actions[action]),field('业务日期',date));
    if(action==='quantity.submit'){
      selected.entries=products.map((p,index)=>quantities.map((code,col)=>{
        const input=node('input');input.type='text';input.inputMode='numeric';input.maxLength=9;
        input.value=previous?.items[index]?.[col]??'';
        input.setAttribute('aria-label',p.title+' '+labels[col]);
        input.addEventListener('input',()=>{selected.dirty=true;});
        return input;
      }));
      box.append(node('p','制造数填写正整数，三地证纸数可填写 0。'),
        table(['商品','JAN',...labels],products.map((p,i)=>[p.title,p.jan,...selected.entries[i]])));
    }else{
      const rows=products.map((p,i)=>[p.title,p.jan,...d.items[i].map((value,j)=>{
        const prior=previous?.items[i]?.[j];
        if(prior===undefined)return value;
        const delta=BigInt(value)-BigInt(prior);
        return `${prior} → ${value}（${delta>0n?'+':''}${delta}）`;
      })]);
      if(previous)box.append(node('p','确认后，商品当前数量替换为第 2 版的绝对值。第 1 版可继续查阅。'));
      box.append(table(['商品','JAN',...labels],rows));
    }
    state.current=selected;
    state.status.textContent='请核对商品和四项数量，再保存申请。';
  }

  const clear=row=>{for(const key of inputs)row[key].value='';};
  function create(event){
    screen=undefined;
    if(!supports(event.record))return event;
    clear(event.record);
    for(const field of [...inputs,...results])kintone.app.record.setFieldShown(field,false);
    const actor=kintone.getLoginUser().code,root=panel('授权商品数量拟案与复核');
    if(!root)return event;
    if(![planner,reviewer].includes(actor)){root.append(node('p','当前账号没有此样本的业务角色。'));return event;}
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
    if(!validDate(day)||day>today()||day<(s.previous?.date||''))return fail('业务日期超出有效范围。');
    const values=s.entries?.map(row=>row.map(input=>input.value.trim()));
    if(values?.some(row=>!row.every(validNumber)))return fail('请逐项填整数。制造数须大于 0，证纸数可为 0。');
    const payload={action:s.action,decision_key:s.d.key,decision_id:s.d.basis?.[0]||'',decision_revision:s.d.basis?.[1]||'',
      previous_revision:s.previous?.basis[1]||'',business_date:day,operands_basis:JSON.stringify(state.data.basis),
      draft_json:values?JSON.stringify(values.map(row=>Object.fromEntries(quantities.map((code,i)=>[code,row[i]])))):''};
    for(const [key,value] of Object.entries(payload))event.record[key].value=value;
    return event;
  }
  function detail(event){
    screen=undefined;
    if(!supports(event.record))return event;
    for(const field of [...inputs,...results])kintone.app.record.setFieldShown(field,false);
    const action=val(event.record,'action'),root=panel(actions[action]||'授权商品数量申请'),status=val(event.record,'result_status');
    if(!root)return event;
    root.append(node('p',status||'申请已登记。刷新此页查看处理结果。'));
    const actor=kintone.getLoginUser().code,result=val(event.record,'result_decision_key'),recordId=val(event.record,'decision_id');
    if(val(event.record,'Created_by')?.code!==actor||val(event.record,'$revision')!=='2'||
      !/^[0-9a-f]{64}$/.test(val(event.record,'result_operation_key')||''))return event;
    const href=`${origin}/k/97/show#record=${recordId}`;
    if(id(recordId)&&[first,next].includes(result)&&val(event.record,'result_link')===href){
      const link=node('a','查看决策版本');link.href=href;root.append(link);
    }
    const link=node('a',status?.startsWith('未处理：')?'重新核对并申请':'返回数量工作台');
    link.href=`${origin}/k/${appId()}/edit`;root.append(link);
    return event;
  }
  kintone.events.on('app.record.create.show',create);
  kintone.events.on('app.record.create.submit',submit);
  kintone.events.on('app.record.detail.show',detail);
}());
