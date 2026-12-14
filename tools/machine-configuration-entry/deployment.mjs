import { stageNativeEntry, reason } from '../native-request/commissioning/stage.mjs';
import { canonical, requireBusiness } from '../source-business/pure.mjs';
import { observeEntry } from './binding.mjs';
import { candidates, components, configuration, expectedPermissions, models, pilotPolicy, requesterCodes, ruleset, target } from './configuration.mjs';

export { reason };
export function assertFixture(snapshot) {
  for(const [role,keys] of [['machine_model',models],['component',components]]) {
    const present=snapshot.roles[role].filter(({record})=>record.ruleset_key===ruleset).map(({record})=>record.record_key).sort();
    requireBusiness(canonical(present)===canonical([...keys].sort()),'machine-configuration-pilot-rules');
  }
  const prohibited=snapshot.roles.prohibition.filter(({record})=>record.ruleset_key===ruleset);
  requireBusiness(prohibited.length===1&&prohibited[0].record.source_component_key===components[1]&&
    prohibited[0].record.prohibited_component_key===components[2],'machine-configuration-pilot-prohibition');
  requireBusiness(snapshot.roles.configuration.every(({record})=>!Object.hasOwn(candidates,record.record_key)&&
    record.ruleset_key!==ruleset&&!Object.values(candidates).some(candidate=>candidate.family===record.configuration_key)),
  'machine-configuration-pilot-reserved');
}
export const commissioning=Object.freeze({
  namespace:'machine-configuration',target,configuration,expectedPermissions,pilotPolicy,requesterCodes,observeEntry,assertFixture,
  scriptURL:new URL('../../customizations/machine-configuration-entry/entry.js',import.meta.url),
});
export const stageMachineConfigurationEntry=(options,dependencies)=>stageNativeEntry(commissioning,options,dependencies);
