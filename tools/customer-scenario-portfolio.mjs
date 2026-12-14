import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { parseStrictJson, schemaDiagnostics } from './strict-json.mjs';
import { registeredSystems, loadDomain, domainPath } from './source-business/registry.mjs';
import { checkedFile, readJson } from './source-business/store.mjs';
import {
  DEFAULT_RESEARCH_RELATIVE_PATHS,
  inferRelatedTypicalSystems,
  loadTypicalLinks,
  typicalLinksForSystem,
} from './customer-scenario-relate.mjs';

const SCHEMA_URL = new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/customer-scenario-portfolio.schema.json', import.meta.url);
const DEFAULT_CATALOG = new URL('../data/customer-scenario-portfolio.catalog.json', import.meta.url);
const TOOL_PATH = fileURLToPath(import.meta.url);
const NON_GOALS = [
  '不把客户历史实现、原表划分或字段命名当作交付约束。',
  '不要求复刻原系统的技术栈、插件结构或低质量兼容层。',
  '不把源码中的缺陷或临时代码当作业务规则保留。',
];

function digestBytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function utcNow() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function compileValidator() {
  const schema = JSON.parse(readFileSync(SCHEMA_URL, 'utf8'));
  return [new Ajv2020({ strict: true, allErrors: true }).compile(schema), schema];
}

export function validatePortfolioCatalog(catalog) {
  const [validate] = compileValidator();
  if (!validate(catalog)) return schemaDiagnostics(validate.errors, { entries: 2 });
  const typical = catalog.entries.filter((entry) => entry.tier === 'typical');
  const backlog = catalog.entries.filter((entry) => entry.tier === 'scenario_backlog');
  if (typical.length !== catalog.typical_system_count) {
    return [`entries: expected ${catalog.typical_system_count} typical entries, found ${typical.length}.`];
  }
  if (catalog.entries.length === catalog.expected_repositories) {
    const expectedBacklog = catalog.expected_repositories - catalog.typical_system_count;
    if (backlog.length !== expectedBacklog) {
      return [`entries: expected ${expectedBacklog} scenario_backlog entries, found ${backlog.length}.`];
    }
  }
  const links = loadTypicalLinks();
  const ids = new Set();
  for (const entry of catalog.entries) {
    if (ids.has(entry.repository_id)) return [`entries: duplicate repository_id ${entry.repository_id}.`];
    ids.add(entry.repository_id);
    if (entry.tier === 'typical') {
      const presets = entry.links?.intake_preset_keys ?? [];
      const expected = typicalLinksForSystem(entry.system_id, links).intake_preset_keys;
      if (expected.length && presets.length === 0) {
        return [`entries/${entry.repository_id}: missing links.intake_preset_keys for ${entry.system_id}.`];
      }
    }
  }
  return [];
}

const PLACEHOLDER_SCENARIO = /待从研究|待提炼|待补全|待独立设计后，用合成数据跑通/;

export function auditPortfolioCatalogQuality(catalog) {
  const warnings = [];
  if (catalog.entries.length !== catalog.expected_repositories) {
    warnings.push(`catalog has ${catalog.entries.length} entries; full backlog audit requires ${catalog.expected_repositories}.`);
    return warnings;
  }
  for (const entry of catalog.entries) {
    const scenario = entry.customer_scenario;
    const blob = `${scenario.title}\n${scenario.problem_statement}`;
    if (entry.tier === 'scenario_backlog') {
      if (PLACEHOLDER_SCENARIO.test(blob)) {
        warnings.push(`${entry.repository_id}: scenario text still looks like a placeholder.`);
      }
      if (!scenario.related_typical_system_ids?.length) {
        warnings.push(`${entry.repository_id}: missing related_typical_system_ids.`);
      }
      if ((scenario.acceptance_outcomes ?? []).length < 1) {
        warnings.push(`${entry.repository_id}: no acceptance_outcomes.`);
      }
      if (!entry.source_evidence?.study_sha256) {
        warnings.push(`${entry.repository_id}: missing source_evidence.study_sha256.`);
      }
    }
    if (entry.tier === 'typical' && entry.repository_id.startsWith('pending-research-')) {
      warnings.push(`${entry.repository_id}: typical entry still uses pending-research repository_id.`);
    }
  }
  return warnings;
}

