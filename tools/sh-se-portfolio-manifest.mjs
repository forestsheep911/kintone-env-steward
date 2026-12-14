#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchOrgRepos } from './sh-se-github.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_MANIFEST = join(ROOT, 'data/sh-se-customer-portfolio.repos.json');
const DEFAULT_EXCLUSIONS = join(ROOT, 'data/sh-se-customer-portfolio.exclusions.json');
const EXPECTED = 55;

function parseArgs(argv) {
  const options = { mode: 'sync', org: 'SH-SE', manifest: DEFAULT_MANIFEST, expected: EXPECTED };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === 'sync') options.mode = 'sync';
    else if (arg === 'from-dir') options.mode = 'from-dir';
    else if (arg === '--org') options.org = argv[++i];
    else if (arg === '--manifest') options.manifest = resolve(argv[++i]);
    else if (arg === '--dir') options.dir = resolve(argv[++i]);
    else if (arg === '--expected') options.expected = Number(argv[++i]);
    else if (arg === '--write') options.write = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
  }
  return options;
}

function loadExclusions(path = DEFAULT_EXCLUSIONS) {
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  return new Set(parsed.exclude_repositories ?? []);
}

function buildManifestPayload(repositories, org, source) {
  return {
    schema_version: '0.1',
    portfolio_id: 'customer-source-55',
    expected_repositories: EXPECTED,
    source_org: org,
    source,
    updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    repositories: repositories.sort((a, b) => a.localeCompare(b)),
  };
}

export function syncManifestFromOrg({ org = 'SH-SE', exclusionsPath = DEFAULT_EXCLUSIONS, expected = EXPECTED } = {}) {
  const exclude = loadExclusions(exclusionsPath);
  const repos = fetchOrgRepos(org)
    .map((row) => row.name)
    .filter((name) => !exclude.has(name));
  const unique = [...new Set(repos)].sort();
  return { repositories: unique, expected, complete: unique.length === expected };
}

export function manifestFromDirectory(dir) {
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  return { repositories: names, expected: EXPECTED, complete: names.length === EXPECTED };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(`Usage:
  node tools/sh-se-portfolio-manifest.mjs sync [--org SH-SE] [--manifest path] [--write]
  node tools/sh-se-portfolio-manifest.mjs from-dir --dir <snapshot-root> [--manifest path] [--write]`);
    return;
  }
  let result;
  let source;
  if (options.mode === 'from-dir') {
    if (!options.dir || !existsSync(options.dir)) throw new Error('--dir must point at an extracted snapshot root.');
    result = manifestFromDirectory(options.dir);
    source = `directory:${options.dir}`;
  } else {
    result = syncManifestFromOrg({ org: options.org, expected: options.expected });
    source = `github-org:${options.org}`;
  }
  const payload = buildManifestPayload(result.repositories, options.org, source);
  const summary = {
    count: result.repositories.length,
    expected: options.expected,
    complete: result.complete,
    manifest: options.manifest,
    source,
  };
  if (options.write) {
    mkdirSync(dirname(options.manifest), { recursive: true });
    writeFileSync(options.manifest, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({ ...summary, written: true }, null, 2));
    if (!result.complete) process.exitCode = 1;
    return;
  }
  console.log(JSON.stringify(summary, null, 2));
  if (!result.complete) {
    console.error(`Expected ${options.expected} repositories, got ${result.repositories.length}. Pass --write to save draft or adjust exclusions.`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}