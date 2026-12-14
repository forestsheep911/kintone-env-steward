import { stageNativeEntry, reason } from '../native-request/commissioning/stage.mjs';
import { canonical, requireBusiness } from '../source-business/pure.mjs';
import { observeEntry } from './binding.mjs';
import { configuration, equipment, expectedPermissions, loans, target, pilotPolicy, requesterCodes } from './configuration.mjs';

export { reason };

export function assertFixture(snapshot) {
  for (const [key, serial] of Object.entries(equipment)) {
    const matches = snapshot.roles.equipment.filter(({ record }) => record.record_key === key || record.serial_number === serial);
    requireBusiness(matches.length === 1 && matches[0].record.record_key === key &&
      matches[0].record.serial_number === serial && matches[0].record.state === 'available' &&
      matches[0].record.available_quantity === '1' && matches[0].record.active_loan_key === '', 'demo-loan-pilot-equipment');
  }
  for (const [key, serials] of Object.entries(loans)) {
    const matches = snapshot.roles.loan.filter(({ record }) => record.record_key === key);
    requireBusiness(matches.length === 1 && matches[0].record.state === 'draft' && matches[0].record.issue_location &&
      matches[0].record.items.every(item => item.equipment_key === '') &&
      canonical(matches[0].record.items.map(item => item.serial_number).sort()) === canonical([...serials].sort()), 'demo-loan-pilot-loan');
  }
}

export const commissioning = Object.freeze({
  namespace: 'demo-loan', target, configuration, expectedPermissions, pilotPolicy, requesterCodes, observeEntry, assertFixture,
  scriptURL: new URL('../../customizations/demo-loan-entry/entry.js', import.meta.url),
});

export const stageDemoLoanEntry = (options, dependencies) => stageNativeEntry(commissioning, options, dependencies);
