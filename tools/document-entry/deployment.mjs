import { stageNativeEntry, reason } from '../native-request/commissioning/stage.mjs';
import { requireBusiness } from '../source-business/pure.mjs';
import { observeEntry } from './binding.mjs';
import { candidates, configuration, documentNumber, documentType, expectedPermissions, target, pilotPolicy, requesterCodes } from './configuration.mjs';

export { reason };

export function assertFixture(snapshot) {
  const key = pilotPolicy.family_key;
  const families = snapshot.roles.family.filter(row => row.record.record_key === key);
  const versions = snapshot.roles.version.filter(row => row.record.family_key === key);
  requireBusiness(families.length === 1 && versions.length === Object.keys(candidates).length, 'document-pilot-fixture');
  const [family] = families;
  requireBusiness(family.record.document_number === documentNumber && family.record.document_type === documentType &&
    family.record.state === 'never_released' && family.record.last_release_index === '-1' &&
    family.record.active_version_key === '' && family.record.last_released_version_key === '', 'document-pilot-family');
  for (const [candidateKey, candidate] of Object.entries(candidates)) {
    const matches = versions.filter(row => row.record.record_key === candidateKey);
    requireBusiness(matches.length === 1 && matches[0].record.content_digest === candidate.digest &&
      matches[0].record.version_name === candidate.name && matches[0].record.state === 'draft' &&
      matches[0].record.release_index === '', 'document-pilot-candidate');
  }
}

export const commissioning = Object.freeze({
  namespace: 'document', target, configuration, expectedPermissions, pilotPolicy, requesterCodes, observeEntry, assertFixture,
  scriptURL: new URL('../../customizations/document-entry/entry.js', import.meta.url),
});

export const stageDocumentEntry = (options, dependencies) => stageNativeEntry(commissioning, options, dependencies);
