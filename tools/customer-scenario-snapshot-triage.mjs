#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_SNAPSHOT = join(ROOT, 'outputs/kintone-env-steward/customer-code-snapshots/2026-11-11/sh-se-customer-repos');
const DEFAULT_RESEARCH = join(ROOT, 'outputs/kintone-env-steward/incoming/business-research/2026-11-15-source-derived-12');
const MAX_MODULE = 40;
const MAX_JS_FILES_PER_MODULE = 10;
const MAX_FILE_BYTES = 48_000;
const SKIP_JS = /(?:\.min\.js$|jquery|moment|bignumber|grid\.locale|kintonerestapiclient)/i;

function parseArgs(argv) {
  const options = { snapshot: DEFAULT_SNAPSHOT, research: DEFAULT_RESEARCH, repositories: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--snapshot') options.snapshot = resolve(argv[++i]);
    else if (arg === '--research') options.research = resolve(argv[++i]);
    else if (arg === '--repository') options.repositories = [argv[++i]];
    else if (arg === '--apply') options.apply = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
  }
  return options;
}

function redactSecrets(text) {
  return text
    .replace(/token:\s*['"][^'"]+['"]/gi, "token: '[REDACTED]'")
    .replace(/apiToken['"]?\s*[:=]\s*['"][^'"]+['"]/gi, 'apiToken: [REDACTED]');
}

function readBounded(path) {
  try {
    const raw = readFileSync(path);
    const text = raw.slice(0, MAX_FILE_BYTES).toString('utf8');
    return redactSecrets(text);
  } catch {
    return '';
  }
}

function uniqueLimited(items, limit) {
  const out = [];
  const seen = new Set();
  for (const item of items) {
    const key = String(item).trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= limit) break;
  }
  return out;
}

export function shouldScanJsFile(fileName) {
  return fileName.endsWith('.js') && !SKIP_JS.test(fileName);
}

export function collectJsFiles(moduleDir, limit = MAX_JS_FILES_PER_MODULE, maxDepth = 3) {
  const files = [];
  const walk = (dir, depth) => {
    if (depth > maxDepth || files.length >= limit) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = join(dir, entry.name);
      if (entry.isFile() && shouldScanJsFile(entry.name)) files.push(full);
      else if (entry.isDirectory()) walk(full, depth + 1);
      if (files.length >= limit) return;
    }
  };
  walk(moduleDir, 0);
  return files;
}

