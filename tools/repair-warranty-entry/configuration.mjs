import { freezeDeep } from '../source-business/pure.mjs';
import { roundKey } from '../source-business/domains/repair-warranty-parts.mjs';

export const caseKeys = Object.freeze(['SYN-NATIVE-REPAIR-END', 'SYN-NATIVE-REPAIR-LATE']);
export const rounds = freezeDeep({
  [roundKey(caseKeys[0],1)]: { case_key: caseKeys[0], number: '1' },
  [roundKey(caseKeys[0],2)]: { case_key: caseKeys[0], number: '2' },
});
export const target = freezeDeep({
  origin: 'https://ndxlpzp2vhiq.cybozu.com', environment_id: 'customer-source',
  system_id: 'repair_warranty_parts', space_id: '24', thread_id: '24',
  apps: [{ id: 'repair_case', app_id: '83' }, { id: 'parts_round', app_id: '84' }, { id: 'operation_audit', app_id: '85' }],
});
export const pilotPolicy = freezeDeep({
  executor_code: 'moreish337@tutamail.com', receiver_code: 'steward_test_requester',
  preparer_code: 'steward_test_operator', caseKeys, rounds,
});
export const requesterCodes = Object.freeze([pilotPolicy.receiver_code, pilotPolicy.preparer_code]);
export const requestFields = Object.freeze([
  'action', 'repair_case_id', 'repair_case_revision', 'round_id', 'round_revision', 'business_date', 'checked_lines_json',
]);
export const resultFields = Object.freeze(['result_status','result_operation_key','result_case_key','result_link']);
const single = (code, label, maxLength = '255') =>
  ({ type: 'SINGLE_LINE_TEXT', code, label, required: false, unique: false, maxLength });
const properties = {
  action: {
    type: 'DROP_DOWN', code: 'action', label: '维修协作操作', required: true,
    options: Object.fromEntries(['repair.register','parts.prepare','parts.confirm'].map((label,index)=>[label,{label,index:String(index)}])),
  },
  repair_case_id: single('repair_case_id','维修案件记录编号','32'),
  repair_case_revision: single('repair_case_revision','维修案件版本','32'),
  round_id: single('round_id','配件轮次记录编号','32'),
  round_revision: single('round_revision','配件轮次版本','32'),
  business_date: { type:'DATE',code:'business_date',label:'实际业务日期',required:true },
  checked_lines_json: { type:'MULTI_LINE_TEXT',code:'checked_lines_json',label:'已核对的配件行',required:false },
  result_status: single('result_status','处理结果'),
  result_operation_key: single('result_operation_key','处理编号','64'),
  result_case_key: single('result_case_key','维修案件编号','64'),
  result_link: single('result_link','业务结果链接'),
};
export const configuration = freezeDeep({
  schema_version:'0.1',name:'维修保修登记与配件准备申请',properties,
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
    repair_case: business(),
    parts_round: business(),
    operation_audit: { app: [admin, appRights(everyone)], record: [], field: [] },
    inbox: {
      app: [admin, ...ordinary.map(entity => appRights(entity, { view: true, add: true })), appRights(everyone)],
      record: [{ filterCond: '', entities: [recordRights(executor, true, true), recordRights({ type: 'FIELD_ENTITY', code: creatorField }, true), recordRights(everyone, false)] }],
      field: resultFields.map(code => ({ code, entities: [fieldRights(executor, 'WRITE'), ...ordinary.map(entity => fieldRights(entity, 'READ')), fieldRights(everyone, 'NONE')] })),
    },
  };
}
