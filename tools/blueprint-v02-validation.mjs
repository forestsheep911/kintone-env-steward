import { isDeepStrictEqual } from 'node:util';

export function ownValue(map, key) {
  return map && Object.hasOwn(map, key) ? map[key] : undefined;
}

export function resolveBlueprintField(blueprint, path) {
  const fields = ownValue(blueprint.apps, path.app)?.fields;
  const field = path.table === undefined ? ownValue(fields, path.field) : ownValue(ownValue(fields, path.table)?.fields, path.field);
  return field?.type === 'table' ? undefined : field;
}

function scaledDecimal(value, scale) {
  if (!/^-?(0|[1-9][0-9]*)(\.[0-9]*[1-9])?$/.test(value) || value === '-0') return null;
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
  if (fraction.length > scale) return null;
  const integer = BigInt(whole + fraction.padEnd(scale, '0'));
  return negative ? -integer : integer;
}

function compatible(source, target) {
  if (!source || !target || source.type !== target.type || source.format !== target.format) return false;
  if (source.type === 'number') return source.scale === target.scale;
  if (source.type === 'enum') return isDeepStrictEqual(source.options.map((item) => item.value).sort(), target.options.map((item) => item.value).sort());
  return true;
}

function localInScope(path, scope) {
  return path.table === undefined || path.table === scope.table;
}


const minSignedLong = -(2n ** 63n);
const maxSignedLong = 2n ** 63n - 1n;
const sortableTypes = new Set(['text', 'number', 'date', 'datetime']);

