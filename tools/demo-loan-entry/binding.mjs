import { createEntryBinding } from '../native-request/binding.mjs';
import { configuration, expectedPermissions, target, pilotPolicy, requesterCodes } from './configuration.mjs';

export const { loadEntryBinding, observeEntry, verifyEntryBinding } = createEntryBinding({
  namespace: 'demo-loan', configuration, expectedPermissions, target, pilotPolicy, requesterCodes,
  customizationSource: new URL('../../customizations/demo-loan-entry/entry.js', import.meta.url),
});
