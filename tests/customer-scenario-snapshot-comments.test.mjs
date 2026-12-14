import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { harvestRepositoryComments, applyCommentHarvestToStudy } from '../tools/customer-scenario-snapshot-comments.mjs';

test('harvestRepositoryComments extracts CJK line comments', () => {
  const root = mkdtempSync(join(tmpdir(), 'comment-harvest-'));
  writeFileSync(
    join(root, 'app_业务逻辑.js'),
    "// 审批完成后禁止再次编辑主单\nconst x = 1;\n",
    'utf8',
  );
  const comments = harvestRepositoryComments(root);
  assert.ok(comments.some((line) => line.includes('审批完成')));
  rmSync(root, { recursive: true, force: true });
});

test('applyCommentHarvestToStudy tags rules for catalog absorb', () => {
  const study = applyCommentHarvestToStudy({ repository: 'demo' }, ['测试业务规则说明文本']);
  assert.ok(study.observed_business_rules[0].includes('快照注释线索'));
});