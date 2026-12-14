#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inferRelatedTypicalSystems } from './customer-scenario-relate.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_SNAPSHOT = join(ROOT, 'outputs/kintone-env-steward/customer-code-snapshots/2026-11-11/sh-se-customer-repos');
const DEFAULT_RESEARCH = join(ROOT, 'outputs/kintone-env-steward/incoming/business-research/2026-11-15-source-derived-12');

function parseArgs(argv) {
  const options = {
    snapshot: DEFAULT_SNAPSHOT,
    research: DEFAULT_RESEARCH,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--snapshot') options.snapshot = resolve(argv[++i]);
    else if (arg === '--research') options.research = resolve(argv[++i]);
    else if (arg === '--apply') options.apply = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
  }
  return options;
}

function readShallowReadmes(dir, maxFiles = 4, maxChars = 2400) {
  const chunks = [];
  const queue = [{ path: dir, depth: 0 }];
  while (queue.length && chunks.length < maxFiles) {
    const { path, depth } = queue.shift();
    let entries;
    try {
      entries = readdirSync(path, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(path, entry.name);
      if (entry.isFile() && /^readme(\.|$)/i.test(entry.name)) {
        try {
          chunks.push(readFileSync(full, 'utf8').slice(0, maxChars));
        } catch {
          /* ignore */
        }
        if (chunks.length >= maxFiles) break;
      } else if (entry.isDirectory() && depth < 3) {
        queue.push({ path: full, depth: depth + 1 });
      }
    }
  }
  return chunks.join('\n');
}

export function collectSnapshotSignals(repositoryDir) {
  if (!existsSync(repositoryDir)) {
    return { modules: [], evidence_text: '', title_hint: null };
  }
  const modules = readdirSync(repositoryDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort();
  const readme = readShallowReadmes(repositoryDir);
  const evidence_text = [repositoryDir.split(/[/\\]/).pop(), ...modules, readme].filter(Boolean).join('\n');
  const titleHint = modules.length
    ? `${modules.slice(0, 2).join(' / ')}${modules.length > 2 ? ` 等 ${modules.length} 类应用` : ''}`
  : null;
  return { modules, evidence_text, title_hint: titleHint };
}

export function enrichStudyFromSnapshot(study, signals) {
  const merged = { ...study };
  if (signals.modules.length) {
    merged.snapshot_modules = signals.modules;
    merged.title = signals.title_hint ?? merged.title;
    merged.customer_problem =
      `从快照观察到的客户应用模块：${signals.modules.slice(0, 8).join('、')}`
      + (signals.modules.length > 8 ? ' 等。' : '。')
      + ' 须在重设计时归纳为主流程与验收边界，不照搬原表结构。';
    merged.business_purpose = merged.customer_problem;
    merged.summary = merged.customer_problem;
    merged.actors = ['业务申请人', '审批/管理角色', '系统管理员'];
    merged.acceptance_outcomes = [
      `覆盖「${signals.modules[0]}」等模块中至少一条可观察主流程（合成数据）。`,
      '岗位与状态流转边界可验证，不要求复刻历史插件或全局样式。',
    ];
    merged.preserved_rules = [
      `保留客户意图：模块「${signals.modules.join('」「')}」所代表的业务能力需在 kintone 上有等价验收。`,
    ];
  }
  const relateText = [
    merged.repository,
    merged.title,
    merged.customer_problem,
    signals.evidence_text,
    ...(merged.preserved_rules ?? []),
  ].join('\n');
  const inferred = inferRelatedTypicalSystems(relateText);
  const explicit = Array.isArray(merged.related_typical_system_ids) ? merged.related_typical_system_ids : [];
  const related = [...new Set([...explicit, ...inferred])];
  if (!related.length && (signals.modules.length || signals.evidence_text.length > 20)) {
    related.push('nonstandard_rfq');
  }
  if (related.length) merged.related_typical_system_ids = related;
  merged.snapshot_enriched_at = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  return merged;
}

export function enrichResearchStudies({ researchRoot, snapshotRoot, apply = false }) {
  const checkpoint = JSON.parse(readFileSync(join(researchRoot, 'source-triage-checkpoint.json'), 'utf8'));
  const results = [];
  for (const report of checkpoint.reports) {
    const studyPath = join(researchRoot, report.path);
    const study = JSON.parse(readFileSync(studyPath, 'utf8'));
    const signals = collectSnapshotSignals(join(snapshotRoot, report.repository));
    const enriched = enrichStudyFromSnapshot(study, signals);
    if (apply) {
      writeFileSync(studyPath, `${JSON.stringify(enriched, null, 2)}\n`, 'utf8');
    }
    results.push({
      repository: report.repository,
      modules: signals.modules.length,
      related: enriched.related_typical_system_ids ?? [],
    });
  }
  return results;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(`Usage: node tools/customer-scenario-snapshot-enrich.mjs --apply [--snapshot dir] [--research dir]`);
    return;
  }
  if (!existsSync(options.research)) throw new Error(`Research root missing: ${options.research}`);
  if (!existsSync(options.snapshot)) throw new Error(`Snapshot root missing: ${options.snapshot}`);
  const results = enrichResearchStudies({
    researchRoot: options.research,
    snapshotRoot: options.snapshot,
    apply: options.apply,
  });
  const missingRelated = results.filter((row) => !row.related.length);
  console.log(JSON.stringify({
    applied: Boolean(options.apply),
    repositories: results.length,
    with_modules: results.filter((row) => row.modules > 0).length,
    still_missing_related: missingRelated.map((row) => row.repository),
  }, null, 2));
  if (missingRelated.length) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}