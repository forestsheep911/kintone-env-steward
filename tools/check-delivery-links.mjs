import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { parseStrictJson, schemaDiagnostics } from './strict-json.mjs';

const schemaPath = new URL('../plugins/kintone-env-steward/skills/kintone-intake-operator/references/delivery-links.schema.json', import.meta.url);
const validateInput = new Ajv2020({ strict: true, allErrors: true }).compile(
  JSON.parse(readFileSync(schemaPath, 'utf8')),
);

function readUrl(raw, origin) {
  if (!/^https:\/\//.test(raw) && !(origin && /^\/k\//.test(raw))) return null;
  if (/[\s\\]/.test(raw) || !URL.canParse(raw, origin)) return null;
  const url = new URL(raw, origin);
  return url.protocol === 'https:' && !url.username && !url.password ? url : null;
}

function readSpace(url) {
  if (!url || !/^\/k\/?$/.test(url.pathname) || url.search) return null;
  return /^#\/space\/([1-9][0-9]*)(?:\/thread\/[1-9][0-9]*)?\/?$/.exec(url.hash)?.[1] ?? null;
}

function requireUnique(values, description) {
  if (new Set(values).size !== values.length) throw new Error(description + ' must be unique.');
}

function expectedPath(link, app) {
  if (link.kind === 'mobile') return '/k/m/' + app.app_id + '/';
  const root = '/k/' + app.app_id;
  if (link.kind === 'app') return root + '/';
  const settings = link.kind === 'list' ? app.views : app.reports;
  const setting = settings.find(({ name }) => name === link.setting_name);
  if (!setting) throw new Error('Expected link names a setting absent from the published App.');
  return root + (link.kind === 'list' ? '/?view=' : '/report?report=') + setting.id;
}

export function checkDeliveryLinks(data) {
  if (!validateInput(data)) throw new Error(schemaDiagnostics(validateInput.errors).join('\n'));
  const home = readUrl(data.space_url);
  const spaceId = readSpace(home);
  if (!spaceId) throw new Error('A formal HTTPS Space URL is required.');
  const observedPage = readUrl(data.observed_page, home.origin);
  if (observedPage?.origin !== home.origin || readSpace(observedPage) !== spaceId) {
    throw new Error('Browser evidence must come from the formal delivery Space.');
  }

  requireUnique(data.apps.map(({ app_id }) => app_id), 'App IDs');
  requireUnique(data.expected_links.map(({ label }) => label), 'Expected link labels');
  const apps = new Map(data.apps.map((app) => [app.app_id, app]));
  const targetAppIds = new Set(data.expected_links.map(({ app_id }) => app_id));
  for (const app of apps.values()) {
    if (app.space_id !== spaceId || !targetAppIds.has(app.app_id)) {
      throw new Error('Each documented App must belong to the delivery Space and have an expected entry.');
    }
    for (const settings of [app.views, app.reports]) {
      requireUnique(settings.map(({ name }) => name), 'Published names within each settings collection');
      requireUnique(settings.map(({ id }) => id), 'Published IDs within each settings collection');
    }
  }

  const links = data.expected_links.map((link) => {
    const app = apps.get(link.app_id);
    if (!app) throw new Error('Expected link uses an App outside the supplied delivery inventory.');
    const expected = expectedPath(link, app);
    const matches = data.observed_links.filter(({ label }) => label === link.label);
    if (!matches.length) return { label: link.label, expected, status: 'missing' };
    if (matches.length !== 1) return { label: link.label, expected, status: 'duplicate' };
    const url = readUrl(matches[0].href, home.origin);
    const expectedUrl = new URL(expected, home.origin);
    const status = url?.origin === home.origin
      && url.pathname.replace(/\/$/, '') === expectedUrl.pathname.replace(/\/$/, '')
      && url.search === expectedUrl.search && !url.hash
      ? 'matched' : 'different_target';
    return { label: link.label, expected, status };
  });
  return {
    result: links.every(({ status }) => status === 'matched') ? 'passed' : 'failed',
    space_url: data.space_url,
    apps: data.apps.map(({ app_id, published_revision }) => ({ app_id, published_revision })),
    links,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node tools/check-delivery-links.mjs <evidence.json>');
    const input = parseStrictJson(readFileSync(process.argv[2]));
    if (input.errors.length) throw new Error(input.errors.join('\n'));
    const result = checkDeliveryLinks(input.value);
    console.log(JSON.stringify(result, null, 2));
    if (result.result !== 'passed') process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
