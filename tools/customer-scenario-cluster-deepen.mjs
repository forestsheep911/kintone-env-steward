#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inferRelatedTypicalSystems } from './customer-scenario-relate.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_RESEARCH = join(ROOT, 'outputs/kintone-env-steward/incoming/business-research/2026-11-15-source-derived-12');

const CLUSTER_PURPOSE = {
  workflow_requests: '在重设计环境中跑通申请—审批—完成类主流程，保留岗位边界与状态约束，不绑定原插件事件名。',
  master_data: '维护主数据/交易方台账的新增与变更，变更前后可观察、可复核，不照搬原字段编码。',
  time_attendance: '假勤、出勤与异常处理形成月度可汇总闭环，合成数据可复现规则边界。',
  contract_commerce: '合同或商务单据的版本/有效期与关联申请一致，验收聚焦业务状态而非历史表划分。',
  other: '专项或集成类能力单独建模，明确与核心流程的接口边界，避免全局耦合。',
};

function parseArgs(argv) {
  const options = { research: DEFAULT_RESEARCH, repositories: null, top: null, next: null, allPending: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--research') options.research = resolve(argv[++i]);
    else if (arg === '--repository') options.repositories = [...(options.repositories ?? []), argv[++i]];
    else if (arg === '--top') options.top = Number(argv[++i]);
    else if (arg === '--next') options.next = Number(argv[++i]);
    else if (arg === '--all-pending') options.allPending = true;
    else if (arg === '--apply') options.apply = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
  }
  return options;
}

function triageByModule(study) {
  return new Map((study.source_triage?.modules ?? []).map((row) => [row.module, row]));
}

function uniqueStrings(items) {
  return [...new Set(items.filter((item) => typeof item === 'string' && item.trim()))];
}

export function buildClusterScenarios(study) {
  const clusters = study.scenario_clusters ?? [];
  const byModule = triageByModule(study);
  return clusters.map((cluster) => {
    const primaryApps = cluster.apps.slice(0, 8);
    const hooks = uniqueStrings(
      primaryApps.flatMap((name) => byModule.get(name)?.event_hooks ?? []),
    ).slice(0, 5);
    const fields = uniqueStrings(
      primaryApps.flatMap((name) => byModule.get(name)?.field_label_hints ?? []),
    ).slice(0, 5);
    const blob = [cluster.label, ...primaryApps, CLUSTER_PURPOSE[cluster.cluster_id] ?? ''].join('\n');
    const related = inferRelatedTypicalSystems(blob);
    const business_goal = `【${cluster.label}】围绕「${primaryApps[0] ?? cluster.label}」等 ${cluster.apps.length} 个应用：${CLUSTER_PURPOSE[cluster.cluster_id] ?? CLUSTER_PURPOSE.other}`;
    const acceptance_outcomes = [
      `【${cluster.label}】在合成租户中验收「${primaryApps[0]}」代表路径：提交、必要审批与归档状态可观察。`,
    ];
    if (hooks.length) {
      acceptance_outcomes.push(
        `【${cluster.label}】前端边界可参考事件语义（如 ${hooks.slice(0, 2).join('、')}），重设计时改用原生流程/权限表达同等约束。`,
      );
    }
    if (fields.length) {
      acceptance_outcomes.push(
        `【${cluster.label}】关键业务字段主题包含：${fields.join('、')}；字段码与布局按新模型命名。`,
      );
    }
    return {
      cluster_id: cluster.cluster_id,
      label: cluster.label,
      primary_apps: primaryApps,
      business_goal,
      actors: ['业务申请人', '审批人', '人事/财务共享岗位（按簇裁剪）'],
      acceptance_outcomes,
      ...(related.length ? { related_typical_system_ids: related } : {}),
    };
  });
}

export function deepenSmallStudy(study) {
  const apps = study.snapshot_modules ?? [];
  const merged = { ...study };
  const anchor = apps[0] ?? study.repository;
  merged.single_app_scenario = {
    label: '单包/少应用定制',
    primary_apps: apps,
    business_goal: `【少应用组合】围绕「${anchor}」${apps.length > 1 ? `等 ${apps.length} 个模块` : ''}：在重设计 kintone 上以合成数据验收一条主路径，不照搬原目录划分。`,
    acceptance_outcomes: [
      `在合成租户中验收「${anchor}」从创建到业务关闭（或审批完成）的一条可观察路径。`,
    ],
  };
  merged.cluster_scenarios = [merged.single_app_scenario];
  merged.cluster_deepened_at = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  merged.acceptance_outcomes = uniqueStrings([
    ...(merged.acceptance_outcomes ?? []).filter((line) => !line.startsWith('【')),
    ...merged.single_app_scenario.acceptance_outcomes,
  ]).slice(0, 8);
  return merged;
}