function scanJsSignals(text, fileName, observation) {
  const lower = fileName.toLowerCase();
  const isConfig = /hy_config|(^|_)config\.js$|defition/i.test(lower);
  const isLogic = /hy_event|event\.js$|业务逻辑|business|application/i.test(lower) || lower.includes('event');
  if (isConfig) observation.config_files.push(fileName);
  if (isLogic || /events\.on/.test(text)) observation.event_files.push(fileName);
  if (isConfig || /recordStatus|status:\s*\{/.test(text)) {
    const recordStatus = text.match(/recordStatus:\s*['"]([^'"]+)['"]/);
    if (recordStatus) observation.workflow_status_hints.push(`记录状态字段：${recordStatus[1]}`);
    const statusLabels = [...text.matchAll(/status:\s*\{[\s\S]*?\}/g)].flatMap((block) =>
      [...block[0].matchAll(/['"]([\u4e00-\u9fff\u3040-\u30ffA-Za-z0-9_]{2,24})['"]\s*:/g)].map((m) => m[1]),
    );
    observation.workflow_status_hints.push(...uniqueLimited(statusLabels.filter((l) => !/^status$/i.test(l)), 6));
    const fieldLabels = [...text.matchAll(/^\s{4,}([\u4e00-\u9fff\u3040-\u30ffA-Za-z0-9_]{2,24}):\s*['"]/gm)].map((m) => m[1]);
    observation.field_label_hints.push(...uniqueLimited(fieldLabels, 8));
  }
  const hooks = [...text.matchAll(/events\.on\(\s*\[([^\]]+)\]/g)]
    .flatMap((m) => m[1].split(',').map((part) => part.replace(/['"\s]/g, '')))
    .filter(Boolean);
  observation.event_hooks.push(...hooks);
  const cybozuHooks = [...text.matchAll(/(?:kintone\.)?events\.on\(['"]([^'"]+)['"]/g)].map((m) => m[1]);
  observation.event_hooks.push(...cybozuHooks);
}

export function triageModuleDir(moduleDir, moduleName) {
  const observation = {
    module: moduleName,
    config_files: [],
    event_files: [],
    workflow_status_hints: [],
    event_hooks: [],
    field_label_hints: [],
  };
  for (const full of collectJsFiles(moduleDir)) {
    const base = full.split(/[/\\]/).pop();
    scanJsSignals(readBounded(full), base, observation);
  }
  observation.workflow_status_hints = uniqueLimited(observation.workflow_status_hints, 8);
  observation.event_hooks = uniqueLimited(observation.event_hooks, 8);
  observation.field_label_hints = uniqueLimited(observation.field_label_hints, 8);
  return observation;
}

export function suggestScenarioClusters(moduleNames) {
  const buckets = [
    { id: 'workflow_requests', label: '申请/审批流', test: /申请|申請|稟議|精算|振込|支付|报销/i },
    { id: 'master_data', label: '主数据/台账', test: /master|マスター|管理$|台账|交易方|得意先|仕入/i },
    { id: 'time_attendance', label: '考勤/假勤', test: /考勤|休假|加班|出差|年假|勤怠/i },
    { id: 'contract_commerce', label: '合同/订单/商务', test: /合同|订单|PO|报价|invoice|开票|佣金/i },
  ];
  const assigned = new Set();
  const clusters = [];
  for (const bucket of buckets) {
    const apps = moduleNames.filter((name) => !assigned.has(name) && bucket.test.test(name));
    apps.forEach((name) => assigned.add(name));
    if (apps.length) clusters.push({ cluster_id: bucket.id, label: bucket.label, apps });
  }
  const rest = moduleNames.filter((name) => !assigned.has(name));
  if (rest.length) clusters.push({ cluster_id: 'other', label: '其他定制', apps: rest.slice(0, 12) });
  return clusters;
}

export function triageRepositorySnapshot(repositoryDir) {
  if (!existsSync(repositoryDir)) return { modules: [] };
  const moduleNames = readdirSync(repositoryDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort()
    .slice(0, MAX_MODULE);
  const modules = moduleNames.map((name) => triageModuleDir(join(repositoryDir, name), name));
  const withSignals = modules.filter(
    (row) => row.event_hooks.length || row.field_label_hints.length || row.workflow_status_hints.length,
  );
  return { modules: withSignals.length ? withSignals : modules };
}

function deepenStudyFromTriage(study, triage) {
  const merged = { ...study };
  merged.source_triage = {
    modules: triage.modules,
    triaged_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    note: '从快照 JS 配置/事件摘录的业务语义信号；不含凭据与可执行契约。',
  };
  const moduleNames = study.snapshot_modules ?? triage.modules.map((m) => m.module);
  if (moduleNames.length >= 4) {
    merged.scenario_clusters = suggestScenarioClusters(moduleNames);
    const clusterLine = merged.scenario_clusters
      .map((c) => `${c.label}：${c.apps.slice(0, 4).join('、')}${c.apps.length > 4 ? ' 等' : ''}`)
      .join('；');
    merged.research_notes = [
      ...(Array.isArray(merged.research_notes) ? merged.research_notes : []),
      `建议按簇渐进深化（不绑定原实现）：${clusterLine}`,
    ].slice(0, 5);
    merged.cluster_acceptance_outcomes = merged.scenario_clusters.map((cluster) => {
      const anchor = cluster.apps[0] ?? cluster.label;
      return `【${cluster.label}】围绕「${anchor}」等 ${cluster.apps.length} 个应用，在重设计 kintone 上用合成数据验收至少一条主路径与岗位边界；字段/表结构独立建模。`;
    });
  }
  const allHooks = uniqueLimited(triage.modules.flatMap((m) => m.event_hooks), 10);
  const allStatuses = uniqueLimited(triage.modules.flatMap((m) => m.workflow_status_hints), 10);
  if (allHooks.length || allStatuses.length) {
    const extras = [];
    if (allStatuses.length) {
      extras.push(`流程/状态线索：${allStatuses.slice(0, 4).join('；')}`);
    }
    if (allHooks.length) {
      extras.push(`前端事件边界线索：${allHooks.slice(0, 5).join('、')}`);
    }
    merged.observed_signals = extras;
    const acceptance = Array.isArray(merged.acceptance_outcomes) ? [...merged.acceptance_outcomes] : [];
    if (allHooks.length) {
      acceptance.push(
        `在重设计环境中，至少验证一条与「${allHooks[0]}」同类语义的主流程（合成数据，不要求相同事件名）。`,
      );
    }
    merged.acceptance_outcomes = acceptance.slice(0, 6);
  }
  return merged;
}

export function triageResearchStudies({ researchRoot, snapshotRoot, repositories = null, apply = false }) {
  const checkpoint = JSON.parse(readFileSync(join(researchRoot, 'source-triage-checkpoint.json'), 'utf8'));
  const results = [];
  for (const report of checkpoint.reports) {
    if (repositories && !repositories.includes(report.repository)) continue;
    const studyPath = join(researchRoot, report.path);
    const study = JSON.parse(readFileSync(studyPath, 'utf8'));
    const triage = triageRepositorySnapshot(join(snapshotRoot, report.repository));
    const merged = deepenStudyFromTriage(study, triage);
    if (apply) writeFileSync(studyPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
    const signalModules = triage.modules.filter(
      (m) => m.event_hooks.length || m.field_label_hints.length || m.workflow_status_hints.length,
    ).length;
    results.push({
      repository: report.repository,
      modules_observed: triage.modules.length,
      modules_with_signals: signalModules,
      event_hooks: uniqueLimited(triage.modules.flatMap((m) => m.event_hooks), 20).length,
    });
  }
  return results;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(`Usage: node tools/customer-scenario-snapshot-triage.mjs --apply [--snapshot dir] [--research dir] [--repository name]`);
    return;
  }
  const results = triageResearchStudies({
    researchRoot: options.research,
    snapshotRoot: options.snapshot,
    repositories: options.repositories,
    apply: options.apply,
  });
  console.log(JSON.stringify({
    applied: Boolean(options.apply),
    repositories: results.length,
    with_js_signals: results.filter((r) => r.modules_with_signals > 0).length,
    sample: results.slice(0, 5),
  }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}