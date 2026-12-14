import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { validateBlueprint } from './blueprint-plan-validation.mjs';
import { parseStrictJson } from './strict-json.mjs';

const fieldTypes = {
  text: 'SINGLE_LINE_TEXT',
  multiline_text: 'MULTI_LINE_TEXT',
  number: 'NUMBER',
  calculated: 'CALC',
  enum: 'DROP_DOWN',
  date: 'DATE',
  datetime: 'DATETIME',
  user: 'USER_SELECT',
  table: 'SUBTABLE',
  group: 'GROUP',
};

// Kintone stores number bounds as integers; widen decimal bounds so no valid value is rejected.
export function nativeIntegerBound(value, lower) {
  const [whole, fraction = ''] = value.split('.');
  const truncated = BigInt(whole);
  if (!/[1-9]/.test(fraction)) return truncated.toString();
  const adjustment = lower && value.startsWith('-') ? -1n : !lower && !value.startsWith('-') ? 1n : 0n;
  return (truncated + adjustment).toString();
}

function platformUniqueFields(app) {
  return new Set(Object.values(app.keys ?? {})
    .filter((key) => key.scope === 'record' && key.enforcement === 'platform_unique')
    .map((key) => key.fields[0].field));
}

function compileLeaf(field, siblings, unique) {
  const { type, code, label } = field;
  if (type === 'calculated') {
    const { kind, start, end, input, divisor, display_scale: displayScale } = field.calculation;
    const elapsed = kind === 'elapsed_minutes';
    return {
      type: fieldTypes[type], code, label,
      expression: elapsed ? `(${siblings[end].code}-${siblings[start].code})/60` : `${siblings[input].code}/${divisor}`,
      format: 'NUMBER', displayScale: elapsed ? '0' : String(displayScale),
    };
  }
  const result = { type: fieldTypes[type], code, label, required: field.required };
  if (unique) result.unique = true;
  if (field.max_length !== undefined) result.maxLength = String(field.max_length);
  if (field.business_date) {
    const { datetime, time_zone: timeZone } = field.business_date;
    result.expression = `DATE_FORMAT(${siblings[datetime].code}, "YYYY-MM-dd", ${JSON.stringify(timeZone)})`;
    result.hideExpression = false;
  }
  if (field.minimum !== undefined) result.minValue = nativeIntegerBound(field.minimum, true);
  if (field.maximum !== undefined) result.maxValue = nativeIntegerBound(field.maximum, false);
  if (field.scale !== undefined) result.displayScale = String(field.scale);
  if (field.default_now !== undefined) result.defaultNowValue = field.default_now;
  if (field.options) {
    result.options = Object.fromEntries(field.options.map((option, index) => [option.label, { label: option.label, index: String(index) }]));
  }
  return result;
}

function placementSize(item) {
  const size = {};
  if (typeof item === 'string') return size;
  if (item.width !== undefined) size.width = String(item.width);
  if (item.inner_height !== undefined) size.innerHeight = String(item.inner_height);
  return Object.keys(size).length ? { size } : {};
}

function compileForm(app) {
  const properties = new Map();
  const unique = platformUniqueFields(app);
  const ref = (item) => (typeof item === 'string' ? item : item.field);
  const leafLayout = (definition, item) => ({ type: definition.type, code: definition.code, ...placementSize(item) });

  function compileRows(layout) {
    const rows = [];
    for (const row of layout) {
      let fields = [];
      const flush = () => {
        if (fields.length) rows.push({ type: 'ROW', fields });
        fields = [];
      };
      for (const item of row.fields) {
        const id = ref(item);
        const field = app.fields[id];
        const type = fieldTypes[field.type];
        if (field.type === 'group') {
          flush();
          properties.set(field.code, { type, code: field.code, label: field.label, openGroup: field.open_by_default });
          rows.push({ type, code: field.code, layout: compileRows(field.layout) });
        } else if (field.type === 'table') {
          flush();
          const columns = field.layout.flatMap((childRow) => childRow.fields).map((child) => {
            const definition = compileLeaf(field.fields[ref(child)], field.fields, false);
            return [definition, child];
          });
          properties.set(field.code, {
            type, code: field.code, label: field.label,
            fields: Object.fromEntries(columns.map(([definition]) => [definition.code, definition])),
          });
          rows.push({ type, code: field.code, fields: columns.map(([definition, child]) => leafLayout(definition, child)) });
        } else {
          const definition = compileLeaf(field, app.fields, unique.has(id));
          properties.set(definition.code, definition);
          fields.push(leafLayout(definition, item));
        }
      }
      flush();
    }
    return rows;
  }

  const layout = compileRows(app.layout);
  return { properties: Object.fromEntries(properties), layout };
}

function compileFilter(filter, fields) {
  if (!filter) return '';
  if (filter.business_date) return `${fields[filter.field].code} = ${JSON.stringify(filter.business_date)}`;
  if (filter.operator) return `${fields[filter.field].code} ${filter.operator} ${JSON.stringify(filter.value)}`;
  const { options } = fields[filter.field];
  const values = filter.values.map((value) => JSON.stringify(options.find((option) => option.value === value).label)).join(', ');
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

export function compileBlueprintConfiguration(app) {
  const result = compileForm(app);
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
  const { apps } = parsed.value;
  if (!Object.hasOwn(apps, args[1])) {
    console.error('The requested App is not defined in the blueprint.');
    return 1;
  }
  const result = compileBlueprintConfiguration(apps[args[1]]);
  console.log(JSON.stringify(result, null, 2));
  return 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
