#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shouldScanJsFile } from './customer-scenario-snapshot-triage.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_SNAPSHOT = join(ROOT, 'outputs/kintone-env-steward/customer-code-snapshots/2026-11-11/sh-se-customer-repos');
const DEFAULT_RESEARCH = join(ROOT, 'outputs/kintone-env-steward/incoming/business-research/2026-11-15-source-derived-12');
const MAX_FILE_BYTES = 64_000;
const MAX_COMMENTS = 20;

function parseArgs(argv) {
  const options = { snapshot: DEFAULT_SNAPSHOT, research: DEFAULT_RESEARCH, apply: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--snapshot') options.snapshot = resolve(argv[++i]);
    else if (arg === '--research') options.research = resolve(argv[++i]);
    else if (arg === '--apply') options.apply = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
  }
  return options;
}

function extractLineComments(text) {
  const found = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('//')) continue;
    const body = trimmed.slice(2).trim();
    if (body.length < 8 || body.length > 240) continue;
    if (!/[\u4e00-\u9fff\u3040-\u30ff]/.test(body)) continue;
    if (/eslint|copyright|@param|console\.|TODO:/i.test(body)) continue;
    found.push(body);
  }
  return found;
}

export function harvestCommentsFromFile(path) {
  try {
    const text = readFileSync(path).slice(0, MAX_FILE_BYTES).toString('utf8');
    return extractLineComments(text);
  } catch {
    return [];
  }
}

export function harvestRepositoryComments(repositoryDir) {
  const comments = [];
  const seen = new Set();
  const walk = (dir, depth) => {
    if (depth > 4 || comments.length >= MAX_COMMENTS * 2) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const full = join(dir, entry.name);
      if (entry.isFile() && shouldScanJsFile(entry.name)) {
        for (const line of harvestCommentsFromFile(full)) {
          if (seen.has(line)) continue;
          seen.add(line);
          comments.push(line);
        }
      } else if (entry.isDirectory()) walk(full, depth + 1);
    }
  };
  walk(repositoryDir, 0);
  return comments.slice(0, MAX_COMMENTS);
}

export function applyCommentHarvestToStudy(study, comments) {
  if (!comments.length) return study;
  const merged = { ...study };
  merged.observed_business_rules = comments.map((line) => `快照注释线索（需业务复核）：${line}`);
  merged.comment_harvest_at = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  return merged;
}

export function harvestResearchStudies({ researchRoot, snapshotRoot, apply = false }) {
  const checkpoint = JSON.parse(readFileSync(join(researchRoot, 'source-triage-checkpoint.json'), 'utf8'));
  const results = [];
  for (const report of checkpoint.reports) {
    const repoDir = join(snapshotRoot, report.repository);
    const comments = harvestRepositoryComments(repoDir);
    const studyPath = join(researchRoot, report.path);
    const study = JSON.parse(readFileSync(studyPath, 'utf8'));
    const merged = applyCommentHarvestToStudy(study, comments);
    if (apply) writeFileSync(studyPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
    results.push({ repository: report.repository, comments: comments.length });
  }
  return results;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log('Usage: node tools/customer-scenario-snapshot-comments.mjs --apply');
    return;
  }
  const results = harvestResearchStudies({
    researchRoot: options.research,
    snapshotRoot: options.snapshot,
    apply: options.apply,
  });
  const withComments = results.filter((row) => row.comments > 0).length;
  console.log(JSON.stringify({ applied: options.apply, with_comments: withComments, total: results.length }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}