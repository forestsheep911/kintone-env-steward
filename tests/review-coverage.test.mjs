import assert from 'node:assert/strict';
import test from 'node:test';
import { checkReviewCoverage } from '../tools/check-review-coverage.mjs';

const fixture = () => ({
  source: {
    record_key: '2water.cybozu.com/617/8',
    source_revision: '4',
    source_status: '待验收',
    target: { app: '6', published_revision: '3' },
    business_request: '候选场景\n\n复验约定\n1. 核对桌面列表。\n\n2. 普通账号打开详情。',
    acceptance_criteria: '核对列表与普通账号。',
  },
  matrix: {
    schema_version: '1.0', record_key: '2water.cybozu.com/617/8', source_revision: '4',
    app: '6', app_revision: '3',
    criteria: [
      { quote: '核对桌面列表。', checks: [
        { subject: '桌面列表', role: '制作方测试账号', status: 'passed', actual: '两条样本', evidence: ['list.json'] },
      ] },
      { quote: '普通账号打开详情。', checks: [
        { subject: '普通账号详情', role: '普通查看者', status: 'unverified', actual: '尚无浏览器证据', evidence: [] },
      ] },
    ],
    findings: [
      { subject: '报表下钻', role: '制作方测试账号', status: 'failed', actual: '明细包含另一分组', evidence: ['chart.json'] },
    ],
  },
});

const readEvidence = () => Buffer.from('{}');

test('keeps an unverified required check and an additional observed failure visible', () => {
  const { source, matrix } = fixture();
  const checked = checkReviewCoverage(source, matrix, readEvidence);
  assert.equal(checked.review_result, 'failed');
  assert.equal(checked.recorded_checks_result, 'partial');
  assert.equal(checked.coverage_basis, 'numbered_review_agreement');
  assert.deepEqual(checked.counts, { passed: 1, failed: 0, unverified: 1 });
  assert.deepEqual(checked.open_findings.map(({ subject }) => subject), ['报表下钻']);
  assert.deepEqual(Object.keys(checked.evidence_sha256), ['list.json', 'chart.json']);
  matrix.criteria[1].checks[0].status = 'failed';
  matrix.criteria[1].checks[0].evidence = ['detail.json'];
  matrix.findings = [];
  const failed = checkReviewCoverage(source, matrix, readEvidence);
  assert.equal(failed.review_result, 'failed');
  assert.equal(failed.recorded_checks_result, 'failed');
});

test('a confirmed additional defect prevents a clean review of passing required checks', () => {
  const { source, matrix } = fixture();
  Object.assign(matrix.criteria[1].checks[0], {
    status: 'passed', actual: '普通查看者可打开详情', evidence: ['detail.json'],
  });
  const checked = checkReviewCoverage(source, matrix, readEvidence);
  assert.equal(checked.review_result, 'failed');
  assert.equal(checked.recorded_checks_result, 'passed');
  assert.deepEqual(checked.counts, { passed: 2, failed: 0, unverified: 0 });

  Object.assign(matrix.findings[0], { status: 'unverified', actual: '尚未复现', evidence: [] });
  const inconclusive = checkReviewCoverage(source, matrix, readEvidence);
  assert.equal(inconclusive.review_result, 'passed');
  assert.equal(inconclusive.open_findings[0].status, 'unverified');

  Object.assign(matrix.criteria[1].checks[0], { status: 'unverified', actual: '尚未核验', evidence: [] });
  assert.equal(checkReviewCoverage(source, matrix, readEvidence).review_result, 'partial');
});

test('rejects an omitted numbered criterion, stale App revision and a pass without evidence', () => {
  const { source, matrix } = fixture();
  const latest = structuredClone(matrix);
  latest.criteria.pop();
  assert.throws(() => checkReviewCoverage(source, latest, readEvidence), /omits a numbered item/);
  source.target.published_revision = '4';
  assert.throws(() => checkReviewCoverage(source, matrix, readEvidence), /published App revisions/);
  source.target.published_revision = '3';
  matrix.criteria[1].checks[0].status = 'passed';
  assert.throws(() => checkReviewCoverage(source, matrix, readEvidence), /minItems/);
});
