import { observationDigest } from '../../source-business/evidence.mjs';
import { canonical, requireBusiness } from '../../source-business/pure.mjs';
import { readAudit, readSnapshot } from '../../source-business/runtime.mjs';

const omitRevision = ({ revision, ...content }) => content;
const sameSettings = (actual, prior) => actual && prior && canonical(omitRevision(actual)) === canonical(omitRevision(prior));

export async function verifyUnchangedRecords(target, client, loaded, reference, {
  readRecords = readSnapshot, readGuard = readAudit,
} = {}) {
  const auditApp = target.apps.find(({ id }) => id === 'operation_audit').app_id;
  const snapshot = await readRecords(client, loaded);
  const page = await client('records', { app: auditApp, query: 'order by $id asc limit 100', totalCount: true });
  requireBusiness(Array.isArray(page.records) && page.records.length < 100
    && String(page.records.length) === page.totalCount, 'native-deployment-audit-incomplete');
  requireBusiness(canonical(await readGuard(client, loaded, 'guard')) === canonical(snapshot.guard),
    'native-deployment-audit-guard-drift');
  requireBusiness(Array.isArray(reference.audit) && canonical(page.records) === canonical(reference.audit)
    && observationDigest(snapshot) === observationDigest(reference.snapshot), 'native-deployment-business-drift');
  return { snapshot, audit: page.records };
}

export function assertPublishedApps(target, deployment, inboxApp) {
  const wanted = [...target.apps.map(({ app_id }) => app_id), inboxApp].sort();
  const observed = deployment?.apps;
  requireBusiness(Array.isArray(observed) && observed.every((entry) => entry?.status === 'SUCCESS' && typeof entry.app === 'string')
    && canonical(observed.map(({ app }) => app).sort()) === canonical(wanted), 'native-deployment-status-proof');
}

export function assertLegacySettingsUnchanged(target, observation, baseline) {
  for (const { id, app_id } of target.apps) {
    const current = observation.base.apps.find((app) => app.id === id && app.app_id === app_id);
    const original = baseline.base.apps.find((app) => app.id === id && app.app_id === app_id);
    const settings = observation.business[id];
    const prior = baseline.businessSettings[id];
    requireBusiness(current && original && settings && prior
      && sameSettings(current.fields, original.fields)
      && sameSettings(current.layout, original.layout)
      && sameSettings(settings.acl.record, prior.recordPermissions)
      && sameSettings(settings.acl.field, prior.fieldPermissions)
      && sameSettings(settings.customize, prior.customize), 'native-deployment-legacy-settings-drift');
  }
}
