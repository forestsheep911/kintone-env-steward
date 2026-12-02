import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { parseStrictJson, schemaDiagnostics } from './strict-json.mjs';

const schemaPath = new URL('../plugins/kintone-env-steward/skills/kintone-intake-operator/references/report-drilldown.schema.json', import.meta.url);
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(JSON.parse(readFileSync(schemaPath, 'utf8')));

function indexGroups(groups) {
  const indexed = new Map();
  for (const group of groups) {
    const key = JSON.stringify([group.role, group.bucket]);
    if (indexed.has(key)) throw new Error('Each role and report group must be distinct within its evidence.');
    indexed.set(key, group);
  }
  return indexed;
}

export function checkReportDrilldown(data) {
  if (!validate(data)) throw new Error(schemaDiagnostics(validate.errors).join('\n'));
  const { expected, browser_observed: observed } = data;
  if (expected.report_url !== observed.report_url || expected.published_revision !== observed.published_revision) {
    throw new Error('Browser evidence must match the expected report and published App revision.');
  }
  if (!expected.groups.length) throw new Error('At least one expected role and group is required.');

  const browserGroups = indexGroups(observed.groups);
  const groups = [];
  for (const [key, { role, bucket, total, record_keys: recordKeys }] of indexGroups(expected.groups)) {
    const browser = browserGroups.get(key);
    if (!browser) {
      groups.push({ role, bucket, status: 'unverified' });
      continue;
    }
    browserGroups.delete(key);
    const expectedKeys = new Set(recordKeys);
    const browserKeys = new Set(browser.record_keys);
    const missing = recordKeys.filter((recordKey) => !browserKeys.has(recordKey));
    const unexpected = browser.record_keys.filter((recordKey) => !expectedKeys.has(recordKey));
    const status = total === browser.total && !missing.length && !unexpected.length ? 'passed' : 'failed';
    groups.push({ role, bucket, status, expected_total: total, observed_total: browser.total,
      missing_record_keys: missing, unexpected_record_keys: unexpected });
  }
  for (const { role, bucket, total, record_keys: recordKeys } of browserGroups.values()) {
    groups.push({ role, bucket, status: 'failed', observed_total: total, unexpected_record_keys: recordKeys });
  }

  const result = groups.some(({ status }) => status === 'failed') ? 'failed'
    : groups.some(({ status }) => status === 'unverified') ? 'partial' : 'passed';
  return { report_url: expected.report_url, published_revision: expected.published_revision, result, groups };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node tools/check-report-drilldown.mjs <evidence.json>');
    const input = parseStrictJson(readFileSync(process.argv[2]));
    if (input.errors.length) throw new Error(input.errors.join('\n'));
    const result = checkReportDrilldown(input.value);
    console.log(JSON.stringify(result, null, 2));
    if (result.result !== 'passed') process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