export function writeAbsorptionReview(workspace, catalog) {
  workspace = resolve(workspace);
  const stamp = utcNow().replace(/:/g, '-');
  const reviewDir = join(workspace, 'outputs/kintone-env-steward/scenario-portfolio-absorption', stamp);
  mkdirSync(reviewDir, { recursive: true });
  const rows = catalog.entries.map((entry) => ({
    repository_id: entry.repository_id,
    tier: entry.tier,
    system_id: entry.system_id ?? null,
    title: entry.customer_scenario.title,
    related_typical_system_ids: entry.customer_scenario.related_typical_system_ids ?? [],
    acceptance_count: entry.customer_scenario.acceptance_outcomes?.length ?? 0,
  }));
  const warnings = auditPortfolioCatalogQuality(catalog);
  const summaryPath = join(reviewDir, 'review-summary.json');
  writeFileSync(summaryPath, `${JSON.stringify({
    generated_at: utcNow(),
    research_root: catalog.research_root ?? null,
    catalog_entries: catalog.entries.length,
    warnings,
    rows,
  }, null, 2)}\n`, 'utf8');
  return summaryPath;
}

export function loadPortfolioCatalog(catalogPath) {
  const parsed = parseStrictJson(readFileSync(catalogPath, 'utf8'));
  if (parsed.errors.length) throw new Error(parsed.errors.join('\n'));
  const errors = validatePortfolioCatalog(parsed.value);
  if (errors.length) throw new Error(errors.join('\n'));
  return parsed.value;
}

export function buildPortfolioAnalysis(catalog, workspace = resolve('.')) {
  workspace = resolve(workspace);
  const researchRel = catalog.research_root;
  const studiesDir = researchRel ? join(workspace, researchRel, 'studies') : null;
  const levels = { refresh: 0, enrich: 0, triage: 0, clusters: 0, deepen: 0, js_signals: 0, small_deepen: 0 };
  const repositories = [];
  if (studiesDir && existsSync(studiesDir)) {
    for (const file of readdirSync(studiesDir).filter((name) => name.endsWith('.json')).sort()) {
      const study = JSON.parse(readFileSync(join(studiesDir, file), 'utf8'));
      const repo = study.repository ?? file.replace(/\.json$/, '');
      const flags = [];
      if (study.source_evidence?.refreshed_at) { levels.refresh += 1; flags.push('L1_refresh'); }
      if (study.snapshot_enriched_at) { levels.enrich += 1; flags.push('L2_enrich'); }
      if (study.source_triage?.modules?.length) { levels.triage += 1; flags.push('L3_triage'); }
      if ((study.source_triage?.modules ?? []).some((m) => m.event_hooks?.length)) levels.js_signals += 1;
      if (study.scenario_clusters?.length) { levels.clusters += 1; flags.push('L4_clusters'); }
      if (study.cluster_deepened_at) {
        levels.deepen += 1;
        flags.push(study.single_app_scenario ? 'L5_small' : 'L5_deepen');
        if (study.single_app_scenario) levels.small_deepen += 1;
      }
      if (study.comment_harvest_at || study.observed_business_rules?.length) flags.push('L6_comments');
      const entry = catalog.entries.find((row) => row.repository_id === repo);
      repositories.push({
        repository_id: repo,
        tier: entry?.tier ?? 'unknown',
        modules: study.snapshot_modules?.length ?? 0,
        study_flags: flags,
        acceptance_in_study: study.acceptance_outcomes?.length ?? 0,
        acceptance_in_catalog: entry?.customer_scenario.acceptance_outcomes?.length ?? 0,
        cluster_deepened: Boolean(study.cluster_deepened_at),
      });
    }
  }
  const backlog = catalog.entries.filter((entry) => entry.tier === 'scenario_backlog');
  const warnings = auditPortfolioCatalogQuality(catalog);
  return {
    generated_at: utcNow(),
    catalog_path: catalog.portfolio_id,
    catalog_entries: catalog.entries.length,
    research_root: researchRel,
    study_count: repositories.length,
    level_counts: levels,
    catalog_backlog_avg_acceptance: backlog.length
      ? backlog.reduce((sum, entry) => sum + (entry.customer_scenario.acceptance_outcomes?.length ?? 0), 0) / backlog.length
      : 0,
    audit_warning_count: warnings.length,
    pending_cluster_deepen: repositories.filter(
      (row) => row.study_flags.includes('L4_clusters') && !row.cluster_deepened,
    ).length,
    pending_small: repositories.filter(
      (row) => row.modules > 0 && row.modules < 4 && !row.cluster_deepened,
    ).length,
    repositories,
  };
}

