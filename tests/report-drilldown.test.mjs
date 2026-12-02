import assert from 'node:assert/strict';
import test from 'node:test';
import { checkReportDrilldown } from '../tools/check-report-drilldown.mjs';

function evidence() {
  const report = {
    report_url: 'https://dev.example.test/k/148/report?report=6036',
    published_revision: '14',
    groups: [
      { role: 'administrator', bucket: 'A', total: 102, record_keys: ['1', '2', '3'] },
      { role: 'ordinary', bucket: 'A', total: 5, record_keys: ['1', '2'] },
    ],
  };
  return { schema_version: '1.0', expected: report, browser_observed: structuredClone(report) };
}

test('correct totals still fail when a browser click exposes the wrong records', () => {
  const input = evidence();
  input.browser_observed.groups[1].record_keys = ['2', '3'];
  const result = checkReportDrilldown(input);
  assert.equal(result.result, 'failed');
  assert.deepEqual(result.groups.map(({ status }) => status), ['passed', 'failed']);
  assert.deepEqual(result.groups[1].missing_record_keys, ['1']);
  assert.deepEqual(result.groups[1].unexpected_record_keys, ['3']);
});

test('matches record contents regardless of order and keeps unobserved role groups open', () => {
  const input = evidence();
  input.browser_observed.groups[0].record_keys.reverse();
  assert.equal(checkReportDrilldown(input).result, 'passed');
  input.browser_observed.groups.pop();
  assert.equal(checkReportDrilldown(input).result, 'partial');
  assert.deepEqual(checkReportDrilldown(input).groups[1], { role: 'ordinary', bucket: 'A', status: 'unverified' });
});

test('extra browser groups and aggregates fail and a different revision cannot be compared', () => {
  const input = evidence();
  input.browser_observed.groups[0].total = 103;
  input.browser_observed.groups.push({ role: 'ordinary', bucket: 'B', total: 1, record_keys: ['4'] });
  const result = checkReportDrilldown(input);
  assert.equal(result.result, 'failed');
  assert.deepEqual(result.groups.map(({ status }) => status), ['failed', 'passed', 'failed']);
  input.browser_observed.published_revision = '15';
  assert.throws(() => checkReportDrilldown(input), /published App revision/);
});
