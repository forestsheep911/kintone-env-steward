import { stageNativeEntry, reason } from '../native-request/commissioning/stage.mjs';
import { requireBusiness } from '../source-business/pure.mjs';
import { observeEntry } from './binding.mjs';
import { caseKeys, configuration, expectedPermissions, rounds, target, pilotPolicy, requesterCodes } from './configuration.mjs';

export { reason };

export function assertFixture(snapshot) {
  for (const [index,key] of caseKeys.entries()) {
    const matches=snapshot.roles.repair_case.filter(({record})=>record.record_key===key);
    requireBusiness(matches.length===1&&matches[0].record.state==='unregistered'&&matches[0].record.purchase_date==='2024-02-29'&&
      matches[0].record.warranty_years==='1'&&matches[0].record.accepted_date===['2025-02-28','2025-03-01'][index], 'repair-warranty-pilot-case');
  }
  for (const [key,{case_key,number}] of Object.entries(rounds)) {
    const matches=snapshot.roles.parts_round.filter(({record})=>record.record_key===key);
    requireBusiness(matches.length===1&&matches[0].record.case_key===case_key&&matches[0].record.round_number===number&&
      matches[0].record.state==='draft'&&matches[0].record.demand_version==='1'&&matches[0].record.part_lines.length>0,
    'repair-warranty-pilot-round');
  }
}

export const commissioning = Object.freeze({
  namespace:'repair-warranty',target,configuration,expectedPermissions,pilotPolicy,requesterCodes,observeEntry,assertFixture,
  scriptURL:new URL('../../customizations/repair-warranty-entry/entry.js',import.meta.url),
});

export const stageRepairWarrantyEntry=(options,dependencies)=>stageNativeEntry(commissioning,options,dependencies);
