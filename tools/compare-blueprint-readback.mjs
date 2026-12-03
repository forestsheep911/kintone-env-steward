import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { parseStrictJson } from './strict-json.mjs';

const endpoints = {
  properties: 'app/form/fields',
  layout: 'app/form/layout',
  views: 'app/views',
  reports: 'app/reports',
  reminders: 'app/notifications/reminder',
};
const systemTypes = new Set([
  'RECORD_NUMBER', 'CREATOR', 'CREATED_TIME', 'MODIFIER', 'UPDATED_TIME',
  'CATEGORY', 'STATUS', 'STATUS_ASSIGNEE',
]);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const positiveInteger = (value) => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
const childPath = (path, key) => path + '/' + String(key).replaceAll('~', '~0').replaceAll('/', '~1');

function compareExact(expected, actual, path, differences) {
  if (Array.isArray(expected) && Array.isArray(actual) && expected.length === actual.length) {
    expected.forEach((item, index) => compareExact(item, actual[index], childPath(path, index), differences));
  } else if (isObject(expected) && isObject(actual)) {
    for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
      const next = childPath(path, key);
      if (!Object.hasOwn(expected, key) || !Object.hasOwn(actual, key)) differences.push(next);
      else compareExact(expected[key], actual[key], next, differences);
    }
  } else if (!isDeepStrictEqual(expected, actual)) {
    differences.push(path);
  }
}

function compareFields(expected, actual, path, differences, allowSystemFields = false) {
  if (!isObject(expected) || !isObject(actual)) {
    differences.push(path);
    return;
  }
  for (const code of Object.keys(actual)) {
    if (!Object.hasOwn(expected, code) && (!allowSystemFields || !systemTypes.has(actual[code]?.type))) {
      differences.push(childPath(path, code));
    }
  }
  for (const [code, field] of Object.entries(expected)) {
    const next = childPath(path, code);
    if (!Object.hasOwn(actual, code) || !isObject(field) || !isObject(actual[code])) {
      differences.push(next);
      continue;
    }
    const recorded = actual[code];
    for (const [key, value] of Object.entries(field)) {
      const property = childPath(next, key);
      if (key === 'fields') compareFields(value, recorded[key], property, differences);
      else compareExact(value, Object.hasOwn(recorded, key) ? recorded[key] : undefined, property, differences);
    }
  }
}

function withoutUnspecifiedWidths(expected, actual, path, defaults, isPlacement = false) {
  if (Array.isArray(expected) && Array.isArray(actual)) {
    return actual.map((item, index) => withoutUnspecifiedWidths(expected[index], item, childPath(path, index), defaults, isPlacement));
  }
  if (!isObject(expected) || !isObject(actual)) return actual;

  const projected = { ...actual };
  if (isPlacement && expected.type === actual.type && expected.code === actual.code &&
      typeof expected.code === 'string' && !Object.hasOwn(expected.size ?? {}, 'width') &&
      positiveInteger(actual.size?.width)) {
    const { width, ...rest } = actual.size;
    if (Object.keys(rest).length || Object.hasOwn(expected, 'size')) projected.size = rest;
    else delete projected.size;
    defaults.push({ path: childPath(childPath(path, 'size'), 'width'), width });
  }

  for (const key of ['fields', 'layout']) {
    if (Object.hasOwn(actual, key)) {
      projected[key] = withoutUnspecifiedWidths(expected[key], actual[key], childPath(path, key), defaults, key === 'fields');
    }
  }
  return projected;
}

function compareNamedSettings(expected, actual, path, differences) {
  if (!isObject(actual)) {
    differences.push(path);
    return;
  }
  const withoutIds = Object.fromEntries(Object.entries(actual).map(([key, value]) => {
    if (!isObject(value) || !positiveInteger(value.id)) {
      differences.push(childPath(childPath(path, key), 'id'));
      return [key, value];
    }
    const { id, ...settings } = value;
    return [key, settings];
  }));
  compareExact(expected, withoutIds, path, differences);
}

function validateCompiled(expected) {
  const definitions = (value) => isObject(value) && Object.keys(value).length > 0 && Object.values(value).every(isObject);
  return isObject(expected) && Object.keys(expected).every((key) => Object.hasOwn(endpoints, key)) &&
    definitions(expected.properties) &&
    Array.isArray(expected.layout) && expected.layout.length > 0 && expected.layout.every(isObject) &&
    ['views', 'reports'].every((key) => !Object.hasOwn(expected, key) || definitions(expected[key])) &&
    (!Object.hasOwn(expected, 'reminders') || (isObject(expected.reminders) &&
      Array.isArray(expected.reminders.notifications) && typeof expected.reminders.timezone === 'string'));
}

export function compareBlueprintReadback(expected, observed) {
  const differences = [];
  const unspecifiedWidths = [];
  const revisions = new Set();
  const checked = Object.keys(endpoints).filter((key) => Object.hasOwn(expected, key));

  for (const key of checked) {
    const endpoint = endpoints[key];
    const body = Object.hasOwn(observed, endpoint) ? observed[endpoint] : null;
    const properties = key === 'reminders' ? ['notifications', 'timezone'] : [key];
    if (!isObject(body) || !properties.every((property) => Object.hasOwn(body, property)) || !positiveInteger(body.revision)) {
      differences.push('/readback/' + endpoint);
      continue;
    }
    revisions.add(body.revision);
    const path = '/' + key;
    if (key === 'properties') compareFields(expected[key], body[key], path, differences, true);
    else if (key === 'layout') {
      const normalized = withoutUnspecifiedWidths(expected[key], body[key], path, unspecifiedWidths);
      compareExact(expected[key], normalized, path, differences);
    } else if (key === 'reminders') {
      const { notifications, timezone } = body;
      compareExact(expected[key], { notifications, timezone }, path, differences);
    } else compareNamedSettings(expected[key], body[key], path, differences);
  }
  if (revisions.size > 1) differences.push('/readback/revision');

  return {
    matches: differences.length === 0,
    revision: revisions.size === 1 ? [...revisions][0] : null,
    checked,
    differences,
    unspecified_widths: unspecifiedWidths,
  };
}

function main(args) {
  const usage = 'Usage: node tools/compare-blueprint-readback.mjs <compiled.json> <published-readback.json>';
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage);
    return 0;
  }
  if (args.length !== 2 || args.some((arg) => arg.startsWith('-'))) {
    console.error(usage);
    return 2;
  }
  let inputs;
  try {
    inputs = args.map((path) => parseStrictJson(readFileSync(path)));
  } catch {
    console.error('Unable to read a local input.');
    return 2;
  }
  if (inputs.some((input) => input.errors.length)) {
    inputs.forEach((input, index) => input.errors.forEach((error) => console.error('Input ' + (index + 1) + ': ' + error)));
    return 2;
  }
  const [expected, observed] = inputs.map((input) => input.value);
  if (!validateCompiled(expected) || !isObject(observed)) {
    console.error('Expected compiler output and an object of official API responses.');
    return 2;
  }
  const result = compareBlueprintReadback(expected, observed);
  console.log(JSON.stringify(result, null, 2));
  return result.matches ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
