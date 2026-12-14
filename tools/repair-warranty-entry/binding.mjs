import { createEntryBinding } from '../native-request/binding.mjs';
import { configuration, expectedPermissions, target, pilotPolicy, requesterCodes } from './configuration.mjs';

export const { loadEntryBinding, observeEntry, verifyEntryBinding } = createEntryBinding({
  namespace: 'repair-warranty', configuration, expectedPermissions, target, pilotPolicy, requesterCodes,
  customizationSource: new URL('../../customizations/repair-warranty-entry/entry.js', import.meta.url),
});