function placementRef(item) {
  return typeof item === 'string' ? item : item.field;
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

function validateNumberBounds(field, path, errors) {
  const scale = field.scale ?? 0;
  const [min, max] = [field.minimum, field.maximum].map((value) => (value === undefined ? undefined : scaledDecimal(value, scale)));
  if (min === null || max === null || (min !== undefined && max !== undefined && min > max)) {
    errors.push(`${path}: decimal-bounds constraint failed.`);
    return;
  }
  const factor = 10n ** BigInt(scale);
  if ([min, max].some((value) => value !== undefined && (value < minSignedLong * factor || value > maxSignedLong * factor))) {
    errors.push(`${path}: number bounds must stay within the signed 64-bit integer range.`);
  }
}

function placeLayout(fields, layout, path, placed, inGroup, errors) {
  for (const row of layout) for (const item of row.fields) {
    const ref = placementRef(item);
    const field = ownValue(fields, ref);
    if (!field) {
      errors.push(`${path}/layout: unknown local field reference.`);
      continue;
    }
    if (placed.has(ref)) errors.push(`${path}/layout: repeated field reference.`);
    placed.add(ref);
    const container = field.type === 'table' || field.type === 'group';
    if (container && inGroup) errors.push(`${path}/layout: groups may contain only leaf fields.`);
    if (typeof item === 'string') continue;
    if (container) errors.push(`${path}/layout: tables and groups take no placement size.`);
    else if (item.inner_height !== undefined && field.type !== 'multiline_text') errors.push(`${path}/layout: inner height requires a multiline text field.`);
  }
}

function validateDerivedFields(fields, path, errors) {
  for (const [index, field] of Object.values(fields).entries()) {
    const at = `${path}/fields/[${index}]`;
    if (field.business_date) {
      const { datetime, time_zone: timeZone } = field.business_date;
      const source = ownValue(fields, datetime);
      if (source?.type !== 'datetime' || !source.required) {
        errors.push(`${at}/business_date/datetime: business date requires a required date-time field at the same table level.`);
      }
      if (field.required || field.ownership !== 'derived') {
        errors.push(`${at}/business_date: a business date is derived and cannot be required.`);
      }
      if (!recognizedTimeZone(timeZone)) errors.push(`${at}/business_date/time_zone: use a recognized regional time zone ID.`);
    }
    if (field.type !== 'calculated') continue;
    const { kind, start, end, input } = field.calculation;
    if (kind === 'elapsed_minutes') {
      const validInput = (ref) => ownValue(fields, ref)?.type === 'datetime' && fields[ref].required;
      if (start === end || ![start, end].every(validInput)) {
        errors.push(`${at}/calculation: elapsed minutes require two distinct required date-time fields at the same table level.`);
      }
    } else if (ownValue(fields, input)?.type !== 'number') {
      errors.push(`${at}/calculation/input: reference a number field at the same table level.`);
    }
  }
}

function validateAppSettings(app, prefix, errors) {
  const { views = [], reports = [], reminders } = app;
  const field = (ref) => ownValue(app.fields, ref);
  function validateFilter(filter, path) {
    if (!filter) return;
    const selector = field(filter.field);
    if (filter.business_date) {
      const day = filter.business_date;
      const parsed = new Date(`${day}T00:00:00Z`);
      if (!selector?.business_date || day.startsWith('0000') || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) {
        errors.push(`${path}/filter: business date filters require a derived business-date field outside a table and a valid calendar date.`);
      }
    } else if (filter.operator) {
      const comparison = BigInt(filter.value);
      if (!['number', 'calculated'].includes(selector?.type) || comparison < minSignedLong || comparison > maxSignedLong) {
        errors.push(`${path}/filter: an integer comparison requires a number or calculated field outside a table and a signed 64-bit value.`);
      }
    } else if (selector?.type !== 'enum' || filter.values.some((value) => !selector.options.some((option) => option.value === value))) {
      errors.push(`${path}/filter: values must be option values of an enum field outside a table.`);
    }
  }

  const viewNames = new Set();
  for (const [index, view] of views.entries()) {
    const path = `${prefix}/views/${index}`;
    if (viewNames.has(view.name)) errors.push(`${path}: duplicate view name.`);
    viewNames.add(view.name);
    if (view.columns.some((ref) => !field(ref) || field(ref).type === 'group')) {
      errors.push(`${path}/columns: view columns must reference non-group fields outside tables.`);
    }
    const sortFields = new Set();
    for (const rule of view.sort) {
      if (!sortableTypes.has(field(rule.field)?.type)) errors.push(`${path}/sort: text, number, date or date-time field outside a table required.`);
      if (sortFields.has(rule.field)) errors.push(`${path}/sort: repeated sort field.`);
      sortFields.add(rule.field);
    }
    validateFilter(view.filter, path);
  }

  const reportNames = new Set();
  for (const [index, report] of reports.entries()) {
    const path = `${prefix}/reports/${index}`;
    if (reportNames.has(report.name)) errors.push(`${path}: duplicate report name.`);
    reportNames.add(report.name);
    if (report.chart === 'table') {
      const refs = report.group_by.map(({ field: ref }) => ref);
      if (new Set(refs).size !== refs.length) errors.push(`${path}/group_by: repeated group field.`);
      if (refs.some((ref) => field(ref)?.type !== 'enum' && !field(ref)?.business_date)) {
        errors.push(`${path}/group_by: table reports require enum or derived business-date fields outside tables.`);
      }
    } else if (field(report.group_by)?.type !== 'enum') {
      errors.push(`${path}/group_by: an enum field outside a table is required.`);
    }
    if (report.aggregate.type === 'sum' && field(report.aggregate.field)?.type !== 'number') {
      errors.push(`${path}/aggregate: sum requires a number field outside a table.`);
    }
    validateFilter(report.filter, path);
  }

  if (!reminders) return;
  if (!recognizedTimeZone(reminders.time_zone)) errors.push(`${prefix}/reminders/time_zone: use a recognized regional time zone ID.`);
  for (const [index, rule] of reminders.rules.entries()) {
    const path = `${prefix}/reminders/rules/${index}`;
    if (!['date', 'datetime'].includes(field(rule.date_field)?.type)) errors.push(`${path}/date_field: a date or date-time field outside a table is required.`);
    if (field(rule.recipient_field)?.type !== 'user') errors.push(`${path}/recipient_field: a user selection field outside a table is required.`);
    validateFilter(rule.filter, path);
  }
}

export function validateBlueprintV02(blueprint) {
  const errors = [];
  for (const [appIndex, [appId, app]] of Object.entries(blueprint.apps).entries()) {
    const prefix = `/apps/[${appIndex}]`;
    const keys = app.keys ?? {};
    const references = app.references ?? {};
    const codes = new Set();
    function validateFields(fields, path) {
      for (const field of Object.values(fields)) {
        if (codes.has(field.code)) errors.push(`${path}: duplicate field code.`);
        codes.add(field.code);
        if (field.type === 'number') validateNumberBounds(field, path, errors);
        if (field.type === 'enum' && new Set(field.options.map((item) => item.value)).size !== field.options.length) errors.push(`${path}: enum-values constraint failed.`);
        if (field.type !== 'table') continue;
        if (field.row_identity !== undefined) {
          const identity = ownValue(field.fields, field.row_identity);
          if (!identity || identity.type !== 'text' || identity.format !== 'uuid' || !identity.required || identity.ownership !== 'fixed') errors.push(`${path}: row-identity constraint failed.`);
        }
        if (field.min_rows > field.max_rows) errors.push(`${path}: table-bounds constraint failed.`);
        validateFields(field.fields, `${path}/fields`);
        const placed = new Set();
        placeLayout(field.fields, field.layout, `${path}/fields`, placed, false, errors);
        if (Object.keys(field.fields).some((ref) => !placed.has(ref))) errors.push(`${path}/fields/layout: every declared field must appear exactly once.`);
        validateDerivedFields(field.fields, `${path}/fields`, errors);
      }
    }
    validateFields(app.fields, prefix);
    const placed = new Set();
    placeLayout(app.fields, app.layout, prefix, placed, false, errors);
    for (const group of Object.values(app.fields)) {
      if (group.type === 'group') placeLayout(app.fields, group.layout, `${prefix}/groups`, placed, true, errors);
    }
    if (Object.keys(app.fields).some((ref) => !placed.has(ref))) errors.push(`${prefix}/layout: every declared field must appear exactly once.`);
    validateDerivedFields(app.fields, prefix, errors);
    validateAppSettings(app, prefix, errors);

    for (const [keyIndex, key] of Object.values(keys).entries()) {
      const path = `${prefix}/keys/[${keyIndex}]`;
      const leaves = key.fields.map((field) => resolveBlueprintField(blueprint, { app: appId, ...field }));
      if (leaves.some((leaf) => !leaf || leaf.type === 'group')) errors.push(`${path}: key-leaf constraint failed.`);
      if (key.scope === 'record') {
        if (key.fields.some((field) => field.table !== undefined)) errors.push(`${path}: record-key-scope constraint failed.`);
        if (key.enforcement === 'platform_unique' && (leaves.length !== 1 || !['text', 'number'].includes(leaves[0]?.type) || leaves[0].business_date)) errors.push(`${path}: platform-unique constraint failed.`);
      } else {
        const table = ownValue(app.fields, key.table);
        const parent = key.fields.slice(0, -1);
        const identity = key.fields.at(-1);
        const parentKey = Object.values(keys).some((candidate) => candidate.scope === 'record' && isDeepStrictEqual(candidate.fields, parent));
        if (table?.type !== 'table' || table.row_identity === undefined || !parentKey || parent.some((field) => field.table !== undefined)
          || leaves.slice(0, -1).some((field) => !field?.required || field.ownership !== 'fixed')
          || identity.table !== key.table || identity.field !== table.row_identity) errors.push(`${path}: row-parent-identity constraint failed.`);
      }
    }
    for (const [referenceIndex, reference] of Object.values(references).entries()) {
      const path = `${prefix}/references/[${referenceIndex}]`;
      if (reference.scope.table !== undefined && ownValue(app.fields, reference.scope.table)?.type !== 'table') errors.push(`${path}: reference-scope constraint failed.`);
      const source = reference.from.map((field) => resolveBlueprintField(blueprint, { app: appId, ...field }));
      if (reference.from.some((field) => !localInScope(field, reference.scope))) errors.push(`${path}: reference-source-scope constraint failed.`);
      let targets = [reference.to];
      if (reference.targets) {
        const discriminator = resolveBlueprintField(blueprint, { app: appId, ...reference.discriminator });
        if (!localInScope(reference.discriminator, reference.scope) || discriminator?.type !== 'enum'
          || !isDeepStrictEqual(discriminator.options.map((option) => option.value).sort(), Object.keys(reference.targets).sort())) errors.push(`${path}: discriminator-coverage constraint failed.`);
        targets = Object.values(reference.targets);
      }
      for (const target of targets) {
        const key = ownValue(ownValue(blueprint.apps, target.app)?.keys, target.key);
        if (!key) {
          errors.push(`${path}: reference-target-key constraint failed.`);
          continue;
        }
        const targetFields = key.fields.map((field) => resolveBlueprintField(blueprint, { app: target.app, ...field }));
        if (source.length !== targetFields.length || source.some((field, index) => !compatible(field, targetFields[index]))) errors.push(`${path}: reference-tuple constraint failed.`);
      }
    }
  }
  return errors;
}