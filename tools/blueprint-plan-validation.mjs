import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { schemaDiagnostics } from './strict-json.mjs';

const ajv = new Ajv2020({ strict: true, allErrors: true });
const schemas = new Map(['blueprint', 'blueprint-0.2', 'change-plan'].map((name) => {
  const base = '../plugins/kintone-env-steward/skills/kintone-env-steward/references/';
  const url = new URL(base + name + '.schema.json', import.meta.url);
  return [name, ajv.compile(JSON.parse(readFileSync(url, 'utf8')))];
}));
const optionalConfigurations = [
  ['views', 'apply_views'],
  ['reports', 'apply_reports'],
  ['reminders', 'apply_reminders'],
];
const corePhases = ['create_app', 'add_fields', 'apply_layout'];
const phases = [...corePhases, ...optionalConfigurations.map(([, phase]) => phase), 'deploy_app'];
const minSignedLong = -(2n ** 63n);
const maxSignedLong = 2n ** 63n - 1n;

export function blueprintSha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function validateAppLayout(app, prefix, version, errors) {
  const placed = new Set();
  const tableByField = new Map();

  function place(ref) {
    if (placed.has(ref)) errors.push(prefix + '/layout: repeated field reference.');
    placed.add(ref);
    if (Object.hasOwn(app.fields, ref)) return app.fields[ref];
    errors.push(prefix + '/layout: unknown local field reference.');
  }

  function placeScalar({ field, inner_height: height }) {
    const definition = place(field);
    if (!definition) return;
    if (definition.type === 'table' || definition.type === 'group') {
      errors.push(prefix + '/layout: containers require their own layout section.');
    }
    if (height !== undefined && definition.type !== 'textarea') {
      errors.push(prefix + '/layout: inner height requires a textarea.');
    }
  }

  for (const row of app.layout) {
    if (version === '0.1') {
      row.fields.forEach(place);
      continue;
    }
    if (row.type === 'row') {
      row.fields.forEach(placeScalar);
      continue;
    }
    const container = place(row.field);
    if (container && container.type !== row.type) {
      errors.push(prefix + '/layout: field type must match its container section.');
    }
    if (row.type === 'table') {
      for (const placement of row.fields) {
        tableByField.set(placement.field, row.field);
        placeScalar(placement);
      }
    }
    if (row.type === 'group') row.layout.forEach(({ fields }) => fields.forEach(placeScalar));
  }
  if (Object.keys(app.fields).some((field) => !placed.has(field))) {
    errors.push(prefix + '/layout: every declared field must appear exactly once.');
  }
  return tableByField;
}

function recognizedTimeZone(timeZone) {
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return true;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return false;
  }
}

function validateAppCalculations(app, prefix, tableByField, errors) {
  for (const [index, [ref, field]] of Object.entries(app.fields).entries()) {
    if (field.business_date) {
      const { datetime, time_zone: timeZone } = field.business_date;
      const path = prefix + '/fields/[' + index + ']/business_date';
      if (!Object.hasOwn(app.fields, datetime) || app.fields[datetime].type !== 'datetime'
          || !app.fields[datetime].required || tableByField.get(ref) !== tableByField.get(datetime)) {
        errors.push(path + '/datetime: business date requires a required date-time field at the same table level.');
      }
      if (field.required || field.unique) {
        errors.push(path + ': a derived business date cannot be required or unique.');
      }
      if (!recognizedTimeZone(timeZone)) {
        errors.push(path + '/time_zone: use a recognized regional time zone ID.');
      }
    }
    if (field.type !== 'calculated') continue;
    const { kind, start, end, input } = field.calculation;
    const path = prefix + '/fields/[' + index + ']/calculation';
    if (kind === 'elapsed_minutes') {
      const validInput = (time) => Object.hasOwn(app.fields, time)
        && app.fields[time].type === 'datetime' && app.fields[time].required
        && tableByField.get(ref) === tableByField.get(time);
      if (start === end || ![start, end].every(validInput)) {
        errors.push(path + ': elapsed minutes require two distinct required date-time fields at the same table level.');
      }
      continue;
    }
    if (!Object.hasOwn(app.fields, input) || app.fields[input].type !== 'number') {
      errors.push(path + '/input: reference a number field in the same App.');
    } else if (tableByField.get(ref) !== tableByField.get(input)) {
      errors.push(path + '/input: both fields must be outside tables or in the same table.');
    }
  }
}

