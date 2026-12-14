import { digest, freezeDeep } from '../source-business/pure.mjs';

export const project='SYN-NATIVE-QUANTITY-PROJECT';
export const quantities=Object.freeze(['manufacturing_quantity','label_jp','label_cn','label_kr']);
export const products=freezeDeep(['4900000100001','4900000100002'].map((jan,index)=>({
  jan,line_key:`L${index+1}`,product_key:digest(['licensed_quantity_decision.product/0.1',project,jan]),
})));
export const candidates=freezeDeep({
  'SYN-NATIVE-QUANTITY-V1':{version:'1',previous:''},
  'SYN-NATIVE-QUANTITY-V2':{version:'2',previous:'SYN-NATIVE-QUANTITY-V1'},
});
export const [chain]=Object.keys(candidates);
export const target=freezeDeep({
  origin:'https://ndxlpzp2vhiq.cybozu.com',environment_id:'customer-source',
  system_id:'licensed_quantity_decision',space_id:'27',thread_id:'27',
  apps:[{id:'project',app_id:'95'},{id:'product',app_id:'96'},{id:'decision',app_id:'97'},{id:'operation_audit',app_id:'98'}],
});
export const pilotPolicy=freezeDeep({
  executor_code:'moreish337@tutamail.com',planner_code:'steward_test_requester',
  reviewer_code:'steward_test_operator',project,products,candidates,
});
export const requesterCodes=Object.freeze([pilotPolicy.planner_code,pilotPolicy.reviewer_code]);
export const requestFields=Object.freeze([
  'action','decision_key','decision_id','decision_revision','previous_revision','business_date','operands_basis','draft_json',
]);
export const resultFields=Object.freeze(['result_status','result_operation_key','result_decision_key','result_link']);
const single=(code,label,maxLength='255')=>({type:'SINGLE_LINE_TEXT',code,label,required:false,unique:false,maxLength});
const multi=(code,label)=>({type:'MULTI_LINE_TEXT',code,label,required:false});
const properties={
  action:{type:'DROP_DOWN',code:'action',label:'数量操作',required:true,
    options:Object.fromEntries(['quantity.submit','quantity.confirm','quantity.supersede'].map((label,index)=>[label,{label,index:String(index)}]))},
  decision_key:single('decision_key','决策键','64'),
  decision_id:single('decision_id','决策记录编号','32'),
  decision_revision:single('decision_revision','决策原生版本','32'),
  previous_revision:single('previous_revision','前版原生版本','32'),
  business_date:{type:'DATE',code:'business_date',label:'业务日期',required:true},
  operands_basis:multi('operands_basis','项目商品原生版本'),
  draft_json:multi('draft_json','制造及各地区证纸数量'),
  result_status:single('result_status','处理结果'),
  result_operation_key:single('result_operation_key','处理编号','64'),
  result_decision_key:single('result_decision_key','结果决策键','64'),
  result_link:single('result_link','业务结果链接'),
};
export const configuration=freezeDeep({
  schema_version:'0.1',name:'授权商品数量拟案与复核',properties,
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
    project: business(),
    product: business(),
    decision: business(),
    operation_audit: { app: [admin, appRights(everyone)], record: [], field: [] },
    inbox: {
      app: [admin, ...ordinary.map(entity => appRights(entity, { view: true, add: true })), appRights(everyone)],
      record: [{ filterCond: '', entities: [recordRights(executor, true, true), recordRights({ type: 'FIELD_ENTITY', code: creatorField }, true), recordRights(everyone, false)] }],
      field: resultFields.map(code => ({ code, entities: [fieldRights(executor, 'WRITE'), ...ordinary.map(entity => fieldRights(entity, 'READ')), fieldRights(everyone, 'NONE')] })),
    },
  };
}
