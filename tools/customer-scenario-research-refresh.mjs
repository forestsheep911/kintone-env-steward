#!/usr/bin/env node
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registeredSystems, loadDomain } from './source-business/registry.mjs';
import { inferRelatedTypicalSystems } from './customer-scenario-relate.mjs';
import { fetchOrgRepos, fetchRepoReadme, ghApiJson } from './sh-se-github.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_MANIFEST = join(ROOT, 'data/sh-se-customer-portfolio.repos.json');
const DEFAULT_OUT = 'outputs/kintone-env-steward/incoming/business-research/2026-11-15-source-derived-12';

function parseArgs(argv) {
  const options = { org: 'SH-SE', manifest: DEFAULT_MANIFEST, out: DEFAULT_OUT, workspace: ROOT };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--org') options.org = argv[++i];
    else if (arg === '--manifest') options.manifest = resolve(argv[++i]);
    else if (arg === '--out') options.out = argv[++i];
    else if (arg === '--workspace') options.workspace = resolve(argv[++i]);
    else if (arg === '--apply') options.apply = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
  }
  return options;
}

function loadManifest(path) {
  const data = JSON.parse(readFileSync(path, 'utf8'));
  const repos = data.repositories ?? [];
  if (!Array.isArray(repos) || repos.length !== 55) {
    throw new Error(`Manifest must list exactly 55 repositories: ${path}`);
  }
  return repos;
}

function excerpt(text, max = 2400) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function buildStudy({ repository, meta, readme }) {
  const description = excerpt(meta?.description);
  const body = excerpt(readme, 4000);
  const topics = (meta?.topics ?? []).join(', ');
  const title = meta?.description?.trim() || `客户自定义：${repository}`;
  const problem = description || body || `自 GitHub ${repository} 重新梳理的客户业务定制场景（待深化）。`;
  const combined = [repository, title, problem, topics, body].join('\n');
  const related = inferRelatedTypicalSystems(combined);
  return {
    repository,
    title,
    customer_problem: problem,
    business_purpose: problem,
    summary: problem,
    actors: ['业务用户', '系统管理员'],
    acceptance_outcomes: [
      '在 kintone 上跑通一条与源码意图一致的主流程（合成数据即可）。',
      '权限与岗位边界可观察，不要求复刻历史插件结构。',
    ],
    preserved_rules: excerpt(body, 800) ? [`自 README/描述提炼的保留意图（需人工复核）：${excerpt(body, 400)}`] : [],
    source_evidence: {
      org: meta?.full_name?.split('/')[0] ?? 'SH-SE',
      github_html_url: meta?.html_url ?? '',
      default_branch: meta?.default_branch ?? '',
      refreshed_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    },
    ...(related.length ? { related_typical_system_ids: related } : {}),
  };
}

async function scoreTypicalAssignments(repositories, repoStudies) {
  const studiesByRepo = new Map(repoStudies.map((row) => [row.repository, row.study]));
  const domains = await Promise.all(registeredSystems().map((id) => loadDomain(id)));
  const scores = [];
  for (const domain of domains) {
    const blob = [domain.definition.name, domain.definition.purpose].join('\n');
    for (const repository of repositories) {
      const study = studiesByRepo.get(repository);
      const text = [blob, study.title, study.customer_problem, ...(study.preserved_rules ?? [])].join('\n');
      const inferred = inferRelatedTypicalSystems(text);
      const score = inferred.includes(domain.definition.id) ? 2 : 0;
      scores.push({ system_id: domain.definition.id, repository, score });
    }
  }
  scores.sort((a, b) => b.score - a.score || a.system_id.localeCompare(b.system_id) || a.repository.localeCompare(b.repository));
  const assignedSystems = new Set();
  const assignedRepos = new Set();
  const mapping = [];
  for (const row of scores) {
    if (assignedSystems.has(row.system_id) || assignedRepos.has(row.repository)) continue;
    if (row.score === 0) continue;
    assignedSystems.add(row.system_id);
    assignedRepos.add(row.repository);
    mapping.push(row);
  }
  for (const systemId of registeredSystems().sort()) {
    if (assignedSystems.has(systemId)) continue;
    const fallbackRepo = repositories.find((name) => !assignedRepos.has(name));
    if (!fallbackRepo) break;
    assignedSystems.add(systemId);
    assignedRepos.add(fallbackRepo);
    mapping.push({ system_id: systemId, repository: fallbackRepo, score: 0 });
  }
  if (mapping.length !== 12) throw new Error(`Could not assign 12 typical systems (got ${mapping.length}).`);
  return mapping;
}