function validateAppSettings(app, prefix, tableByField, errors) {
  const { views = [], reports = [], reminders } = app;
  if (!views.length && !reports.length && !reminders) return;
  const names = new Set();
  const sortableTypes = new Set(['text', 'number', 'date', 'datetime']);
  function field(ref) {
    return Object.hasOwn(app.fields, ref) && !tableByField.has(ref) ? app.fields[ref] : null;
  }
  function validateFilter(filter, path) {
    if (!filter) return;
    const selector = field(filter.field);
    if (filter.business_date) {
      const day = filter.business_date;
      const parsed = new Date(day + 'T00:00:00Z');
      if (!selector?.business_date || day.startsWith('0000') || !Number.isFinite(parsed.getTime())
          || parsed.toISOString().slice(0, 10) !== day) {
        errors.push(path + '/filter: business date filters require a derived business-date field outside a table and a valid calendar date.');
      }
      return;
    }
    if (filter.operator) {
      const comparison = BigInt(filter.value);
      if (!['number', 'calculated'].includes(selector?.type) || comparison < minSignedLong || comparison > maxSignedLong) {
        errors.push(path + '/filter: an integer comparison requires a number or calculated field outside a table and a signed 64-bit value.');
      }
      return;
    }
    if (selector?.type !== 'dropdown' || filter.values.some((value) => !selector.options.includes(value))) {
      errors.push(path + '/filter: values must be options of a drop-down field outside a table.');
    }
  }
  for (const [index, view] of views.entries()) {
    const path = prefix + '/views/' + index;
    if (names.has(view.name)) errors.push(path + ': duplicate view name.');
    names.add(view.name);
    if (view.columns.some((ref) => !field(ref) || field(ref).type === 'group')) {
      errors.push(path + '/columns: view columns must reference non-group fields outside tables.');
    }
    const sortFields = new Set();
    for (const rule of view.sort) {
      if (!sortableTypes.has(field(rule.field)?.type)) {
        errors.push(path + '/sort: text, number, date or date-time field outside a table required.');
      }
      if (sortFields.has(rule.field)) errors.push(path + '/sort: repeated sort field.');
      sortFields.add(rule.field);
    }
    validateFilter(view.filter, path);
  }

  const reportNames = new Set();
  for (const [index, report] of reports.entries()) {
    const path = prefix + '/reports/' + index;
    if (reportNames.has(report.name)) errors.push(path + ': duplicate report name.');
    reportNames.add(report.name);
    if (report.chart === 'table') {
      const refs = report.group_by.map(({ field: ref }) => ref);
      if (new Set(refs).size !== refs.length) errors.push(path + '/group_by: repeated group field.');
      if (refs.some((ref) => {
        const group = field(ref);
        return group?.type !== 'dropdown' && !group?.business_date;
      })) {
        errors.push(path + '/group_by: table reports require drop-down or derived business-date fields outside tables.');
      }
    } else if (field(report.group_by)?.type !== 'dropdown') {
      errors.push(path + '/group_by: a drop-down field outside a table is required.');
    }
    if (report.aggregate.type === 'sum' && field(report.aggregate.field)?.type !== 'number') {
      errors.push(path + '/aggregate: sum requires a number field outside a table.');
    }
    validateFilter(report.filter, path);
  }

  if (!reminders) return;
  if (!recognizedTimeZone(reminders.time_zone)) {
    errors.push(prefix + '/reminders/time_zone: use a recognized regional time zone ID.');
  }
  for (const [index, rule] of reminders.rules.entries()) {
    const path = prefix + '/reminders/rules/' + index;
    if (!['date', 'datetime'].includes(field(rule.date_field)?.type)) {
      errors.push(path + '/date_field: a date or date-time field outside a table is required.');
    }
    if (field(rule.recipient_field)?.type !== 'user_select') {
      errors.push(path + '/recipient_field: a user selection field outside a table is required.');
    }
    validateFilter(rule.filter, path);
  }
}

