import { observationDigest } from '../source-business/evidence.mjs';
import { canonical, requireBusiness } from '../source-business/pure.mjs';
import { readAudit, readSnapshot } from '../source-business/runtime.mjs';
import { target } from './configuration.mjs';

const auditApp = target.apps.find(({ id }) => id === 'operation_audit').app_id;

export async function verifyUnchangedRecords(client, loaded, reference, {
  readRecords = readSnapshot, readGuard = readAudit,
} = {}) {
  const snapshot = await readRecords(client, loaded);
  const page = await client('records', { app: auditApp, query: 'order by $id asc limit 100', totalCount: true });
  requireBusiness(Array.isArray(page.records) && page.records.length < 100
    && String(page.records.length) === page.totalCount, 'cheque-deployment-audit-incomplete');
  requireBusiness(canonical(await readGuard(client, loaded, 'guard')) === canonical(snapshot.guard),
    'cheque-deployment-audit-guard-drift');
  requireBusiness(Array.isArray(reference.audit) && canonical(page.records) === canonical(reference.audit)
    && observationDigest(snapshot) === observationDigest(reference.snapshot), 'cheque-deployment-business-drift');
  return { snapshot, audit: page.records };
}

export function assertPublishedApps(deployment, inboxApp) {
  const wanted = [...target.apps.map(({ app_id }) => app_id), inboxApp].sort();
  const observed = deployment?.apps;
  requireBusiness(Array.isArray(observed) && observed.every((entry) => entry?.status === 'SUCCESS' && typeof entry.app === 'string')
    && canonical(observed.map(({ app }) => app).sort()) === canonical(wanted), 'cheque-deployment-status-proof');
}
