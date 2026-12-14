import assert from 'node:assert/strict';
import test from 'node:test';
import { buildClusterScenarios, deepenStudyClusters } from '../tools/customer-scenario-cluster-deepen.mjs';

test('buildClusterScenarios emits per-cluster acceptance', () => {
  const study = {
    scenario_clusters: [
      { cluster_id: 'workflow_requests', label: '申请/审批流', apps: ['休假申请', '加班申请'] },
    ],
    source_triage: {
      modules: [
        { module: '休假申请', event_hooks: ['app.record.edit.submit'], field_label_hints: [] },
      ],
    },
  };
  const rows = buildClusterScenarios(study);
  assert.equal(rows.length, 1);
  assert.ok(rows[0].acceptance_outcomes.some((line) => line.includes('休假申请')));
  const deep = deepenStudyClusters({ ...study, customer_problem: 'base', acceptance_outcomes: ['通用'] });
  assert.ok(deep.cluster_scenarios);
  assert.ok(deep.acceptance_outcomes.some((line) => line.startsWith('【')));
});