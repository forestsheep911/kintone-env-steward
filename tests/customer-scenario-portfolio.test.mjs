import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { registeredSystems } from '../tools/source-business/registry.mjs';
import { inferRelatedTypicalSystems } from '../tools/customer-scenario-relate.mjs';
import {
  auditPortfolioCatalogQuality,
  buildIntakeDraftFromEntry,
  buildPortfolioAnalysis,
  discoverResearchRoot,
  findPortfolioEntry,
  readLocalResearchRoot,
  seedTypicalEntries,
  syncPortfolioFromResearch,
  validatePortfolioCatalog,
  writeTypicalOnlyCatalog,
} from '../tools/customer-scenario-portfolio.mjs';
import { writeMinimalResearchFixture } from './customer-scenario-research-fixture.mjs';

const catalogPath = fileURLToPath(new URL('../data/customer-scenario-portfolio.catalog.json', import.meta.url));

test('typical seed covers every registered source-business system', async () => {
  const entries = await seedTypicalEntries(registeredSystems().map((id) => ({ id, repository: `test-${id}` })));
  assert.equal(entries.length, 12);
  assert.deepEqual(entries.map((entry) => entry.system_id).sort(), registeredSystems().sort());
  for (const entry of entries) {
    assert.equal(entry.tier, 'typical');
    assert.ok(entry.customer_scenario.acceptance_outcomes.length >= 1);
    assert.ok(entry.links.domain_module.includes('tools/source-business/domains/'));
    assert.ok(entry.links.intake_preset_keys?.length >= 1);
  }
});

test('keyword inference links backlog text to typical systems', () => {
  const related = inferRelatedTypicalSystems('需要非标品询价分派，销售反馈报价到来源行');
  assert.ok(related.includes('nonstandard_rfq'));
});

test('buildPortfolioAnalysis reports study coverage when research root exists', () => {
  const workspace = fileURLToPath(new URL('..', import.meta.url));
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const report = buildPortfolioAnalysis(catalog, workspace);
  if (report.study_count === 55) {
    assert.equal(report.level_counts.refresh, 55);
    assert.equal(report.audit_warning_count, 0);
    assert.equal(report.pending_cluster_deepen, 0);
  } else {
    assert.ok(report.study_count >= 0);
  }
});

test('committed catalog validates against expected portfolio size', () => {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  assert.deepEqual(validatePortfolioCatalog(catalog), []);
  assert.equal(catalog.entries.length, catalog.expected_repositories);
  assert.equal(catalog.entries.filter((entry) => entry.tier === 'typical').length, catalog.typical_system_count);
  if (catalog.expected_repositories === 55) {
    assert.equal(catalog.entries.filter((entry) => entry.tier === 'scenario_backlog').length, 43);
  }
});

test('writeTypicalOnlyCatalog regenerates without error', async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'scenario-typical-only-'));
  const out = join(workspace, 'catalog.json');
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const catalog = await writeTypicalOnlyCatalog({
    workspace: fileURLToPath(new URL('..', import.meta.url)),
    catalogPath: out,
  });
  assert.equal(catalog.entries.length, 12);
});

test('local research-root config enables discover', (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'scenario-local-root-'));
  const researchRoot = join(workspace, 'research');
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  writeMinimalResearchFixture(researchRoot);
  const configDir = join(workspace, '.kintone-env-steward');
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, 'research-root.local.json'), JSON.stringify({ research_root: researchRoot }), 'utf8');
  assert.equal(readLocalResearchRoot(workspace).researchRoot, researchRoot);
  const hit = discoverResearchRoot(workspace);
  assert.ok(hit);
  assert.ok(hit.root.endsWith('research'));
});

test('discover scans business-research subdirectories', (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'scenario-discover-'));
  const researchRoot = join(workspace, 'outputs/kintone-env-steward/business-research/custom-batch');
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  writeMinimalResearchFixture(researchRoot);
  const hit = discoverResearchRoot(workspace);
  assert.ok(hit);
  assert.match(hit.relative, /business-research\/custom-batch$/);
});

test('discover scans incoming business-research tree', (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'scenario-incoming-'));
  const researchRoot = join(
    workspace,
    'outputs/kintone-env-steward/incoming/business-research/2026-11-15-source-derived-12',
  );
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  writeMinimalResearchFixture(researchRoot);
  const hit = discoverResearchRoot(workspace);
  assert.ok(hit);
  assert.match(hit.relative, /incoming\/business-research\/2026-11-15-source-derived-12$/);
});

test('intake-draft carries acceptance detail in business_request', () => {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const entry = findPortfolioEntry(catalog, { systemId: 'nonstandard_rfq' });
  assert.ok(entry);
  const draft = buildIntakeDraftFromEntry(entry);
  assert.ok(draft.request_title.startsWith('【虚构试跑】'));
  assert.ok(draft.business_request.includes('复验约定'));
  assert.ok(draft.acceptance_criteria.length <= 255);
  assert.ok(draft.business_request.includes('建议交付偏好'));
});

test('sync-research builds fifty-five entries with backlog relations', async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'scenario-portfolio-'));
  const researchRoot = join(workspace, 'research');
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  writeMinimalResearchFixture(researchRoot);
  const out = join(workspace, 'catalog.json');
  const result = await syncPortfolioFromResearch({
    workspace,
    researchRoot: 'research',
    catalogPath: out,
  });
  assert.equal(result.typical, 12);
  assert.equal(result.backlog, 43);
  const catalog = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual(validatePortfolioCatalog(catalog), []);
  const rfq = catalog.entries.find((entry) => entry.repository_id === 'repo-backlog-rfq');
  assert.ok(rfq.customer_scenario.related_typical_system_ids?.includes('nonstandard_rfq'));
  assert.ok(result.reviewPath);
  const warnings = auditPortfolioCatalogQuality(catalog);
  assert.ok(warnings.some((line) => line.includes('placeholder')));
});

test('audit on twelve-entry catalog reports incomplete portfolio', async () => {
  const entries = await seedTypicalEntries(registeredSystems().map((id) => ({ id, repository: `test-${id}` })));
  const catalog = {
    schema_version: '0.1',
    portfolio_id: 'customer-source-55',
    expected_repositories: 55,
    typical_system_count: 12,
    updated_at: '2026-01-01T00:00:00Z',
    entries,
  };
  const warnings = auditPortfolioCatalogQuality(catalog);
  assert.ok(warnings.some((line) => line.includes('full backlog audit requires')));
});