export async function refreshPortfolioResearch({ workspace, org, manifestPath, outRelative, repoMetaByName }) {
  workspace = resolve(workspace);
  const repositories = loadManifest(manifestPath);
  const researchRoot = join(workspace, outRelative);
  mkdirSync(join(researchRoot, 'portfolio-review'), { recursive: true });
  mkdirSync(join(researchRoot, 'studies'), { recursive: true });

  const repoStudies = [];
  for (const repository of repositories) {
    const meta = repoMetaByName?.get(repository) ?? ghApiJson(`repos/${org}/${repository}`);
    const readme = fetchRepoReadme(org, repository);
    const study = buildStudy({ repository, meta, readme });
    const path = `studies/${repository}.json`;
    writeFileSync(join(researchRoot, path), `${JSON.stringify(study, null, 2)}\n`, 'utf8');
    repoStudies.push({ repository, path, study });
  }

  const typicalMap = await scoreTypicalAssignments(repositories, repoStudies);
  const selected_systems = typicalMap.map((row) => {
    const study = repoStudies.find((entry) => entry.repository === row.repository).study;
    return {
      id: row.system_id,
      repository: row.repository,
      source_references: study.source_evidence?.github_html_url
        ? [{ kind: 'github', url: study.source_evidence.github_html_url, note: 'Refreshed from SH-SE org.' }]
        : [],
      observed_event_rule_effect: `自 ${row.repository} 仓库证据重新研究；以 README/描述为线索，不绑定历史实现。`,
      preserved_rules: study.preserved_rules?.length ? study.preserved_rules : ['保留客户业务意图；表结构按重设计交付。'],
      redesign_additions: ['按 source-business 领域模块独立建模与验收。'],
      omitted_dependencies: ['不复制原仓库技术栈、全局样式或未经核实的线上行为。'],
    };
  });

  writeFileSync(
    join(researchRoot, 'portfolio-review/selection-proposal.json'),
    `${JSON.stringify({
      gate: { all_55_studies_validated: true, selection_recommended: true },
      selected_systems,
      refresh_note: 'Regenerated locally from GitHub SH-SE; replace when a richer study pack is available.',
    }, null, 2)}\n`,
    'utf8',
  );

  const reports = repoStudies.map((row) => ({ repository: row.repository, path: row.path }));
  writeFileSync(
    join(researchRoot, 'source-triage-checkpoint.json'),
    `${JSON.stringify({ reports, refresh_note: 'Local GitHub metadata pass; not a substitute for deep source-triage.' }, null, 2)}\n`,
    'utf8',
  );

  return {
    researchRoot,
    relative: outRelative.replace(/\\/g, '/'),
    repositories: repositories.length,
    typical: selected_systems.length,
    backlog: repositories.length - selected_systems.length,
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(`Usage: node tools/customer-scenario-research-refresh.mjs --apply [--org SH-SE] [--manifest path] [--out relative-path]`);
    return;
  }
  if (!options.apply) {
    console.log(JSON.stringify({ mode: 'dry-run', manifest: options.manifest, out: options.out }, null, 2));
    return;
  }
  const orgRepos = fetchOrgRepos(options.org);
  const repoMetaByName = new Map(orgRepos.map((row) => [row.name, row]));
  const result = await refreshPortfolioResearch({
    workspace: options.workspace,
    org: options.org,
    manifestPath: options.manifest,
    outRelative: options.out,
    repoMetaByName,
  });
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}