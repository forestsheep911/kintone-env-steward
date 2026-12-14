import { closedObject, keySchema, decimalSchema, keyField, lineField, textField, numberField, choiceField, tableField, requireBusiness, decide, decimal, digest, facts, uniqueFact, uniqueValues, create, update, businessDate, addMonths } from '../pure.mjs';

const periods = [1, 3, 6, 12, 36, 60], tracks = ['final', 'pilot'], metrics = ['viscosity', 'ph', 'hardness', 'l_value', 'turbidity', 'appearance', 'odor', 'remark'];
const date = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }, text = { type: 'string', minLength: 1, maxLength: 128 }, hash = { type: 'string', pattern: '^[a-f0-9]{64}$' }, version = { type: 'integer', minimum: 1, maximum: 999999 };
const reading = { oneOf: [closedObject({ metric: { enum: metrics }, presence: { const: 'missing' } }), closedObject({ metric: { enum: metrics.slice(0, 5) }, presence: { const: 'present' }, numeric_value: decimalSchema(3, true) }), closedObject({ metric: { enum: metrics.slice(5) }, presence: { const: 'present' }, text_value: text })] };
const readingsSchema = { type: 'array', minItems: 8, maxItems: 8, items: reading };
const batchInput = closedObject({ record_key: keySchema, batch_key: keySchema, plan_version: version, previous_batch_key: keySchema, product_name: text, final_base_date: date, pilot_base_date: date }, ['record_key', 'batch_key', 'plan_version', 'product_name', 'final_base_date', 'pilot_base_date']);
const dateField = (code, required = false) => ({ code, label: code, type: 'DATE', required });
const readingFields = () => [lineField(), choiceField('metric', '指标', metrics), choiceField('presence', '读数是否存在', ['missing', 'present']), numberField('numeric_value', '数值', 3), textField('text_value', '定性内容', { maxLength: 128 })];
const observationFields = [keyField(), textField('batch_record_key', '批次版本', { required: true, maxLength: 64 }), choiceField('track', '轨道', tracks), numberField('period_months', '月偏移', 0, { required: true, minValue: '1', maxValue: '60' }), dateField('due_date', true), textField('due_month', '计划年月', { required: true, maxLength: 6 }), choiceField('state', '状态', ['empty', 'recorded', 'revised']), numberField('reading_revision', '观测修订', 0, { required: true, minValue: '0', maxValue: '11' }), dateField('measured_date'), textField('current_digest', '当前读数摘要', { maxLength: 64 }), tableField('readings', '当前及旧指标', [...readingFields(), numberField('row_revision', '读数版本', 0, { required: true, minValue: '0', maxValue: '11' }), dateField('row_measured_date'), textField('revision_reason', '更正原因', { maxLength: 128 })])];
const target = { observation_key: keySchema, batch_record_key: keySchema, plan_version: version, track: { enum: tracks }, period_months: { enum: periods }, measured_date: date, readings: readingsSchema };
export const observationKey = (batchKey, track, period) => digest({ batch_record_key: batchKey, track, period_months: String(period) });
function readingsFromInput(values) {
  uniqueValues(values.map((entry) => entry.metric)); requireBusiness(values.length === 8 && metrics.every((metric) => values.some((entry) => entry.metric === metric)), 'invalid-metric-set');
  return metrics.map((metric) => { const value = values.find((entry) => entry.metric === metric); return { line_key: metric, metric, presence: value.presence, numeric_value: value.presence === 'present' && metrics.indexOf(metric) < 5 ? value.numeric_value : '', text_value: value.presence === 'present' && metrics.indexOf(metric) >= 5 ? value.text_value : '' }; });
}
function validReadings(values, allowEmpty = true) {
  requireBusiness(values.length === 8, 'invalid-metric-set'); uniqueValues(values.map((entry) => entry.line_key)); uniqueValues(values.map((entry) => entry.metric));
  for (const [index, metric] of metrics.entries()) {
    const value = values.find((entry) => entry.metric === metric); requireBusiness(value && value.line_key === metric && ['missing', 'present'].includes(value.presence), 'invalid-metric-set');
    requireBusiness(value.presence === 'missing' ? value.numeric_value === '' && value.text_value === '' : index < 5 ? /^-?(0|[1-9][0-9]{0,11})\.[0-9]{3}$/.test(value.numeric_value) && value.numeric_value !== '-0.000' && value.text_value === '' : value.numeric_value === '' && typeof value.text_value === 'string' && value.text_value.trim().length > 0, 'invalid-metric-reading');
    if (value.presence === 'present' && index < 5) { const amount = decimal(value.numeric_value, 3); requireBusiness(amount >= -999999999000n && amount <= 999999999000n, 'metric-reading-out-of-range'); }
  }
  if (!allowEmpty) requireBusiness(values.some((entry) => entry.presence === 'present'), 'all-readings-missing');
}
const readingDigest = (values, measuredDate) => digest({ readings: values, measured_date: measuredDate });
function schedule(batch) { return tracks.flatMap((track) => periods.map((period) => { const due_date = addMonths(batch[`${track}_base_date`], period); return { record_key: observationKey(batch.record_key, track, period), batch_record_key: batch.record_key, track, period_months: String(period), due_date, due_month: due_date.slice(0, 7).replace('-', '') }; })); }
export const definition = {
  schema_version: '0.1', id: 'stability_followup', name: '最终品与中试品长期稳定性观测', purpose: '双轨六期月历计划及八项读数和有理由的更正；不生成质量合格阈值或结论。',
  apps: [
    { id: 'batch', name: '观察批次', description: '不可原位改基准的版本化观察计划。', fields: [keyField(), textField('batch_key', '批次族', { required: true, maxLength: 64 }), numberField('plan_version', '版本', 0, { required: true, minValue: '1', maxValue: '999999' }), textField('previous_batch_key', '前版', { maxLength: 64 }), textField('product_name', '合成产品', { required: true, maxLength: 128 }), dateField('final_base_date', true), dateField('pilot_base_date', true), choiceField('state', '状态', ['draft', 'initialized']), textField('schedule_digest', '计划摘要', { maxLength: 64 }), dateField('initialized_date')], acceptance: ['两轨道分别从原基准生成六期，月末截日。'] },
    { id: 'observation', name: '观察期与读数', description: '空测量与零测量明确区分，更正保留旧读数。', fields: observationFields, acceptance: ['固定八指标，零不等同缺测。', '历史最多十次更正，不覆盖旧值。'] },
  ],
  initial_schema: closedObject({ batches: { type: 'array', minItems: 1, maxItems: 5, items: batchInput } }),
  rules: [
    { id: 'S01', classification: 'source-observed', statement: '最终品和中试品独立生成1、3、6、12、36、60月观察期。' },
    { id: 'S02', classification: 'source-observed', statement: '五个数值指标和三个定性指标，零保留，缺测不生成零。' },
    { id: 'S03', classification: 'new-design', statement: '月末截日、批次版本与唯一期次，基准变化建立新空白计划。' },
    { id: 'S04', classification: 'new-design', statement: '单表按读数版本保存完整快照与摘要，更正保留旧八项，最多十次；操作者由中央审计记录。' },
  ],
  actions: [
    { id: 'schedule.initialize', payload_schema: closedObject({ batch_record_key: keySchema, plan_version: version, final_base_date: date, pilot_base_date: date }), write_roles: ['batch', 'observation'], create_roles: ['observation'], write_fields: { batch: ['state', 'schedule_digest', 'initialized_date'], observation: observationFields.filter((entry) => entry.code !== 'record_key').map((entry) => entry.code) }, maximum_changes: 13, rule_ids: ['S01', 'S03'] },
    { id: 'observation.record', payload_schema: closedObject(target), write_roles: ['observation'], create_roles: [], write_fields: { observation: ['state', 'reading_revision', 'measured_date', 'current_digest', 'readings'] }, maximum_changes: 1, rule_ids: ['S02', 'S04'] },
    { id: 'observation.revise', payload_schema: closedObject({ ...target, expected_reading_revision: { type: 'integer', minimum: 1, maximum: 11 }, expected_current_digest: hash, reason: text }), write_roles: ['observation'], create_roles: [], write_fields: { observation: ['state', 'reading_revision', 'measured_date', 'current_digest', 'readings'] }, maximum_changes: 1, rule_ids: ['S02', 'S04'] },
  ],
};
export function prepare(payload) {
  uniqueValues(payload.batches.map((entry) => entry.record_key)); uniqueValues(payload.batches.map((entry) => `${entry.batch_key}/${entry.plan_version}`));
  return payload.batches.map((value) => {
    businessDate(value.final_base_date); businessDate(value.pilot_base_date);
    requireBusiness(value.plan_version === 1 ? !value.previous_batch_key : !!value.previous_batch_key, 'invalid-batch-predecessor');
    const prior = payload.batches.find((entry) => entry.record_key === value.previous_batch_key);
    if (prior) requireBusiness(prior.batch_key === value.batch_key && prior.plan_version + 1 === value.plan_version, 'invalid-batch-predecessor');
    return create('batch', { ...value, plan_version: String(value.plan_version), previous_batch_key: value.previous_batch_key ?? '', state: 'draft', schedule_digest: '', initialized_date: '' });
  });
}
function baseReading(row) { return { line_key: row.metric, metric: row.metric, presence: row.presence, numeric_value: row.numeric_value, text_value: row.text_value }; }
function currentReadings(record) { return record.readings.filter((row) => row.row_revision === record.reading_revision).map(baseReading); }
function integrity(context) {
  const batches = facts(context, 'batch'), observations = facts(context, 'observation');
  uniqueValues(batches.map((entry) => entry.record.record_key)); uniqueValues(batches.map((entry) => `${entry.record.batch_key}/${entry.record.plan_version}`)); uniqueValues(observations.map((entry) => entry.record.record_key));
  for (const { record: batch } of batches) {
    if (batch.plan_version === '1') requireBusiness(!batch.previous_batch_key, 'invalid-batch-predecessor');
    else { const prior = uniqueFact(context, 'batch', batch.previous_batch_key).record; requireBusiness(prior.batch_key === batch.batch_key && Number(prior.plan_version) + 1 === Number(batch.plan_version), 'invalid-batch-predecessor'); }
    const expected = schedule(batch), own = observations.filter((entry) => entry.record.batch_record_key === batch.record_key);
    if (batch.state === 'draft') requireBusiness(own.length === 0 && !batch.schedule_digest, 'draft-has-schedule');
    else {
      requireBusiness(own.length === 12 && batch.schedule_digest === digest(expected), 'schedule-inconsistent');
      for (const target of expected) { const current = uniqueFact(context, 'observation', target.record_key).record; requireBusiness(Object.entries(target).every(([key, value]) => current[key] === value), 'schedule-inconsistent'); }
    }
  }
  for (const { record: observation } of observations) {
    uniqueFact(context, 'batch', observation.batch_record_key);
    const revision = Number(observation.reading_revision), current = currentReadings(observation);
    validReadings(current, observation.state === 'empty'); uniqueValues(observation.readings.map((entry) => entry.line_key));
    requireBusiness(observation.readings.length === Math.max(1, revision) * 8 && revision <= 11, 'reading-history-inconsistent');
    if (observation.state === 'empty') requireBusiness(revision === 0 && !observation.current_digest && !observation.measured_date && current.every((entry) => entry.presence === 'missing'), 'empty-has-reading');
    else requireBusiness(revision >= 1 && observation.state === (revision === 1 ? 'recorded' : 'revised') && observation.current_digest === readingDigest(current, businessDate(observation.measured_date)), 'reading-digest-mismatch');
    for (let old = revision === 0 ? 0 : 1; old <= revision; old++) {
      const rows = observation.readings.filter((entry) => entry.row_revision === String(old));
      requireBusiness(rows.length === 8 && rows.every((entry) => entry.line_key === `${old}#${entry.metric}` && entry.row_measured_date === rows[0].row_measured_date && (old <= 1 || entry.revision_reason.trim())), 'reading-history-inconsistent');
      if (old) businessDate(rows[0].row_measured_date);
      if (old === revision) requireBusiness(rows[0].row_measured_date === observation.measured_date, 'reading-history-inconsistent');
      validReadings(rows.map(baseReading), old === 0);
    }
  }
}
export function plan(command, context) {
  return decide(() => {
    integrity(context); businessDate(command.business_date);
    const p = command.payload, batch = uniqueFact(context, 'batch', p.batch_record_key), b = batch.record;
    requireBusiness(b.plan_version === String(p.plan_version), 'batch-version-mismatch');
    if (command.action_id === 'schedule.initialize') {
      requireBusiness(command.source_key === b.record_key, 'batch-source-mismatch'); requireBusiness(b.state === 'draft', 'already-initialized');
      requireBusiness(b.final_base_date === p.final_base_date && b.pilot_base_date === p.pilot_base_date, 'batch-input-drift');
      const scheduleRows = schedule(b), missing = readingsFromInput(metrics.map((metric) => ({ metric, presence: 'missing' })));
      return [...scheduleRows.map((row) => create('observation', { ...row, state: 'empty', reading_revision: '0', measured_date: '', current_digest: '', readings: missing.map((row) => ({ ...row, line_key: `0#${row.metric}`, row_revision: '0', row_measured_date: '', revision_reason: '' })) })), update('batch', batch, { state: 'initialized', schedule_digest: digest(scheduleRows), initialized_date: command.business_date })];
    }
    requireBusiness(['observation.record', 'observation.revise'].includes(command.action_id), 'unsupported-stability-action'); requireBusiness(b.state === 'initialized', 'batch-not-initialized');
    const entity = uniqueFact(context, 'observation', p.observation_key), current = entity.record;
    requireBusiness(command.source_key === p.observation_key && current.batch_record_key === b.record_key && current.track === p.track && current.period_months === String(p.period_months) && current.record_key === observationKey(b.record_key, p.track, p.period_months), 'observation-association-mismatch');
    businessDate(p.measured_date); const readings = readingsFromInput(p.readings); validReadings(readings, false);
    const patch = { state: 'recorded', reading_revision: '1', measured_date: p.measured_date, current_digest: readingDigest(readings, p.measured_date), readings };
    if (command.action_id === 'observation.record') requireBusiness(current.state === 'empty', 'observation-not-empty');
    else {
      requireBusiness(current.state !== 'empty' && current.reading_revision === String(p.expected_reading_revision) && current.current_digest === p.expected_current_digest, 'stale-reading');
      requireBusiness(Number(current.reading_revision) < 11 && p.reason.trim(), 'revision-limit-or-reason');
      patch.state = 'revised'; patch.reading_revision = String(Number(current.reading_revision) + 1);

    }
    const nextRows = readings.map((row) => ({ ...row, line_key: `${patch.reading_revision}#${row.metric}`, row_revision: patch.reading_revision, row_measured_date: p.measured_date, revision_reason: command.action_id === 'observation.revise' ? p.reason : '' }));
    patch.readings = command.action_id === 'observation.revise' ? [...current.readings, ...nextRows] : nextRows;
    return [update('observation', entity, patch)];
  });
}
