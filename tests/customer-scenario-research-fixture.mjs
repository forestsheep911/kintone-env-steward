import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registeredSystems } from '../tools/source-business/registry.mjs';

export function writeMinimalResearchFixture(researchRoot) {
  mkdirSync(join(researchRoot, 'portfolio-review'), { recursive: true });
  mkdirSync(join(researchRoot, 'studies'), { recursive: true });
  const selected_systems = registeredSystems().sort().map((id, index) => ({
    id,
    repository: `repo-typical-${index}`,
    source_references: [],
    observed_event_rule_effect: 'Synthetic study chain.',
    preserved_rules: ['Synthetic observed rule.'],
    redesign_additions: [],
    omitted_dependencies: [],
  }));
  writeFileSync(join(researchRoot, 'portfolio-review/selection-proposal.json'), JSON.stringify({
    gate: { all_55_studies_validated: true, selection_recommended: true },
    selected_systems,
  }, null, 2));
  const reports = [];
  for (const row of selected_systems) {
    const path = `studies/${row.repository}.json`;
    writeFileSync(join(researchRoot, path), JSON.stringify({ repository: row.repository, title: row.id }, null, 2));
    reports.push({ repository: row.repository, path });
  }
  const backlogSamples = [
    { repository: 'repo-backlog-rfq', summary: '客户需要非标品询价分派与报价反馈，多岗位协作。' },
    { repository: 'repo-backlog-inventory', summary: '门店备件借出与库存扣减，并发领取最后一件。' },
    { repository: 'repo-backlog-docs', summary: '工程受控文档版本发布与作废。' },
  ];
  for (let i = backlogSamples.length; i < 43; i += 1) {
    backlogSamples.push({
      repository: `repo-backlog-${i}`,
      summary: `待提炼的通用业务场景 ${i}：审批、权限或跨 App 协作。`,
    });
  }
  for (const sample of backlogSamples) {
    const path = `studies/${sample.repository}.json`;
    writeFileSync(join(researchRoot, path), JSON.stringify(sample, null, 2));
    reports.push({ repository: sample.repository, path });
  }
  writeFileSync(join(researchRoot, 'source-triage-checkpoint.json'), JSON.stringify({ reports }, null, 2));
  return { typical: selected_systems.length, backlog: backlogSamples.length, reports: reports.length };
}