import { freezeDeep } from '../source-business/pure.mjs';

export const contracts = freezeDeep({
  'SYN-NATIVE-BILLING-C': 'SYN-NATIVE-BILLING-CASE',
  'SYN-NATIVE-BILLING-UNCONF': 'SYN-NATIVE-BILLING-CASE-U',
});
export const plans = freezeDeep({
  'SYN-NATIVE-BILLING-V1': { contract:'SYN-NATIVE-BILLING-C',number:'1',previous:'' },
  'SYN-NATIVE-BILLING-V2': { contract:'SYN-NATIVE-BILLING-C',number:'2',previous:'SYN-NATIVE-BILLING-V1' },
  'SYN-NATIVE-BILLING-V3': { contract:'SYN-NATIVE-BILLING-C',number:'3',previous:'SYN-NATIVE-BILLING-V2' },
  'SYN-NATIVE-BILLING-VU': { contract:'SYN-NATIVE-BILLING-UNCONF',number:'1',previous:'' },
});
export const target = freezeDeep({
  origin:'https://ndxlpzp2vhiq.cybozu.com',environment_id:'customer-source',
  system_id:'contract_installment_billing',space_id:'26',thread_id:'26',
  apps:[{id:'contract',app_id:'91'},{id:'plan',app_id:'92'},{id:'billing_request',app_id:'93'},{id:'operation_audit',app_id:'94'}],
});
export const pilotPolicy = freezeDeep({
  executor_code:'moreish337@tutamail.com',planner_code:'steward_test_requester',
  registrar_code:'steward_test_operator',contracts,plans,
});
export const requesterCodes=Object.freeze([pilotPolicy.planner_code,pilotPolicy.registrar_code]);
export const requestFields=Object.freeze([
  'action','contract_id','contract_revision','plan_id','plan_revision','previous_revision','registration_id','registration_revision',
  'business_date','registered_date','registration_reference',
]);
export const resultFields=Object.freeze(['result_status','result_operation_key','result_plan_key','result_link']);
const single=(code,label,maxLength='255')=>({type:'SINGLE_LINE_TEXT',code,label,required:false,unique:false,maxLength});
const date=(code,label,required)=>({type:'DATE',code,label,required});
const properties={
  action:{
    type:'DROP_DOWN',code:'action',label:'分期开票操作',required:true,
    options:Object.fromEntries(['billing.generate','billing.request','billing.register'].map((label,index)=>[label,{label,index:String(index)}])),
  },
  contract_id:single('contract_id','合同记录编号','32'),
  contract_revision:single('contract_revision','合同原生版本','32'),
  plan_id:single('plan_id','计划记录编号','32'),
  plan_revision:single('plan_revision','计划原生版本','32'),
  previous_revision:single('previous_revision','前版原生版本','32'),
  registration_id:single('registration_id','内部申请记录编号','32'),
  registration_revision:single('registration_revision','内部申请原生版本','32'),
  business_date:date('business_date','业务日期',true),
  registered_date:date('registered_date','内部登记日',false),
  registration_reference:single('registration_reference','内部登记凭据'),
  result_status:single('result_status','处理结果'),
  result_operation_key:single('result_operation_key','处理编号','64'),
  result_plan_key:single('result_plan_key','计划结果键','64'),
  result_link:single('result_link','业务结果链接'),
};
export const configuration=freezeDeep({
  schema_version:'0.1',name:'服务合同分期开票计划与登记',properties,
  layout:Object.values(properties).map(({code,type})=>({type:'ROW',fields:[{code,type}]})),
});

const everyone = { type: 'GROUP', code: 'everyone' };
const user = (code) => ({ type: 'USER', code });
const appRights = (entity, { view = false, add = false, edit = false, manage = false } = {}) => ({
  entity, appEditable: manage, recordViewable: view, recordAddable: add, recordEditable: edit,
  recordDeletable: false, recordImportable: false, recordExportable: false, includeSubs: false,
});
const recordRights = (entity, viewable, editable = false) => ({ entity, viewable, editable, deletable: false, includeSubs: false });
const fieldRights = (entity, accessibility) => ({ entity, accessibility, includeSubs: false });

export function expectedPermissions(creatorField) {
  const executor = user(pilotPolicy.executor_code), ordinary = requesterCodes.map(user);
  const admin = appRights(executor, { view: true, add: true, edit: true, manage: true });
  const business = () => ({ app: [admin, ...ordinary.map(entity => appRights(entity, { view: true })), appRights(everyone)], record: [], field: [] });
  return {
    contract: business(),
    plan: business(),
    billing_request: business(),
    operation_audit: { app: [admin, appRights(everyone)], record: [], field: [] },
    inbox: {
      app: [admin, ...ordinary.map(entity => appRights(entity, { view: true, add: true })), appRights(everyone)],
      record: [{ filterCond: '', entities: [recordRights(executor, true, true), recordRights({ type: 'FIELD_ENTITY', code: creatorField }, true), recordRights(everyone, false)] }],
      field: resultFields.map(code => ({ code, entities: [fieldRights(executor, 'WRITE'), ...ordinary.map(entity => fieldRights(entity, 'READ')), fieldRights(everyone, 'NONE')] })),
    },
  };
}