export function buildResearchQueue(catalog, workspace = resolve('.')) {
  workspace = resolve(workspace);
  const rows = [];
  for (const entry of catalog.entries) {
    if (entry.tier !== 'scenario_backlog') continue;
    let modules = 0;
    let depth = 0;
    let triaged = false;
    const studyPath = entry.source_evidence?.study_path;
    if (studyPath) {
      const abs = join(workspace, studyPath);
      if (existsSync(abs)) {
        const study = JSON.parse(readFileSync(abs, 'utf8'));
        modules = study.snapshot_modules?.length ?? 0;
        triaged = Boolean(study.source_triage?.modules?.length);
        if (modules) depth += 1;
        if (triaged) depth += 1;
        if (study.observed_signals?.length) depth += 1;
        if (study.scenario_clusters?.length) depth += 1;
      }
    }
    rows.push({
      repository_id: entry.repository_id,
      module_count: modules,
      research_depth: depth,
      triaged,
      related_typical: (entry.customer_scenario.related_typical_system_ids ?? []).join(','),
      title: entry.customer_scenario.title ?? '',
    });
  }
  return rows.sort(
    (a, b) => b.module_count - a.module_count || a.research_depth - b.research_depth || a.repository_id.localeCompare(b.repository_id),
  );
}

export function findPortfolioEntry(catalog, { systemId, repositoryId }) {
  if (systemId) {
    const hit = catalog.entries.find((entry) => entry.system_id === systemId);
    if (hit) return hit;
  }
  if (repositoryId) {
    const hit = catalog.entries.find((entry) => entry.repository_id === repositoryId);
    if (hit) return hit;
  }
  return null;
}

const INTAKE_ACCEPTANCE_MAX = 255;

