import { stageNativeEntry, reason } from '../native-request/commissioning/stage.mjs';
import { requireBusiness } from '../source-business/pure.mjs';
import { observeEntry } from './binding.mjs';
import { candidates, configuration, expectedPermissions, pilotPolicy, products, project, quantities, requesterCodes, target } from './configuration.mjs';

export { reason };
export function assertFixture({roles}){
  const projects=roles.project.filter(({record})=>record.record_key===project);
  const goods=roles.product.filter(({record})=>record.project_key===project);
  requireBusiness(projects.length===1&&goods.length===products.length&&products.every(item=>goods.some(({record})=>
    record.record_key===item.product_key&&record.jan===item.jan&&record.quantity_state==='undecided'&&
    [...quantities,'current_decision_key','projection_digest'].every(code=>record[code]==='')))&&
    roles.decision.every(({record})=>record.project_key!==project&&!Object.hasOwn(candidates,record.record_key)),'licensed-quantity-pilot-fixture');
}
export const commissioning=Object.freeze({
  namespace:'licensed-quantity',target,configuration,expectedPermissions,pilotPolicy,requesterCodes,observeEntry,assertFixture,
  scriptURL:new URL('../../customizations/licensed-quantity-entry/entry.js',import.meta.url),
});
export const stageLicensedQuantityEntry=(options,dependencies)=>stageNativeEntry(commissioning,options,dependencies);
