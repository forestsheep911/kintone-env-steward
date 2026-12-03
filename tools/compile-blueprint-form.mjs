import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { validateBlueprint } from './blueprint-plan-validation.mjs';
import { parseStrictJson } from './strict-json.mjs';

const fieldTypes = {
  text: 'SINGLE_LINE_TEXT',
  number: 'NUMBER',
  calculated: 'CALC',
  textarea: 'MULTI_LINE_TEXT',
  dropdown: 'DROP_DOWN',
  date: 'DATE',
  datetime: 'DATETIME',
  user_select: 'USER_SELECT',
  table: 'SUBTABLE',
  group: 'GROUP',
};

function compileScalar(field, fields) {
  const { type, code, label, required, unique, options, min_value: minValue, max_value: maxValue,
    default_now: defaultNowValue, business_date: businessDate } = field;
  if (type === 'calculated') {
    const { kind, start, end, input, divisor, display_scale: displayScale } = field.calculation;
    const elapsed = kind === 'elapsed_minutes';
    return {
      type: fieldTypes[type], code, label,
      expression: elapsed ? `(${fields[end].code}-${fields[start].code})/60` : `${fields[input].code}/${divisor}`,
      format: 'NUMBER', displayScale: elapsed ? '0' : String(displayScale),
    };
  }
  return {
    type: fieldTypes[type], code, label, required,
    ...(unique === undefined ? {} : { unique }),
    ...(businessDate ? {
      expression: `DATE_FORMAT(${fields[businessDate.datetime].code}, "YYYY-MM-dd", ${JSON.stringify(businessDate.time_zone)})`,
      hideExpression: false,
    } : {}),
    ...(minValue === undefined ? {} : { minValue }),
    ...(maxValue === undefined ? {} : { maxValue }),
    ...(defaultNowValue === undefined ? {} : { defaultNowValue }),
    ...(options ? { options: Object.fromEntries(options.map((choice, index) => (
      [choice, { label: choice, index: String(index) }]
    ))) } : {}),
  };
}

function compileForm(app, version) {
  const properties = new Map();

  function compilePlacement(placement, target) {
    const { field, width, inner_height: innerHeight } = placement;
    const definition = compileScalar(app.fields[field], app.fields);
    target.set(definition.code, definition);
    const size = {};
    if (width !== undefined) size.width = String(width);
    if (innerHeight !== undefined) size.innerHeight = String(innerHeight);
    return { type: definition.type, code: definition.code, ...(Object.keys(size).length ? { size } : {}) };
  }

  function compileRow(row) {
    const placements = version === '0.1' ? row.fields.map((field) => ({ field })) : row.fields;
    return { type: 'ROW', fields: placements.map((placement) => compilePlacement(placement, properties)) };
  }

  const layout = app.layout.map((row) => {
    if (version === '0.1' || row.type === 'row') return compileRow(row);
    const field = app.fields[row.field];
    const { code, label } = field;
    const type = fieldTypes[field.type];
    if (row.type === 'group') {
      properties.set(code, { type, code, label, openGroup: field.open_by_default });
      return { type, code, layout: row.layout.map(compileRow) };
    }
    const columns = new Map();
    const fields = row.fields.map((placement) => compilePlacement(placement, columns));
    properties.set(code, { type, code, label, fields: Object.fromEntries(columns) });
    return { type, code, fields };
  });
  return { properties: Object.fromEntries(properties), layout };
}

function compileFilter(filter, fields) {
  if (!filter) return '';
  if (filter.business_date) return `${fields[filter.field].code} = ${JSON.stringify(filter.business_date)}`;
  if (filter.operator) return `${fields[filter.field].code} ${filter.operator} ${JSON.stringify(filter.value)}`;
  const values = filter.values.map((value) => JSON.stringify(value)).join(', ');
  return fields[filter.field].code + ' in (' + values + ')';
}

function compileViews(app) {
  const { fields, views } = app;
  return Object.fromEntries(views.map(({ name, columns, filter, sort }, index) => [
    name,
    {
      type: 'LIST',
      name,
      index: String(index),
      fields: columns.map((ref) => fields[ref].code),
      filterCond: compileFilter(filter, fields),
      sort: sort.map(({ field, direction }) => fields[field].code + ' ' + direction).join(', '),
    },
  ]));
}

function compileReports(app) {
  const { fields, reports } = app;
  return Object.fromEntries(reports.map(({ name, chart, group_by: groupBy, aggregate, filter, sort }, index) => {
    const table = chart === 'table';
    const groups = table ? groupBy.map(({ field }) => ({ code: fields[field].code })) : [{ code: fields[groupBy].code }];
    const sorts = table ? groupBy.map(({ direction }, level) => ({
      by: 'GROUP' + (level + 1), order: direction.toUpperCase(),
    })) : [{ by: sort.by === 'group' ? 'GROUP1' : 'TOTAL', order: sort.direction.toUpperCase() }];
    return [name, {
      chartType: table ? 'TABLE' : 'COLUMN',
      ...(table ? {} : { chartMode: 'NORMAL' }),
      name,
      index: String(index),
      groups,
      aggregations: [aggregate.type === 'count' ? { type: 'COUNT' } : {
        type: 'SUM', code: fields[aggregate.field].code,
      }],
      filterCond: compileFilter(filter, fields),
      sorts,
      periodicReport: null,
    }];
  }));
}

function compileReminders({ reminders, fields }) {
  return {
    timezone: reminders.time_zone,
    notifications: reminders.rules.map((rule) => ({
      timing: { code: fields[rule.date_field].code, daysLater: String(rule.days_later), time: rule.time },
      filterCond: compileFilter(rule.filter, fields),
      title: rule.title,
      targets: [{ entity: { type: 'FIELD_ENTITY', code: fields[rule.recipient_field].code }, includeSubs: false }],
    })),
  };
}

export function compileBlueprintConfiguration(app, version) {
  const result = compileForm(app, version);
  if (app.views) result.views = compileViews(app);
  if (app.reports) result.reports = compileReports(app);
  if (app.reminders) result.reminders = compileReminders(app);
  return result;
}

function main(args) {
  const usage = 'Usage: node tools/compile-blueprint-form.mjs <local-blueprint.json> <logical-app-id>';
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage);
    return 0;
  }
  if (args.length !== 2 || args[0].startsWith('-')) {
    console.error(usage);
    return 2;
  }
  let bytes;
  try {
    bytes = readFileSync(args[0]);
  } catch {
    console.error('Unable to read local blueprint.');
    return 2;
  }
  const parsed = parseStrictJson(bytes);
  const errors = parsed.errors.length ? parsed.errors : validateBlueprint(parsed.value);
  if (errors.length) {
    errors.forEach((error) => console.error(error));
    return 1;
  }
  const { apps, schema_version: version } = parsed.value;
  if (!Object.hasOwn(apps, args[1])) {
    console.error('The requested App is not defined in the blueprint.');
    return 1;
  }
  const result = compileBlueprintConfiguration(apps[args[1]], version);
  console.log(JSON.stringify(result, null, 2));
  return 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