export function validateBlueprint(blueprint) {
  const version = blueprint?.schema_version;
  const validate = schemas.get(version === '0.2' ? 'blueprint-0.2' : 'blueprint');
  if (!validate(blueprint)) {
    return schemaDiagnostics(validate.errors, { apps: 1, fields: 1, acceptance: 1 }).map((diagnostic, index) => {
      const { schemaPath } = validate.errors[index];
      if (!schemaPath.startsWith('#/$defs/numberBound/')) return diagnostic;
      return diagnostic + ' Kintone native number bounds require integer strings.';
    });
  }
  const errors = [];
  for (const [appIndex, app] of Object.values(blueprint.apps).entries()) {
    const prefix = '/apps/[' + appIndex + ']';
    const codes = new Set();
    for (const [fieldIndex, field] of Object.values(app.fields).entries()) {
      if (codes.has(field.code)) errors.push(prefix + ': duplicate field code.');
      codes.add(field.code);
      const { min_value: minValue, max_value: maxValue } = field;
      const minimum = minValue === undefined ? null : BigInt(minValue);
      const maximum = maxValue === undefined ? null : BigInt(maxValue);
      const fieldPath = prefix + '/fields/[' + fieldIndex + ']';
      if (minimum !== null && (minimum < minSignedLong || minimum > maxSignedLong)) {
        errors.push(fieldPath + '/min_value: outside the signed 64-bit integer range.');
      }
      if (maximum !== null && (maximum < minSignedLong || maximum > maxSignedLong)) {
        errors.push(fieldPath + '/max_value: outside the signed 64-bit integer range.');
      }
      if (minimum !== null && maximum !== null && minimum > maximum) {
        errors.push(fieldPath + '/max_value: must be greater than or equal to min_value.');
      }
    }
    const tableByField = validateAppLayout(app, prefix, version, errors);
    validateAppCalculations(app, prefix, tableByField, errors);
    validateAppSettings(app, prefix, tableByField, errors);
  }
  return errors;
}

function canonicalHttpsOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value;
  } catch {
    return false;
  }
}

