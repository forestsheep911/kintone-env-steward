import { freezeDeep } from '../source-business/pure.mjs';

export const ruleset = 'SYN-NATIVE-MACHINE-R1';
export const models = Object.freeze(['SYN-NATIVE-MACHINE-A','SYN-NATIVE-MACHINE-B']);
export const components = Object.freeze(['SYN-NATIVE-COMP-CAB','SYN-NATIVE-COMP-CTRL','SYN-NATIVE-COMP-PUMP']);
export const candidates = freezeDeep({
  'SYN-NATIVE-CFG-V1': { family:'SYN-NATIVE-CFG-GOOD',version:1,previous:'' },
  'SYN-NATIVE-CFG-V2': { family:'SYN-NATIVE-CFG-GOOD',version:2,previous:'SYN-NATIVE-CFG-V1',previousState:'frozen' },
  'SYN-NATIVE-CFG-REVIEW': { family:'SYN-NATIVE-CFG-REVIEW',version:1,previous:'' },
  'SYN-NATIVE-CFG-REVIEW-V2': { family:'SYN-NATIVE-CFG-REVIEW',version:2,previous:'SYN-NATIVE-CFG-REVIEW',previousState:'checked_fail' },
});
export const target = freezeDeep({
  origin:'https://ndxlpzp2vhiq.cybozu.com',environment_id:'customer-source',
  system_id:'machine_component_configuration',space_id:'25',thread_id:'25',
  apps:[{id:'machine_model',app_id:'86'},{id:'component',app_id:'87'},{id:'prohibition',app_id:'88'},
    {id:'configuration',app_id:'89'},{id:'operation_audit',app_id:'90'}],
});
export const pilotPolicy = freezeDeep({
  executor_code:'moreish337@tutamail.com',designer_code:'steward_test_requester',
  reviewer_code:'steward_test_operator',ruleset,models,components,candidates,
});
export const requesterCodes = Object.freeze([pilotPolicy.designer_code,pilotPolicy.reviewer_code]);
export const requestFields = Object.freeze([
  'action','configuration_key','configuration_id','configuration_revision','business_date','rules_basis','draft_json',
]);
export const resultFields = Object.freeze(['result_status','result_operation_key','result_configuration_key','result_link']);
const single=(code,label,maxLength='255')=>({type:'SINGLE_LINE_TEXT',code,label,required:false,unique:false,maxLength});
const properties={
  action:{
    type:'DROP_DOWN',code:'action',label:'配置操作',required:true,
    options:Object.fromEntries(['configuration.submit','configuration.check','configuration.freeze'].map((label,index)=>[label,{label,index:String(index)}])),
  },
  configuration_key:single('configuration_key','配置记录键','64'),
  configuration_id:single('configuration_id','配置记录编号','32'),
  configuration_revision:single('configuration_revision','配置原生版本','32'),
  business_date:{type:'DATE',code:'business_date',label:'业务日期',required:true},
  rules_basis:{type:'MULTI_LINE_TEXT',code:'rules_basis',label:'规则版本依据',required:true},
  draft_json:{type:'MULTI_LINE_TEXT',code:'draft_json',label:'机型组件草稿',required:false},
  result_status:single('result_status','处理结果'),
  result_operation_key:single('result_operation_key','处理编号','64'),
  result_configuration_key:single('result_configuration_key','配置结果键','64'),
  result_link:single('result_link','配置结果链接'),
};
export const configuration=freezeDeep({
  schema_version:'0.1',name:'机型组件相容检查与配置冻结',properties,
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
    machine_model: business(),
    component: business(),
    prohibition: business(),
    configuration: business(),
    operation_audit: { app: [admin, appRights(everyone)], record: [], field: [] },
    inbox: {
      app: [admin, ...ordinary.map(entity => appRights(entity, { view: true, add: true })), appRights(everyone)],
      record: [{ filterCond: '', entities: [recordRights(executor, true, true), recordRights({ type: 'FIELD_ENTITY', code: creatorField }, true), recordRights(everyone, false)] }],
      field: resultFields.map(code => ({ code, entities: [fieldRights(executor, 'WRITE'), ...ordinary.map(entity => fieldRights(entity, 'READ')), fieldRights(everyone, 'NONE')] })),
    },
  };
}
