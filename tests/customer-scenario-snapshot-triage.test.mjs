import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  collectJsFiles,
  suggestScenarioClusters,
  triageModuleDir,
} from '../tools/customer-scenario-snapshot-triage.mjs';

test('triage picks up nested 业务逻辑 scripts', () => {
  const root = mkdtempSync(join(tmpdir(), 'triage-nested-'));
  const moduleDir = join(root, '请假申请');
  mkdirSync(moduleDir, { recursive: true });
  writeFileSync(
    join(moduleDir, '请假申请_业务逻辑.js'),
    "kintone.events.on(['app.record.edit.submit'], function() { return event; });\n",
    'utf8',
  );
  const observation = triageModuleDir(moduleDir, '请假申请');
  assert.ok(observation.event_hooks.includes('app.record.edit.submit'));
  rmSync(root, { recursive: true, force: true });
});

test('suggestScenarioClusters groups application names', () => {
  const clusters = suggestScenarioClusters(['交易方管理', '请假申请', '合同管理_业务', '杂项工具']);
  assert.ok(clusters.some((c) => c.cluster_id === 'workflow_requests'));
  assert.ok(clusters.some((c) => c.cluster_id === 'master_data'));
});

test('collectJsFiles skips minified vendor bundles', () => {
  const root = mkdtempSync(join(tmpdir(), 'triage-skip-'));
  writeFileSync(join(root, 'app_业务逻辑.js'), '// app', 'utf8');
  writeFileSync(join(root, 'jquery-3.7.1.min.js'), '// lib', 'utf8');
  const files = collectJsFiles(root);
  assert.equal(files.length, 1);
  assert.match(files[0], /业务逻辑/);
  rmSync(root, { recursive: true, force: true });
});