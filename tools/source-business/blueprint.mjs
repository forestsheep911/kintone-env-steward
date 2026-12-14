import { readFileSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { loadDomain, registeredSystems } from './registry.mjs';
import { validateDefinition, validateBlueprint, catalogFor } from './model.mjs';
import { canonical, digest, requireBusiness, uniqueValues } from './pure.mjs';
import { checkedFile, readJson, newRun, durable } from './store.mjs';

export async function buildSourceBlueprint({ workspace, researchRoot, systemId, ruleBindings, output }) {
  workspace = realpathSync(workspace);
  const file = (path) => checkedFile(workspace, join(researchRoot, path));
  const selectionPath = file('portfolio-review/selection-proposal.json'), selection = readJson(selectionPath);
  const indexPath = file('source-index.json'), index = readJson(indexPath), coverage = readJson(file('study-validation.json'));
  const review = readJson(file('portfolio-review/review-validation.json')), checkpoint = readJson(file('source-triage-checkpoint.json')), archive = readJson(file('archive-integrity.json'));
  requireBusiness(coverage.complete === true && coverage.expected_repositories === 55 && coverage.studies.length === 55 && coverage.missing.length === 0 && coverage.studies.every((study) => study.errors.length === 0), 'incomplete-repository-coverage');
  requireBusiness(checkpoint.reports?.length === 55 && checkpoint.reports.every((entry) => digest(readFileSync(file(entry.path))) === entry.sha256), 'study-checkpoint-changed');
  uniqueValues(checkpoint.reports.map((entry) => entry.repository));
  requireBusiness(review.result === 'PASS' && review.selected_systems === 12 && review.report_count === 55 && selection.gate?.all_55_studies_validated === true && selection.gate.selection_recommended === true, 'independent-selection-incomplete');
  requireBusiness(canonical(selection.selected_systems.map((entry) => entry.id).sort()) === canonical(registeredSystems().sort()), 'portfolio-registry-mismatch');
  requireBusiness(archive.matches_original_manifest === true && archive.sha256 === index.archive_sha256, 'archive-identity-unverified');
  const selected = selection.selected_systems.find((entry) => entry.id === systemId); requireBusiness(selected, 'system-not-selected');
  const studyEntry = checkpoint.reports.find((entry) => entry.repository === selected.repository), studyPath = file(studyEntry.path), domain = await loadDomain(systemId), model = validateDefinition(domain.definition);
  const rereadPath = file('portfolio-review/source-rereads.json');
  const blueprint = {
    schema_version: '0.1', kind: 'source-business-blueprint', model: structuredClone(model),
    provenance: {
      archive_sha256: index.archive_sha256, repository: selected.repository,
      study_path: relative(workspace, studyPath), study_sha256: digest(readFileSync(studyPath)),
      index_path: relative(workspace, indexPath), index_sha256: digest(readFileSync(indexPath)),
      selection_path: relative(workspace, selectionPath), selection_sha256: digest(readFileSync(selectionPath)),
      reread_path: relative(workspace, rereadPath), reread_sha256: digest(readFileSync(rereadPath)), observed_chain: selected.observed_event_rule_effect,
      source_references: structuredClone(selected.source_references), rule_bindings: structuredClone(ruleBindings),
      preserved_rules: structuredClone(selected.preserved_rules),
      design_rules: [...new Set([...selected.redesign_additions, ...model.rules.filter((rule) => rule.classification === 'new-design').map((rule) => rule.statement)])],
      excluded_claims: [...selected.omitted_dependencies, '单操作者开发演示，不证明普通用户服务端权限、多人审批或外部业务完成。'],
    },
  };
  validateBlueprint(blueprint, model, workspace);
  const run = newRun(workspace, output), catalog = catalogFor(model);
  durable(join(run, 'blueprint.json'), blueprint); durable(join(run, 'catalog.json'), catalog);
  return { kind: 'source-blueprint-validated', run, system: model.id, apps: catalog.systems[0].apps.length, blueprintSha256: digest(readFileSync(join(run, 'blueprint.json'))), catalogSha256: digest(readFileSync(join(run, 'catalog.json'))) };
}
