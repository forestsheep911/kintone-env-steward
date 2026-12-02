import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import Ajv2020 from 'ajv/dist/2020.js';
import { parseStrictJson, schemaDiagnostics } from './strict-json.mjs';

const schema = new URL('../plugins/kintone-env-steward/skills/kintone-intake-operator/references/localized-app-review.schema.json', import.meta.url);
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(JSON.parse(readFileSync(schema, 'utf8')));
const locales = ['default', 'zh', 'ja', 'en'];

function hasSameFilter(actual, definition, dropdowns, locale) {
  if (!definition) return actual === '';
  const { field, option_indices: indices } = definition;
  const match = /^(\S+)\s+in\s*\((.*)\)$/.exec(actual);
  if (match?.[1] !== field) return false;
  const expected = indices.map((index) => dropdowns[field][index][locale]).sort();
  try {
    const labels = JSON.parse('[' + match[2] + ']');
    return labels.every((label) => typeof label === 'string') && isDeepStrictEqual(labels.sort(), expected);
  } catch {
    return false;
  }
}

export function checkLocalizedApp(input) {
  if (!validate(input)) throw new Error(schemaDiagnostics(validate.errors).join('\n'));
  const { glossary, readbacks } = input;
  for (const [field, options] of Object.entries(glossary.dropdowns)) {
    if (!Object.hasOwn(glossary.fields, field) ||
        locales.some((locale) => new Set(Object.values(options).map((names) => names[locale])).size !== Object.keys(options).length)) {
      throw new Error('Glossary dropdowns require a declared field and distinct labels per language.');
    }
  }
  for (const { filter } of glossary.views) {
    if (filter && (!Object.hasOwn(glossary.dropdowns, filter.field) ||
        filter.option_indices.some((index) => !Object.hasOwn(glossary.dropdowns[filter.field], index)))) {
      throw new Error('A glossary list filter must reference declared dropdown option indices.');
    }
  }
  if (locales.some((locale) => new Set(glossary.views.map(({ names }) => names[locale])).size !== glossary.views.length)) {
    throw new Error('Glossary list names must be unique in each language.');
  }

  const differences = [];
  const revision = readbacks.default.settings.revision;
  const baseFields = readbacks.default.fields.properties;
  const baseViews = Object.values(readbacks.default.lists.views);
  const viewIds = new Set();
  const baseline = glossary.views.map(({ names }) => {
    const matches = baseViews.filter((view) => view?.name === names.default);
    const id = matches.length === 1 ? matches[0].id : undefined;
    if (typeof id !== 'string' || !/^[1-9][0-9]*$/.test(id) || viewIds.has(id)) {
      differences.push({ locale: 'default', item: 'view ID', name: names.default });
      return null;
    }
    viewIds.add(id);
    return matches[0];
  });

  for (const locale of locales) {
    const { settings, fields, lists } = readbacks[locale];
    if ([settings, fields, lists].some((collection) => collection.revision !== revision)) {
      differences.push({ locale, item: 'revision' });
    }
    if (settings.name !== glossary.app_name[locale]) differences.push({ locale, item: 'app name' });
    for (const [code, labels] of Object.entries(glossary.fields)) {
      const field = Object.hasOwn(fields.properties, code) ? fields.properties[code] : null;
      if (field?.label !== labels[locale] || field.code !== code || !field.type || field.type !== baseFields[code]?.type) {
        differences.push({ locale, item: 'field', code });
      }
      if (!Object.hasOwn(glossary.dropdowns, code)) continue;
      const expected = Object.entries(glossary.dropdowns[code]).map(([index, names]) => [index, names[locale]]);
      const actual = Object.values(field?.options ?? {}).map((option) => [option?.index, option?.label]);
      if (field?.type !== 'DROP_DOWN' || !isDeepStrictEqual(actual.sort(), expected.sort())) {
        differences.push({ locale, item: 'dropdown options', code });
      }
    }
    for (const [index, { names, columns, filter, sort }] of glossary.views.entries()) {
      const name = names[locale];
      const base = baseline[index];
      const matches = base ? Object.values(lists.views).filter((view) => view?.id === base.id) : [];
      const view = matches.length === 1 ? matches[0] : null;
      if (view?.type !== 'LIST' || view.name !== name
          || !/^(0|[1-9][0-9]*)$/.test(base.index) || view.index !== base.index
          || !isDeepStrictEqual(view.fields, columns) || view.sort !== sort) {
        differences.push({ locale, item: 'list identity or layout', name });
      }
      if (view && !hasSameFilter(view.filterCond, filter, glossary.dropdowns, locale)) {
        differences.push({ locale, item: 'list filter', name });
      }
    }
  }
  return {
    result: differences.length ? 'failed' : 'passed',
    revision,
    checks: { locales, fields: Object.keys(glossary.fields).length, dropdowns: Object.keys(glossary.dropdowns).length, lists: glossary.views.length },
    differences,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node tools/check-localized-app.mjs <evidence.json>');
    const input = parseStrictJson(readFileSync(process.argv[2]));
    if (input.errors.length) throw new Error(input.errors.join('\n'));
    const result = checkLocalizedApp(input.value);
    console.log(JSON.stringify(result, null, 2));
    if (result.result !== 'passed') process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
