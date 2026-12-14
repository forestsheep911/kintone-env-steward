import { stageNativeEntry, reason } from '../native-request/commissioning/stage.mjs';
import { addMonths, requireBusiness } from '../source-business/pure.mjs';
import { observationKey } from '../source-business/domains/stability-followup.mjs';
import { observeEntry } from './binding.mjs';
import { configuration, expectedPermissions, target, pilotPolicy, requesterCodes } from './configuration.mjs';
import { periods, tracks } from './readings.mjs';

export { reason };

export function assertFixture(snapshot) {
  const key = pilotPolicy.batch_record_key;
  const batch = snapshot.roles.batch.filter(row => row.record.record_key === key);
  const observations = snapshot.roles.observation.filter(row => row.record.batch_record_key === key);
  requireBusiness(batch.length === 1 && batch[0].record.state === 'initialized' &&
    batch[0].record.plan_version === '1' && observations.length === 12, 'stability-pilot-fixture');
  for (const track of tracks) {
    for (const period of periods) {
      const due = addMonths(batch[0].record[track + '_base_date'], period);
      const keyForSlot = observationKey(key, track, period);
      const rows = observations.filter(row => row.record.record_key === keyForSlot);
      requireBusiness(rows.length === 1 && rows[0].record.track === track &&
        rows[0].record.period_months === String(period) && rows[0].record.due_date === due &&
        rows[0].record.state === 'empty' && rows[0].record.reading_revision === '0' &&
        rows[0].record.readings?.length === 8 && rows[0].record.readings.every(reading => reading.presence === 'missing'),
      'stability-pilot-slot');
    }
  }
}

export const commissioning = Object.freeze({
  namespace: 'stability', target, configuration, expectedPermissions, pilotPolicy, requesterCodes, observeEntry, assertFixture,
  scriptURL: new URL('../../customizations/stability-entry/entry.js', import.meta.url),
});

export const stageStabilityEntry = (options, dependencies) => stageNativeEntry(commissioning, options, dependencies);
