(function () {
  'use strict';

  const origin = 'https://ndxlpzp2vhiq.cybozu.com';
  if (location.origin !== origin) return;
  const rootId = 'steward-demo-loan-entry';
  const equipmentKeys = { 'SYN-NATIVE-DEMO-A': 'SYN-DEMO-SN-A01', 'SYN-NATIVE-DEMO-B': 'SYN-DEMO-SN-B02' };
  const [a, b] = Object.values(equipmentKeys);
  const knownLoans = { 'SYN-NATIVE-LOAN-A': [a], 'SYN-NATIVE-LOAN-PAIR': [a,b],
    'SYN-NATIVE-LOAN-B': [b], 'SYN-NATIVE-LOAN-A-NEXT': [a] };
  const actions = { steward_test_requester: 'loan.issue', steward_test_operator: 'loan.return' };
  const titles = { 'loan.issue': '样机借出', 'loan.return': '样机归还' };
  const modes = { external: '普通外借', deployment: '长期投放' };
  const states = { available: '可借', external: '外借中', deployed: '投放中' };
  const inputs = ['action','loan_id','loan_revision','equipment_basis','effective_date'];
  const results = ['result_status','result_operation_key','result_loan_key','result_link'];
  const loanFields = ['$id','$revision','record_key','borrower_label','purpose','lending_type','issue_location','state','issued_date','returned_date','items'];
  const equipmentFields = ['$id','$revision','record_key','serial_number','model_name','home_location','state',
    'available_quantity','active_loan_key','last_issue_date','last_return_date'];
  const id = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
  const val = (row, code) => row?.[code]?.value;
  const appId = () => String(kintone.app.getId());
  const supports = record => [...inputs, ...results].every(key => record?.[key]) && id(appId()) &&
    !['80','81','82'].includes(appId());
  const today = () => new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0,10);
  let screen;

  function node(tag, content) {
    const result = document.createElement(tag);
    if (content) result.textContent = content;
    return result;
  }

  function label(text, control) {
    const result = node('label');
    result.append(node('span',text),control);
    return result;
  }

  function option(select, text, key) {
    const element = node('option',text);
    element.value = key;
    select.append(element);
  }

  function dateValid(date) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '1900-01-01' || date > '2200-12-31') return false;
    const parsed = new Date(date + 'T00:00:00Z');
    return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0,10) === date;
  }

  function panel(title) {
    document.getElementById(rootId)?.remove();
    const host = kintone.app.record.getHeaderMenuSpaceElement();
    if (!host) return;
    const root = node('section'), style = node('style');
    root.id = rootId;
    style.textContent = `
#steward-demo-loan-entry{box-sizing:border-box;width:min(940px,100%);margin:12px 0;padding:18px 20px;border:1px solid #b9c9d2;border-radius:8px;background:#f4f8fa;color:#193947;line-height:1.5}
#steward-demo-loan-entry h2,#steward-demo-loan-entry h3{margin:0 0 7px}
#steward-demo-loan-entry p{margin:8px 0;white-space:normal}
#steward-demo-loan-entry label{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:7px 0}
#steward-demo-loan-entry label span{flex-shrink:0}
#steward-demo-loan-entry input,#steward-demo-loan-entry button,#steward-demo-loan-entry select{font:inherit;color:inherit;padding:5px 7px}
#steward-demo-loan-entry table{width:100%;border-collapse:collapse;margin:10px 0;text-align:left}
#steward-demo-loan-entry th,#steward-demo-loan-entry td{padding:6px 9px;border-bottom:1px solid #d2dfe5;white-space:normal}
#steward-demo-loan-entry [role=status]{font-weight:600}
#steward-demo-loan-entry a{display:inline-block;margin-right:16px}`;
    root.append(style,node('h2',title));
    host.append(root);
    return root;
  }

  function table(headings, rows) {
    const result=node('table'), head=node('thead'), row=node('tr'), body=node('tbody');
    for(const heading of headings){const cell=node('th',heading);cell.scope='col';row.append(cell);}
    head.append(row);
    for(const values of rows){const element=node('tr');for(const text of values)element.append(node('td',text));body.append(element);}
    result.append(head,body);
    return result;
  }

  const filter = keys => Object.keys(keys).map(key => `record_key = "${key}"`).join(' or ') + ` limit ${Object.keys(keys).length + 1}`;
  async function query(app, filter, fields) {
    const reply = await kintone.api(kintone.api.url('/k/v1/records.json',true),'GET',{app,query:filter,fields,totalCount:true});
    if (!Array.isArray(reply?.records) || String(reply.records.length) !== reply.totalCount) throw new Error('incomplete');
    return reply.records;
  }

  function readEquipment(row) {
    const key=val(row,'record_key'), serial=val(row,'serial_number');
    const record={ key,serial,id:val(row,'$id'),revision:val(row,'$revision'),model:val(row,'model_name'),
      location:val(row,'home_location'),state:val(row,'state'),count:val(row,'available_quantity'),active:val(row,'active_loan_key')||'',
      issued:val(row,'last_issue_date')||'',returned:val(row,'last_return_date')||'' };
    if (!Object.hasOwn(equipmentKeys,key) || equipmentKeys[key]!==serial || !id(record.id) || !id(record.revision) ||
      !record.model || !record.location || !Object.hasOwn(states,record.state) ||
      (record.issued && !dateValid(record.issued)) || (record.returned && !dateValid(record.returned)) ||
      (record.state==='available' ? record.count!=='1' || record.active : record.count!=='0' || !Object.hasOwn(knownLoans,record.active))) {
      throw new Error('equipment');
    }
    return record;
  }

  function readLoan(row, devices) {
    const key=val(row,'record_key'), items=val(row,'items');
    const record={key,id:val(row,'$id'),revision:val(row,'$revision'),person:val(row,'borrower_label'),purpose:val(row,'purpose'),
      mode:val(row,'lending_type'),location:val(row,'issue_location'),state:val(row,'state'),
      issued:val(row,'issued_date')||'',returned:val(row,'returned_date')||''};
    if (!Object.hasOwn(knownLoans,key) || !Array.isArray(items) || items.length!==knownLoans[key].length ||
      ![record.id,record.revision].every(id) || !record.person || !record.purpose || !record.location ||
      !Object.hasOwn(modes,record.mode) || !['draft','issued','returned'].includes(record.state)) throw new Error('loan');
    const serials=items.map(row=>val(row.value,'serial_number')).sort();
    if (JSON.stringify(serials)!==JSON.stringify([...knownLoans[key]].sort()) ||
      (record.state==='draft' ? record.issued || record.returned : !dateValid(record.issued)) ||
      (record.state==='returned' ? !dateValid(record.returned) || record.returned<record.issued : record.returned)) throw new Error('loan state');
    record.devices=serials.map(serial=>devices.get(serial));
    if (items.some(({value: row}) => {
      const item=devices.get(val(row,'serial_number'));
      return !item || (record.state==='draft' ? Boolean(val(row,'equipment_key')) : val(row,'equipment_key')!==item.key) ||
        (record.state==='issued' && (item.active!==key || item.issued!==record.issued ||
          item.state!==(record.mode==='deployment'?'deployed':'external')));
    })) throw new Error('binding');
    return record;
  }

  async function load(state) {
    const ticket=++state.sequence;
    state.all=undefined;
    state.current=undefined;
    state.content.replaceChildren();
    state.status.textContent='正在核对设备和借单…';
    try {
      const raw=await query(81,filter(knownLoans),loanFields);
      const assets=(await query(80,filter(equipmentKeys),equipmentFields)).map(readEquipment);
      const devices=new Map(assets.map(asset=>[asset.serial,asset]));
      if (assets.length!==2 || devices.size!==2 || new Set(assets.map(item=>item.id)).size!==2) throw new Error('equipment set');
      const loans=raw.map(row=>readLoan(row,devices));
      if (loans.length!==4 || new Set(loans.map(record=>record.key)).size!==4 ||
        new Set(loans.map(record=>record.id)).size!==4 || assets.some(asset=>asset.active &&
          !loans.some(loan=>loan.key===asset.active && loan.state==='issued' && loan.devices.includes(asset)))) throw new Error('loan set');
      const check=await query(81,filter(knownLoans),loanFields);
      if (check.length!==raw.length || check.some(row=>!raw.some(prior=>val(prior,'$id')===val(row,'$id') &&
        val(prior,'$revision')===val(row,'$revision')))) throw new Error('stale');
      if (screen!==state || ticket!==state.sequence) return;
      state.all=loans;
      state.content.append(table(['序列号','型号及归属位置','可用数量','当前保管状态'],assets.map(asset=>{
        const current=loans.find(loan=>loan.key===asset.active);
        return [asset.serial,`${asset.model} · ${asset.location}`,asset.count,
          current ? `${states[asset.state]} · ${current.person} · ${current.purpose}` : states[asset.state]];
      })));
      choose(state);
    } catch {
      if(screen===state && ticket===state.sequence)state.status.textContent='设备和借单无法完整核对，请重新读取。';
    }
  }

  function choose(state) {
    const issuing=state.action==='loan.issue', select=node('select'), details=node('div');
    const serial=node('input'), choicesStatus=node('p');
    serial.type='search';
    serial.placeholder='例如 SYN-DEMO-SN-A01';
    if(issuing)state.content.append(label('完整序列号筛选',serial));
    state.content.append(label(issuing?'待借出单':'活动借单',select),choicesStatus,details);
    function options() {
      const term=serial.value.trim();
      const all=state.all.filter(loan=>issuing
        ? loan.state==='draft' && (!term || loan.devices.some(item=>item.serial===term))
        : loan.state==='issued');
      const candidates=all.filter(loan=>!issuing || loan.devices.every(item=>item.state==='available'));
      state.current=undefined;
      details.replaceChildren();
      select.replaceChildren();
      option(select,'请选择借单','');
      for(const loan of candidates)option(select,`${loan.person} · ${loan.purpose} · ${modes[loan.mode]}`,loan.key);
      select.value='';
      choicesStatus.textContent=all.length>candidates.length ? '含已占用设备的借单暂不可选。'
        : candidates.length ? '' : issuing && term ? '没有匹配的可借出单，请核对序列号大小写。' : '目前没有可办理的借单。';
    }
    serial.addEventListener('input',options);
    select.addEventListener('change',()=>{
      state.current=undefined;
      details.replaceChildren();
      const loan=state.all.find(row=>row.key===select.value);
      if(!loan || (issuing ? loan.state!=='draft'||loan.devices.some(item=>item.state!=='available'):loan.state!=='issued'))return;
      const date=node('input');
      const floor=issuing ? loan.devices.map(item=>item.returned).sort().at(-1) : loan.issued;
      const max=today();
      date.type='date';
      if(floor)date.min=floor;
      date.max=max;
      date.value=max;
      details.append(node('h3',loan.purpose),node('p',`${loan.person} · ${modes[loan.mode]} · 出库位置 ${loan.location}`));
      if(!issuing)details.append(node('p',`本次借出日期 ${loan.issued}`));
      details.append(table(['本单设备','型号','本次操作后的可用数量'],
        loan.devices.map(item=>[item.serial,item.model,issuing?'0':'1'])),label(issuing?'实际借出日':'实际归还日',date));
      state.current={loan,date,floor,max};
      state.status.textContent='核对全部设备和日期后保存申请。';
    });
    options();
    state.status.textContent='选择需要办理的借单。';
  }

  function clear(record){for(const field of inputs)record[field].value='';}
  function create(event) {
    screen=undefined;
    if(!supports(event.record))return event;
    clear(event.record);
    for(const field of [...inputs,...results])kintone.app.record.setFieldShown(field,false);
    const actor=kintone.getLoginUser().code, action=actions[actor], root=panel(titles[action]||'样机借还');
    if(!root)return event;
    if(!action){root.append(node('p','当前账号没有此样本的借出或归还角色。'));return event;}
    const button=node('button','重新读取'), status=node('p'),content=node('div');
    button.type='button';status.setAttribute('role','status');
    const state={actor,action,status,content,sequence:0};
    screen=state;
    button.addEventListener('click',()=>{if(!state.current||window.confirm('重新读取会清除当前选择，继续吗？'))return load(state);});
    root.append(button,status,content);
    load(state);
    return event;
  }

  function submit(event) {
    if(!supports(event.record))return event;
    clear(event.record);
    const state=screen;
    if(!state?.current || state.actor!==kintone.getLoginUser().code){event.error='请先选择并核对整张借单。';return event;}
    const {loan,date,floor,max}=state.current;
    if(!dateValid(date.value)||(floor&&date.value<floor)||date.value>max){
      event.error='借还日期超出有效范围，请核对设备和借单日期。';state.status.textContent=event.error;return event;
    }
    const fields={action:state.action,loan_id:loan.id,loan_revision:loan.revision,effective_date:date.value,
      equipment_basis:JSON.stringify(loan.devices.map(item=>[item.id,item.revision]))};
    for(const [key,value] of Object.entries(fields))event.record[key].value=value;
    return event;
  }

  function detail(event) {
    screen=undefined;
    if(!supports(event.record))return event;
    for(const field of [...inputs,...results])kintone.app.record.setFieldShown(field,false);
    const action=val(event.record,'action'), root=panel(titles[action]||'样机借还申请'),status=val(event.record,'result_status');
    if(!root)return event;
    root.append(node('p',status||'申请已登记。刷新此页查看处理结果。'));
    const date=val(event.record,'effective_date');
    if(dateValid(date))root.append(node('p',`实际借还日期 ${date}`));
    const actor=kintone.getLoginUser().code;
    if(actions[actor]!==action || val(event.record,'Created_by')?.code!==actor || val(event.record,'$revision')!=='2' ||
      !/^[a-f0-9]{64}$/.test(val(event.record,'result_operation_key')||''))return event;
    const loan=val(event.record,'loan_id'), href=`${origin}/k/81/show#record=${loan}`;
    if(id(loan)&&Object.hasOwn(knownLoans,val(event.record,'result_loan_key'))&&val(event.record,'result_link')===href){
      const link=node('a','查看借单和设备清单');link.href=href;root.append(link);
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
