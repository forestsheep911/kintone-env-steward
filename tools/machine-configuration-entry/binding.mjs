import { createEntryBinding } from '../native-request/binding.mjs';
import { configuration, expectedPermissions, target, pilotPolicy, requesterCodes } from './configuration.mjs';

export const { loadEntryBinding, observeEntry, verifyEntryBinding } = createEntryBinding({
  namespace: 'machine-configuration', configuration, expectedPermissions, target, pilotPolicy, requesterCodes,
  customizationSource: new URL('../../customizations/machine-configuration-entry/entry.js', import.meta.url),
});
