import { stageNativeEntry, reason } from '../native-request/commissioning/stage.mjs';
import { requireBusiness } from '../source-business/pure.mjs';
import { observeEntry } from './binding.mjs';
import { configuration, contracts, expectedPermissions, pilotPolicy, plans, requesterCodes, target } from './configuration.mjs';

export { reason };
export function assertFixture(snapshot){
  for(const [key,caseKey] of Object.entries(contracts)){
    const rows=snapshot.roles.contract.filter(({record})=>record.record_key===key||record.case_key===caseKey);
    requireBusiness(rows.length===1&&rows[0].record.record_key===key&&rows[0].record.case_key===caseKey&&
      rows[0].record.contract_amount==='100.00'&&rows[0].record.registered_amount==='0.00'&&rows[0].record.current_plan_key==='',
    'installment-billing-pilot-contract');
  }
  for(const [key,entry] of Object.entries(plans)){
    const rows=snapshot.roles.plan.filter(({record})=>record.record_key===key);
    requireBusiness(rows.length===1&&rows[0].record.contract_key===entry.contract&&
      rows[0].record.version_number===entry.number&&rows[0].record.previous_plan_key===entry.previous&&
      rows[0].record.state==='draft'&&rows[0].record.installments.length===0,'installment-billing-pilot-plan');
  }
  requireBusiness(snapshot.roles.billing_request.every(({record})=>!Object.hasOwn(contracts,record.contract_key)&&
    !Object.hasOwn(plans,record.plan_key)),'installment-billing-pilot-requests');
}
export const commissioning=Object.freeze({
  namespace:'installment-billing',target,configuration,expectedPermissions,pilotPolicy,requesterCodes,observeEntry,assertFixture,
  scriptURL:new URL('../../customizations/installment-billing-entry/entry.js',import.meta.url),
});
export const stageInstallmentBillingEntry=(options,dependencies)=>stageNativeEntry(commissioning,options,dependencies);
