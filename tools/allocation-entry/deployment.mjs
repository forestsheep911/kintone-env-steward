import { stageNativeEntry, reason } from '../native-request/commissioning/stage.mjs';
import { requireBusiness } from '../source-business/pure.mjs';
import { observeEntry } from './binding.mjs';
import { readRecovery } from './recovery.mjs';
import { configuration, employees, expectedPermissions, month, pilotPolicy, projects, requesterCodes, target } from './configuration.mjs';

export { reason };

export function assertFixture(snapshot) {
  const declarationKeys = Object.values(projects).map(project => project.declaration);
  const employeeKeys = Object.keys(employees);
  requireBusiness(snapshot.roles.declaration.every(({ record }) => !declarationKeys.includes(record.record_key) &&
    !Object.hasOwn(projects, record.project_key) && record.items.every(row => !employeeKeys.includes(row.employee_key))) &&
    snapshot.roles.contribution.every(({ record }) => !declarationKeys.includes(record.declaration_key) &&
      !employeeKeys.includes(record.employee_key)) &&
    snapshot.roles.employee_month.every(({ record }) => record.month !== month || !employeeKeys.includes(record.employee_key)),
  'allocation-entry-pilot-identity-already-used');
}

export const commissioning = Object.freeze({
  namespace: 'allocation', target, configuration, expectedPermissions, pilotPolicy, requesterCodes, observeEntry, assertFixture, readRecovery,
  scriptURL: new URL('../../customizations/allocation-entry/entry.js', import.meta.url),
});

export const stageAllocationEntry = (options, dependencies) => stageNativeEntry(commissioning, options, dependencies);
