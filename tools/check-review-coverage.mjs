import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { parseStrictJson, schemaDiagnostics } from './strict-json.mjs';

const schema = new URL('../plugins/kintone-env-steward/skills/kintone-intake-operator/references/review-coverage.schema.json', import.meta.url);
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(JSON.parse(readFileSync(schema, 'utf8')));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

function numberedAgreement(request) {
  const lines = request.split(/\r?\n/);
  const heading = lines.findIndex((line) => /^复验约定[：:]?$/.test(line.trim()));
  if (heading < 0) return [];
  const items = [];
  for (const line of lines.slice(heading + 1)) {
    if (!line.trim()) continue;
    const item = /^\s*([1-9][0-9]*)[.、]\s*(\S.*)$/.exec(line);
    if (!item) break;
    if (Number(item[1]) !== items.length + 1) throw new Error('Review agreement must use sequential item numbers.');
    items.push(item[2].trim());
  }
  return items;
}

export function checkReviewCoverage(source, matrix, readEvidence) {
  if (!validate(matrix)) throw new Error(schemaDiagnostics(validate.errors).join('\n'));
  if (matrix.record_key !== source?.record_key || matrix.source_revision !== source.source_revision
      || matrix.app !== source.target?.app || matrix.app_revision !== source.target?.published_revision) {
    throw new Error('The review matrix must match the source order and published App revisions.');
  }
  const { business_request: request, acceptance_criteria: summary } = source;
  if (typeof request !== 'string' || !request.trim() || typeof summary !== 'string' || !summary.trim()) {
    throw new Error('The source readback must contain the original request and acceptance summary.');
  }

  const quotes = matrix.criteria.map(({ quote }) => quote);
  if (new Set(quotes).size !== quotes.length || quotes.some((quote) => !request.includes(quote) && !summary.includes(quote))) {
    throw new Error('Criterion excerpts must be distinct and appear verbatim in the source order.');
  }
  const numbered = numberedAgreement(request);
  if (numbered.length && numbered.some((text) => !quotes.includes(text))) {
    throw new Error('The matrix omits a numbered item in the original review agreement.');
  }

  const evidence = new Map();
  const counts = { passed: 0, failed: 0, unverified: 0 };
  const required = matrix.criteria.flatMap(({ checks }) => checks);
  for (const { status } of required) counts[status] += 1;
  for (const check of [...required, ...matrix.findings]) {
    for (const file of check.evidence) {
      if (evidence.has(file)) continue;
      const body = readEvidence(file);
      if (parseStrictJson(body).errors.length) throw new Error('A referenced evidence file is invalid JSON.');
      evidence.set(file, digest(body));
    }
  }
  const recordedResult = counts.failed ? 'failed' : counts.unverified ? 'partial' : 'passed';
  const openFindings = matrix.findings.filter(({ status }) => status !== 'passed');
  const hasConfirmedFinding = openFindings.some(({ status }) => status === 'failed');
  return {
    record_key: matrix.record_key,
    source_revision: matrix.source_revision,
    source_status: source.source_status,
    app: matrix.app,
    app_revision: matrix.app_revision,
    coverage_basis: numbered.length ? 'numbered_review_agreement' : 'reviewer_selected_source_excerpts',
    source_text_sha256: digest(JSON.stringify([request, summary])),
    review_result: hasConfirmedFinding ? 'failed' : recordedResult,
    recorded_checks_result: recordedResult,
    counts,
    open_findings: openFindings,
    evidence_sha256: Object.fromEntries(evidence),
  };
}

function readJson(path) {
  const parsed = parseStrictJson(readFileSync(path));
  if (parsed.errors.length) throw new Error(parsed.errors.join('\n'));
  return parsed.value;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: node tools/check-review-coverage.mjs <source.json> <matrix.json>');
    const [sourcePath, matrixPath] = process.argv.slice(2);
    const folder = dirname(realpathSync(matrixPath));
    const result = checkReviewCoverage(readJson(sourcePath), readJson(matrixPath), (file) => {
      const path = realpathSync(resolve(folder, file));
      if (dirname(path) !== folder) throw new Error('Referenced evidence must be in the matrix folder.');
      return readFileSync(path);
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