export function validateChangePlan(plan, blueprint, blueprintBytes) {
  const errors = validateBlueprint(blueprint).map((error) => `Blueprint ${error}`);
  const validate = schemas.get('change-plan');
  if (!validate(plan)) errors.push(...schemaDiagnostics(validate.errors));
  if (errors.length) return errors;
  const apps = Object.values(blueprint.apps);
  if (plan.schema_version === '0.1') {
    if (apps.some((app) => app.views)) {
      errors.push('/blueprint: change plan v0.1 does not cover view configuration steps.');
    }
    if (apps.some((app) => app.reports)) {
      errors.push('/blueprint: change plan v0.1 does not cover report configuration steps.');
    }
    if (apps.some((app) => app.reminders)) {
      errors.push('/blueprint: change plan v0.1 does not cover reminder configuration steps.');
    }
  }
  if (errors.length) return errors;

  if (plan.blueprint.blueprint_id !== blueprint.blueprint_id) errors.push('/blueprint/blueprint_id: supplied blueprint identity mismatch.');
  if (plan.blueprint.sha256 !== blueprintSha256(blueprintBytes)) errors.push('/blueprint/sha256: supplied blueprint byte digest mismatch.');
  if (!canonicalHttpsOrigin(plan.target.environment_origin)) errors.push('/target/environment_origin: canonical HTTPS origin required.');
  if (plan.baseline.status === 'referenced') {
    if (plan.baseline.environment_origin !== plan.target.environment_origin) errors.push('/baseline/environment_origin: target origin mismatch.');
    if (plan.baseline.provenance !== plan.provenance) errors.push('/baseline/provenance: plan provenance mismatch.');
    const date = new Date(plan.baseline.captured_at);
    if (!Number.isFinite(date.getTime()) || date.toISOString().replace('.000Z', 'Z') !== plan.baseline.captured_at) errors.push('/baseline/captured_at: valid UTC calendar timestamp required.');
  }

  const steps = new Map();
  const owners = new Map(Object.keys(blueprint.apps).map((app) => [app, new Map(phases.map((phase) => [phase, []]))]));
  for (const [index, step] of plan.steps.entries()) {
    const prefix = `/steps/${index}`;
    if (steps.has(step.id)) errors.push(`${prefix}/id: duplicate step identity.`);
    const ancestors = new Set();
    for (const dependency of step.depends_on) {
      const prior = steps.get(dependency);
      if (!prior) errors.push(`${prefix}/depends_on: dependency must name an earlier step.`);
      else {
        ancestors.add(dependency);
        for (const ancestor of prior.ancestors) ancestors.add(ancestor);
      }
    }
    let owner;
    if (step.action === 'create_app') {
      owner = step.blueprint_app;
      if (!owners.has(owner)) errors.push(`${prefix}/blueprint_app: unknown blueprint App reference.`);
    } else {
      const creation = steps.get(step.target.created_by);
      if (!creation || creation.step.action !== 'create_app') errors.push(`${prefix}/target/created_by: preceding create_app required.`);
      else {
        owner = creation.owner;
        if (!ancestors.has(step.target.created_by)) errors.push(`${prefix}/depends_on: target creation must be a dependency ancestor.`);
      }
    }
    if (owners.has(owner)) owners.get(owner).get(step.action).push({ id: step.id, ancestors, index });
    if (!steps.has(step.id)) steps.set(step.id, { step, owner, ancestors });
  }
  for (const [appIndex, appPhases] of [...owners.values()].entries()) {
    const app = apps[appIndex];
    const settings = [];
    for (const [property, phase] of optionalConfigurations) {
      if (app[property]) settings.push(phase);
      else if (appPhases.get(phase).length) errors.push(`/apps/[${appIndex}]: ${phase} requires a matching blueprint configuration.`);
    }
    const phaseGroups = corePhases.map((phase) => [phase]);
    if (settings.length) phaseGroups.push(settings);
    phaseGroups.push(['deploy_app']);
    let priorIds = [];
    for (const group of phaseGroups) {
      const groupIds = [];
      for (const phase of group) {
        const matches = appPhases.get(phase);
        if (matches.length !== 1) {
          errors.push(`/apps/[${appIndex}]: exactly one ${phase} step required.`);
          continue;
        }
        const [{ id, ancestors, index }] = matches;
        if (priorIds.some((prior) => !ancestors.has(prior))) {
          errors.push(`/steps/${index}/depends_on: same App prior phase must be a dependency ancestor.`);
        }
        groupIds.push(id);
      }
      priorIds = groupIds;
    }
  }

  const remaining = new Set(Object.entries(blueprint.apps).flatMap(([app, value]) => Object.keys(value.acceptance).map((criterion) => `${app}/${criterion}`)));
  for (const [index, acceptance] of plan.verification.acceptance.entries()) {
    if (!remaining.delete(`${acceptance.blueprint_app}/${acceptance.criterion}`)) errors.push(`/verification/acceptance/${index}: unknown or repeated blueprint acceptance reference.`);
  }
  if (remaining.size) errors.push('/verification/acceptance: every blueprint acceptance criterion must be covered exactly once.');
  return errors;
}