export function deepenStudyClusters(study) {
  if (!study.scenario_clusters?.length) return study;
  const merged = { ...study };
  merged.cluster_scenarios = buildClusterScenarios(study);
  const clusterGoals = merged.cluster_scenarios.map((row) => row.business_goal).join('\n');
  merged.customer_problem = `${merged.customer_problem ?? ''}\n\n分簇业务目标：\n${clusterGoals}`.slice(0, 4000);
  merged.business_purpose = merged.customer_problem;
  merged.summary = merged.customer_problem;
  const baseOutcomes = uniqueStrings(merged.acceptance_outcomes ?? []).filter(
    (line) => !line.startsWith('【') && !/同类语义的主流程/.test(line),
  );
  const clusterOutcomes = merged.cluster_scenarios.flatMap((row) => row.acceptance_outcomes);
  merged.acceptance_outcomes = uniqueStrings([...baseOutcomes.slice(0, 2), ...clusterOutcomes]).slice(0, 12);
  const clusterRelated = uniqueStrings(
    merged.cluster_scenarios.flatMap((row) => row.related_typical_system_ids ?? []),
  );
  merged.related_typical_system_ids = uniqueStrings([
    ...(merged.related_typical_system_ids ?? []),
    ...clusterRelated,
  ]).slice(0, 4);
  merged.cluster_deepened_at = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  return merged;
}

function pickRepositories(researchRoot, options) {
  const checkpoint = JSON.parse(readFileSync(join(researchRoot, 'source-triage-checkpoint.json'), 'utf8'));
  let repos = checkpoint.reports.map((row) => row.repository);
  if (options.repositories?.length) {
    repos = repos.filter((name) => options.repositories.includes(name));
  }
  const rank = () => repos
    .map((name) => {
      const study = JSON.parse(readFileSync(join(researchRoot, `studies/${name}.json`), 'utf8'));
      return {
        name,
        modules: study.snapshot_modules?.length ?? 0,
        pending: !study.cluster_deepened_at && (study.scenario_clusters?.length ?? 0) > 0,
      };
    })
    .sort((a, b) => b.modules - a.modules);
  if (options.allPending) {
    repos = rank()
      .filter((row) => {
        const study = JSON.parse(readFileSync(join(researchRoot, `studies/${row.name}.json`), 'utf8'));
        if (study.cluster_deepened_at) return false;
        if (study.scenario_clusters?.length) return true;
        const modules = study.snapshot_modules?.length ?? 0;
        return modules > 0 && modules < 4;
      })
      .map((row) => row.name);
  } else if (options.next) {
    repos = rank().filter((row) => row.pending).slice(0, options.next).map((row) => row.name);
  } else if (options.top) {
    repos = rank().slice(0, options.top).map((row) => row.name);
  }
  return repos;
}

export function deepenResearchClusters({ researchRoot, repositories, apply = false }) {
  const results = [];
  for (const repository of repositories) {
    const studyPath = join(researchRoot, `studies/${repository}.json`);
    if (!existsSync(studyPath)) continue;
    const study = JSON.parse(readFileSync(studyPath, 'utf8'));
    const moduleCount = study.snapshot_modules?.length ?? 0;
    let merged;
    if (!study.scenario_clusters?.length) {
      if (moduleCount > 0 && moduleCount < 4) {
        merged = deepenSmallStudy(study);
      } else {
        results.push({ repository, skipped: true, reason: 'no scenario_clusters' });
        continue;
      }
    } else {
      merged = deepenStudyClusters(study);
    }
    if (apply) writeFileSync(studyPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
    results.push({
      repository,
      clusters: merged.cluster_scenarios?.length ?? 0,
      outcomes: merged.acceptance_outcomes?.length ?? 0,
    });
  }
  return results;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(`Usage: node tools/customer-scenario-cluster-deepen.mjs --apply [--top N] [--repository name]...`);
    return;
  }
  const repos = pickRepositories(options.research, options);
  const results = deepenResearchClusters({
    researchRoot: options.research,
    repositories: repos,
    apply: options.apply,
  });
  console.log(JSON.stringify({ applied: Boolean(options.apply), repositories: results }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}