function truncateField(text, max) {
  const normalized = String(text).replace(/\s+/g, ' ').trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, max - 1)}…`;
}

export function buildIntakeDraftFromEntry(entry, options = {}) {
  const { titlePrefix = '【虚构试跑】', titleTag } = options;
  const scenario = entry.customer_scenario;
  const tag = titleTag ?? scenario.title ?? entry.repository_id;
  const lines = [
    `来源：${entry.repository_id}（portfolio ${entry.tier}）`,
  ];
  if (entry.system_id) lines.push(`典型系统：${entry.system_id}`);
  if (scenario.related_typical_system_ids?.length) {
    lines.push(`关联典型：${scenario.related_typical_system_ids.join(', ')}`);
  }
  const presets = entry.links?.intake_preset_keys;
  if (presets?.length) lines.push(`建议交付偏好：${presets.join(', ')}`);
  lines.push('', '## 客户问题', scenario.problem_statement);
  if (scenario.actors?.length) {
    lines.push('', '## 角色与对象', ...scenario.actors.map((actor) => `- ${actor}`));
  }
  if (scenario.preserved_customer_intent?.length) {
    lines.push('', '## 须保留的客户意图', ...scenario.preserved_customer_intent.map((item) => `- ${item}`));
  }
  lines.push('', '## 明确非目标', ...scenario.explicit_non_goals.map((item) => `- ${item}`));
  if (scenario.acceptance_outcomes?.length) {
    lines.push(
      '',
      '## 复验约定',
      ...scenario.acceptance_outcomes.map((item, index) => `${index + 1}. ${item}`),
    );
  }
  const acceptanceSource = (scenario.acceptance_outcomes ?? []).join('；') || scenario.problem_statement;
  return {
    request_title: truncateField(`${titlePrefix}场景吸收·${tag}`, 200),
    business_request: lines.join('\n'),
    acceptance_criteria: truncateField(acceptanceSource, INTAKE_ACCEPTANCE_MAX),
  };
}

function localResearchRootConfigPath(workspace) {
  return join(resolve(workspace), '.kintone-env-steward/research-root.local.json');
}

export function readLocalResearchRoot(workspace = resolve('.')) {
  const configPath = localResearchRootConfigPath(workspace);
  if (!existsSync(configPath)) return { configPath: null, researchRoot: null };
  const parsed = parseStrictJson(readFileSync(configPath, 'utf8'));
  if (parsed.errors.length) return { configPath, researchRoot: null, parseErrors: parsed.errors };
  const researchRoot = parsed.value?.research_root;
  if (typeof researchRoot !== 'string' || !researchRoot.trim()) {
    return { configPath, researchRoot: null };
  }
  return { configPath, researchRoot: researchRoot.trim() };
}

function assertResearchMarkers(root) {
  const marker = join(root, 'portfolio-review', 'selection-proposal.json');
  const checkpoint = join(root, 'source-triage-checkpoint.json');
  if (!existsSync(marker)) throw new Error(`missing ${marker}`);
  if (!existsSync(checkpoint)) throw new Error(`missing ${checkpoint}`);
}

export function isPortfolioResearchRoot(root) {
  return (
    existsSync(join(root, 'portfolio-review', 'selection-proposal.json'))
    && existsSync(join(root, 'source-triage-checkpoint.json'))
  );
}

/** Scan ignored workspace trees for any directory that already contains study markers. */
export function findResearchRootsUnder(workspace, relativeDir, maxDepth = 6) {
  workspace = resolve(workspace);
  const base = join(workspace, relativeDir);
  if (!existsSync(base)) return [];
  const found = [];
  const walk = (dir, depth) => {
    if (isPortfolioResearchRoot(dir)) {
      found.push(relative(workspace, dir).replace(/\\/g, '/'));
      return;
    }
    if (depth >= maxDepth) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) walk(join(dir, entry.name), depth + 1);
    }
  };
  walk(base, 0);
  return [...new Set(found)].sort();
}

export function researchRootCandidates(workspace = resolve('.')) {
  workspace = resolve(workspace);
  const candidates = [];
  if (process.env.KINTONE_CUSTOMER_RESEARCH_ROOT) {
    candidates.push(process.env.KINTONE_CUSTOMER_RESEARCH_ROOT);
  }
  const local = readLocalResearchRoot(workspace);
  if (local.researchRoot) candidates.push(local.researchRoot);
  candidates.push(...DEFAULT_RESEARCH_RELATIVE_PATHS);
  for (const rel of findResearchRootsUnder(workspace, 'outputs/kintone-env-steward/incoming')) {
    candidates.push(rel);
  }
  for (const rel of findResearchRootsUnder(workspace, 'outputs/kintone-env-steward/business-research', 2)) {
    candidates.push(rel);
  }
  const businessResearch = join(workspace, 'outputs/kintone-env-steward/business-research');
  if (existsSync(businessResearch)) {
    for (const entry of readdirSync(businessResearch, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        candidates.push(join('outputs/kintone-env-steward/business-research', entry.name));
      }
    }
  }
  const incomingResearch = join(workspace, 'outputs/kintone-env-steward/incoming/business-research');
  if (existsSync(incomingResearch)) {
    for (const entry of readdirSync(incomingResearch, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        candidates.push(join('outputs/kintone-env-steward/incoming/business-research', entry.name));
      }
    }
  }
  const seen = new Set();
  const ordered = [];
  for (const candidate of candidates) {
    const key = resolve(workspace, candidate).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    ordered.push(candidate);
  }
  return ordered;
}

export function collectMountHints(workspace = resolve('.')) {
  workspace = resolve(workspace);
  const hints = [];
  if (!discoverResearchRoot(workspace)) {
    hints.push({
      kind: 'missing_research_root',
      marker_files: ['portfolio-review/selection-proposal.json', 'source-triage-checkpoint.json'],
      suggested_locations: [
        'outputs/kintone-env-steward/business-research/<卷名>/',
        'outputs/kintone-env-steward/incoming/business-research/<卷名>/（Shared Zone 解压）',
      ],
      action:
        'node tools/customer-scenario-portfolio.mjs set-research-root --path <绝对路径>，或设置 KINTONE_CUSTOMER_RESEARCH_ROOT；多台电脑互不共享时各自放置或指向自己的路径即可。',
    });
  }
  const snapshots = join(workspace, 'outputs/kintone-env-steward/customer-code-snapshots');
  if (!existsSync(snapshots)) {
    hints.push({
      kind: 'optional_snapshots',
      path: 'outputs/kintone-env-steward/customer-code-snapshots',
      action:
        '可选：本机解压目录、junction，或 tools/link-customer-code-snapshots.ps1 -Source <任意本机/NAS 路径>；吸收 55 场景目录不依赖源码快照。',
    });
  }
  if (existsSync(snapshots)) {
    for (const entry of readdirSync(snapshots, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = join(snapshots, entry.name);
      let names;
      try {
        names = readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!/\.(md|json|txt)$/i.test(name)) continue;
        let text;
        try {
          text = readFileSync(join(dir, name), 'utf8').slice(0, 80_000);
        } catch {
          continue;
        }
        const paths = [...text.matchAll(/\\\\[^\s<>"']{3,}|\/\/[^\s<>"']{3,}/g)].map((match) => match[0]).slice(0, 8);
        if (paths.length) {
          hints.push({
            kind: 'path_in_snapshot_record',
            file: relative(workspace, join(dir, name)).replace(/\\/g, '/'),
            paths: [...new Set(paths)],
          });
        }
      }
    }
  }
  return hints;
}

export function discoverResearchRoot(workspace = resolve('.')) {
  workspace = resolve(workspace);
  for (const candidate of researchRootCandidates(workspace)) {
    const root = resolve(workspace, candidate);
    const marker = join(root, 'portfolio-review', 'selection-proposal.json');
    const checkpoint = join(root, 'source-triage-checkpoint.json');
    if (existsSync(marker) && existsSync(checkpoint)) {
      return { root, relative: relative(workspace, root).replace(/\\/g, '/') };
    }
  }
  return null;
}

export async function seedTypicalEntries(selectionRows, workspace = resolve('.')) {
  const bySystem = new Map(selectionRows.map((row) => [row.id, row]));
  const entries = [];
  for (const systemId of registeredSystems().sort()) {
    const domain = await loadDomain(systemId);
    const selection = bySystem.get(systemId);
    const repositoryId = selection?.repository ?? `synthetic-${systemId}`;
    const acceptance = domain.definition.apps.flatMap((app) => app.acceptance ?? []);
    const preserved = domain.definition.rules
      .filter((rule) => rule.classification === 'source-observed')
      .map((rule) => rule.statement);
    const { intake_preset_keys: intakePresetKeys } = typicalLinksForSystem(systemId);
    entries.push({
      repository_id: repositoryId,
      tier: 'typical',
      system_id: systemId,
      customer_scenario: {
        title: domain.definition.name,
        problem_statement: domain.definition.purpose,
        actors: domain.definition.apps.map((app) => app.name),
        acceptance_outcomes: acceptance.length ? acceptance : [domain.definition.purpose],
        preserved_customer_intent: preserved,
        explicit_non_goals: NON_GOALS,
      },
      implementation_policy: 'redesign_from_evidence',
      links: {
        domain_module: relative(workspace, fileURLToPath(domainPath(systemId))).replace(/\\/g, '/'),
        ...(intakePresetKeys.length ? { intake_preset_keys: intakePresetKeys } : {}),
      },
    });
  }
  return entries;
}

function supplementTypicalFromStudy(entry, study) {
  const scenario = entry.customer_scenario;
  const rules = study.observed_business_rules ?? [];
  if (rules.length) {
    scenario.preserved_customer_intent = [
      ...(scenario.preserved_customer_intent ?? []),
      ...rules.slice(0, 6),
    ];
  }
  const clusterAccept = (study.cluster_scenarios ?? []).flatMap((row) => row.acceptance_outcomes ?? []);
  const tagged = (study.acceptance_outcomes ?? []).filter((line) => String(line).startsWith('【'));
  const extra = [...new Set([...clusterAccept, ...tagged])].slice(0, 6);
  if (extra.length) {
    scenario.acceptance_outcomes = [
      ...(scenario.acceptance_outcomes ?? []),
      ...extra.map((line) => `源码研究补充（非领域模块约束）：${line}`),
    ].slice(0, 18);
  }
  if (study.observed_signals?.length) {
    scenario.problem_statement = `${scenario.problem_statement}\n\n${study.observed_signals.join(' ')}`.slice(0, 4000);
  }
}

function scenarioFromStudy(study) {
  const title = study.title ?? study.name ?? study.repository ?? '待补全客户需求标题';
  let problem = study.customer_problem
    ?? study.business_purpose
    ?? study.summary
    ?? study.purpose
    ?? study.workflow_summary
    ?? '待从研究记录提炼客户要解决的业务问题。';
  if (Array.isArray(study.observed_signals) && study.observed_signals.length) {
    problem = `${problem}\n\n观测信号（快照 triage）：${study.observed_signals.join(' ')}`.slice(0, 4000);
  }
  if (Array.isArray(study.scenario_clusters) && study.scenario_clusters.length) {
    const clusterText = study.scenario_clusters.map((c) => `${c.label}(${c.apps.length})`).join('、');
    problem = `${problem}\n\n分簇建议：${clusterText}`.slice(0, 4000);
  }
  const outcomes = [];
  for (const key of ['acceptance_outcomes', 'cluster_acceptance_outcomes', 'acceptance', 'observed_outcomes', 'verification_points']) {
    const value = study[key];
    if (Array.isArray(value)) outcomes.push(...value.filter((item) => typeof item === 'string' && item.trim()));
  }
  if (Array.isArray(study.cluster_scenarios)) {
    for (const cluster of study.cluster_scenarios) {
      if (Array.isArray(cluster.acceptance_outcomes)) {
        outcomes.push(...cluster.acceptance_outcomes.filter((item) => typeof item === 'string' && item.trim()));
      }
    }
  }
  if (!outcomes.length && typeof study.minimum_acceptance === 'string') outcomes.push(study.minimum_acceptance);
  if (!outcomes.length) outcomes.push('待独立设计后，用合成数据跑通一条可观察的主流程。');
  const intent = [];
  for (const key of ['preserved_rules', 'business_rules', 'observed_rules', 'observed_business_rules']) {
    const value = study[key];
    if (Array.isArray(value)) intent.push(...value.filter((item) => typeof item === 'string' && item.trim()));
  }
  if (Array.isArray(study.cluster_scenarios)) {
    for (const cluster of study.cluster_scenarios) {
      if (cluster.business_goal) intent.push(String(cluster.business_goal).slice(0, 4000));
    }
  }
  const relateText = [title, problem, ...outcomes, ...intent, study.repository].filter(Boolean).join('\n');
  const inferred = inferRelatedTypicalSystems(relateText);
  const explicit = Array.isArray(study.related_typical_system_ids) ? study.related_typical_system_ids : [];
  const related = [...new Set([...explicit, ...inferred])];
  return {
    title: String(title).slice(0, 512),
    problem_statement: String(problem).slice(0, 4000),
    actors: Array.isArray(study.actors) ? study.actors.filter((item) => typeof item === 'string') : [],
    acceptance_outcomes: outcomes.map((item) => item.slice(0, 4000)),
    preserved_customer_intent: intent.map((item) => item.slice(0, 4000)),
    explicit_non_goals: NON_GOALS,
    ...(related.length ? { related_typical_system_ids: related } : {}),
  };
}

export async function syncPortfolioFromResearch({ workspace, researchRoot, catalogPath = fileURLToPath(DEFAULT_CATALOG) }) {
  workspace = resolve(workspace);
  researchRoot = resolve(workspace, researchRoot);
  const file = (path) => checkedFile(workspace, join(researchRoot, path));
  const selection = readJson(file('portfolio-review/selection-proposal.json'));
  const checkpoint = readJson(file('source-triage-checkpoint.json'));
  const typicalByRepo = new Map(selection.selected_systems.map((row) => [row.repository, row]));
  const typicalEntries = await seedTypicalEntries(selection.selected_systems, workspace);
  const studyByRepo = new Map(
    checkpoint.reports.map((report) => [report.repository, readJson(file(report.path))]),
  );
  for (const entry of typicalEntries) {
    const study = studyByRepo.get(entry.repository_id);
    if (!study) continue;
    supplementTypicalFromStudy(entry, study);
  }
  const typicalRepos = new Set(typicalByRepo.keys());
  const backlog = [];
  for (const report of checkpoint.reports) {
    if (typicalRepos.has(report.repository)) continue;
    const studyPath = file(report.path);
    const study = readJson(studyPath);
    backlog.push({
      repository_id: report.repository,
      tier: 'scenario_backlog',
      customer_scenario: scenarioFromStudy({ ...study, repository: report.repository }),
      implementation_policy: 'redesign_from_evidence',
      source_evidence: {
        study_path: relative(workspace, studyPath).replace(/\\/g, '/'),
        study_sha256: digestBytes(readFileSync(studyPath)),
      },
    });
  }
  const catalog = {
    schema_version: '0.1',
    portfolio_id: 'customer-source-55',
    expected_repositories: 55,
    typical_system_count: 12,
    research_root: relative(workspace, researchRoot).replace(/\\/g, '/'),
    updated_at: utcNow(),
    entries: [...typicalEntries, ...backlog.sort((a, b) => a.repository_id.localeCompare(b.repository_id)),
    ],
  };
  if (catalog.entries.length !== 55) {
    throw new Error(`expected 55 portfolio entries after sync, got ${catalog.entries.length}`);
  }
  const errors = validatePortfolioCatalog(catalog);
  if (errors.length) throw new Error(errors.join('\n'));
  writeFileSync(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
  const reviewPath = writeAbsorptionReview(workspace, catalog);
  return { catalogPath, reviewPath, typical: typicalEntries.length, backlog: backlog.length };
}

export async function writeTypicalOnlyCatalog({ workspace, catalogPath = fileURLToPath(DEFAULT_CATALOG), selectionFixture }) {
  workspace = resolve(workspace);
  const selection = selectionFixture ?? {
    selected_systems: registeredSystems().sort().map((id) => ({ id, repository: `pending-research-${id}` })),
  };
  const catalog = {
    schema_version: '0.1',
    portfolio_id: 'customer-source-55',
    expected_repositories: 55,
    typical_system_count: 12,
    updated_at: utcNow(),
    entries: await seedTypicalEntries(selection.selected_systems, workspace),
  };
  const errors = validatePortfolioCatalog(catalog);
  if (errors.length) throw new Error(errors.join('\n'));
  writeFileSync(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
  return catalog;
}

function usage() {
  console.log(`Usage:
  node tools/customer-scenario-portfolio.mjs validate [--catalog <path>]
  node tools/customer-scenario-portfolio.mjs discover [--workspace <repo>]
  node tools/customer-scenario-portfolio.mjs seed-typical [--catalog <path>]
  node tools/customer-scenario-portfolio.mjs sync-research --workspace <repo> --research-root <path> [--catalog <path>]
  node tools/customer-scenario-portfolio.mjs absorb [--workspace <repo>] [--catalog <path>]
    (discover + sync-research; set KINTONE_CUSTOMER_RESEARCH_ROOT to override search paths)
  node tools/customer-scenario-portfolio.mjs list [--catalog <path>] [--tier typical|scenario_backlog]
  node tools/customer-scenario-portfolio.mjs preflight [--workspace <repo>] [--catalog <path>]
  node tools/customer-scenario-portfolio.mjs set-research-root --path <abs> [--workspace <repo>]
  node tools/customer-scenario-portfolio.mjs audit [--catalog <path>]
  node tools/customer-scenario-portfolio.mjs analyze [--workspace <repo>] [--catalog <path>] [--write]
  node tools/customer-scenario-portfolio.mjs intake-draft --system-id <id> | --repository-id <id>
      [--catalog <path>] [--title-tag <text>] [--out <draft.json>]`);
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.length || args.includes('--help')) {
    usage();
    return;
  }
  const mode = args[0];
  const flag = (name) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const catalogPath = flag('--catalog') ?? fileURLToPath(DEFAULT_CATALOG);
  const workspace = flag('--workspace') ?? resolve('.');

  if (mode === 'validate') {
    const parsed = parseStrictJson(readFileSync(catalogPath));
    if (parsed.errors.length) {
      for (const error of parsed.errors) console.error(error);
      process.exitCode = 1;
      return;
    }
    const errors = validatePortfolioCatalog(parsed.value);
    if (errors.length) {
      for (const error of errors) console.error(error);
      process.exitCode = 1;
      return;
    }
    console.log(`Valid customer scenario portfolio (${parsed.value.entries.length} entries).`);
    return;
  }

  if (mode === 'discover') {
    const hit = discoverResearchRoot(workspace);
    if (!hit) {
      console.error('No research root with portfolio-review/selection-proposal.json and source-triage-checkpoint.json found.');
      console.error('Place the study tree locally (see preflight mount_hints), run set-research-root, or set KINTONE_CUSTOMER_RESEARCH_ROOT.');
      process.exitCode = 1;
      return;
    }
    console.log(hit.relative);
    return;
  }

  if (mode === 'preflight') {
    const catalog = loadPortfolioCatalog(catalogPath);
    const hit = discoverResearchRoot(workspace);
    const typical = catalog.entries.filter((entry) => entry.tier === 'typical').length;
    const backlog = catalog.entries.filter((entry) => entry.tier === 'scenario_backlog').length;
    const summary = {
      catalog_path: catalogPath,
      entries: catalog.entries.length,
      typical,
      scenario_backlog: backlog,
      expected_repositories: catalog.expected_repositories,
      research_root: hit?.relative ?? null,
      ready_for_absorb: Boolean(hit) && catalog.entries.length !== catalog.expected_repositories,
      catalog_complete: catalog.entries.length === catalog.expected_repositories,
      local_research_root: readLocalResearchRoot(workspace),
      mount_hints: collectMountHints(workspace),
    };
    console.log(JSON.stringify(summary, null, 2));
    if (!hit) process.exitCode = 1;
    return;
  }

  if (mode === 'seed-typical') {
    await writeTypicalOnlyCatalog({ workspace, catalogPath });
    console.log(`Wrote ${catalogPath} with 12 typical scenario entries.`);
    return;
  }

  if (mode === 'absorb') {
    const hit = discoverResearchRoot(workspace);
    if (!hit) {
      console.error('Research root not found. See npm run preflight:customer-scenarios (mount_hints) or set KINTONE_CUSTOMER_RESEARCH_ROOT.');
      process.exitCode = 1;
      return;
    }
    const result = await syncPortfolioFromResearch({ workspace, researchRoot: hit.relative, catalogPath });
    console.log(`Absorbed from ${hit.relative}: ${result.typical} typical, ${result.backlog} backlog -> ${result.catalogPath}`);
    console.log(`Review summary -> ${result.reviewPath}`);
    return;
  }

  if (mode === 'sync-research') {
    const researchRoot = flag('--research-root');
    if (!researchRoot) {
      console.error('--research-root is required');
      process.exitCode = 2;
      return;
    }
    if (!existsSync(resolve(workspace, researchRoot))) {
      console.error(`research root not found: ${resolve(workspace, researchRoot)}`);
      process.exitCode = 2;
      return;
    }
    const result = await syncPortfolioFromResearch({ workspace, researchRoot, catalogPath });
    console.log(`Synced ${result.typical} typical and ${result.backlog} backlog entries to ${result.catalogPath}.`);
    console.log(`Review summary -> ${result.reviewPath}`);
    return;
  }

  if (mode === 'set-research-root') {
    const pathArg = flag('--path');
    if (!pathArg) {
      console.error('--path is required');
      process.exitCode = 2;
      return;
    }
    const root = resolve(pathArg);
    try {
      assertResearchMarkers(root);
    } catch (error) {
      console.error(String(error.message ?? error));
      process.exitCode = 1;
      return;
    }
    const configPath = localResearchRootConfigPath(workspace);
    mkdirSync(join(configPath, '..'), { recursive: true });
    writeFileSync(configPath, `${JSON.stringify({ research_root: root }, null, 2)}\n`, 'utf8');
    console.log(`Wrote ${configPath}`);
    console.log('Run: npm run absorb:customer-scenarios');
    return;
  }

  if (mode === 'audit') {
    const catalog = loadPortfolioCatalog(catalogPath);
    const warnings = auditPortfolioCatalogQuality(catalog);
    if (!warnings.length) {
      console.log(`No quality warnings (${catalog.entries.length} entries).`);
      return;
    }
    for (const warning of warnings) console.error(warning);
    console.error(`${warnings.length} warning(s).`);
    process.exitCode = 1;
    return;
  }

  if (mode === 'analyze') {
    const catalog = loadPortfolioCatalog(catalogPath);
    const report = buildPortfolioAnalysis(catalog, workspace);
    const shouldWrite = args.includes('--write');
    if (shouldWrite) {
      const outDir = join(workspace, 'outputs/kintone-env-steward/scenario-portfolio-absorption');
      mkdirSync(outDir, { recursive: true });
      const outPath = join(outDir, 'latest-analysis.json');
      writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      console.log(JSON.stringify({ ...report, written: outPath }, null, 2));
      return;
    }
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (mode === 'research-queue') {
    const catalog = loadPortfolioCatalog(catalogPath);
    const rows = buildResearchQueue(catalog, workspace);
    console.log(['repository_id', 'modules', 'depth', 'triaged', 'related_typical', 'title'].join('\t'));
    for (const row of rows) {
      console.log([
        row.repository_id,
        row.module_count,
        row.research_depth,
        row.triaged ? 'yes' : 'no',
        row.related_typical,
        row.title.replace(/\s+/g, ' ').slice(0, 80),
      ].join('\t'));
    }
    console.error(`${rows.length} backlog repositories (higher module_count = more surface to deepen).`);
    return;
  }

  if (mode === 'list') {
    const catalog = loadPortfolioCatalog(catalogPath);
    const tier = flag('--tier');
    const rows = catalog.entries.filter((entry) => !tier || entry.tier === tier);
    for (const entry of rows) {
      const title = entry.customer_scenario.title ?? entry.repository_id;
      const extra = entry.tier === 'typical' ? entry.system_id : (entry.customer_scenario.related_typical_system_ids ?? []).join(',');
      console.log([entry.tier, entry.repository_id, title, extra].filter(Boolean).join('\t'));
    }
    console.error(`${rows.length} / ${catalog.entries.length} entries (expected ${catalog.expected_repositories} after absorb).`);
    return;
  }

  if (mode === 'intake-draft') {
    const systemId = flag('--system-id');
    const repositoryId = flag('--repository-id');
    if (!systemId && !repositoryId) {
      console.error('Provide --system-id or --repository-id');
      process.exitCode = 2;
      return;
    }
    const catalog = loadPortfolioCatalog(catalogPath);
    const entry = findPortfolioEntry(catalog, { systemId, repositoryId });
    if (!entry) {
      console.error('No catalog entry matches the given id');
      process.exitCode = 1;
      return;
    }
    const draft = buildIntakeDraftFromEntry(entry, { titleTag: flag('--title-tag') });
    const outPath = flag('--out');
    const payload = `${JSON.stringify(draft, null, 2)}\n`;
    if (outPath) {
      writeFileSync(outPath, payload, 'utf8');
      console.log(`Wrote intake draft to ${outPath}`);
      return;
    }
    process.stdout.write(payload);
    return;
  }

  usage();
  process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === TOOL_PATH) {
  await main();
}