import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { compileSubsystemCatalog } from '../subsystem-configuration.mjs';
import { canonical, digest, requireBusiness, uniqueValues, businessDate, textField, keyField, numberField, choiceField } from './pure.mjs';
import { checkedFile, readJson, inside } from './store.mjs';

const references = new URL('../../plugins/kintone-env-steward/skills/kintone-env-steward/references/', import.meta.url);
const schema = (name) => JSON.parse(readFileSync(new URL(name, references)));
const catalogSchema = schema('subsystem-catalog.schema.json'), blueprintSchema = schema('source-business-blueprint.schema.json'), inputSchema = schema('source-business-input.schema.json');
const ajv = new Ajv2020({ strict: true, allErrors: true }).addSchema(catalogSchema).addSchema(blueprintSchema);
const blueprintCheck = ajv.getSchema(blueprintSchema.$id), modelCheck = ajv.compile({ $ref: `${blueprintSchema.$id}#/$defs/model` }), inputCheck = ajv.compile(inputSchema);
const payloadChecks = new Map();
function payloadCheck(value, spec) {
  const key = digest(spec);
  if (!payloadChecks.has(key)) payloadChecks.set(key, ajv.compile(spec));
  requireBusiness(payloadChecks.get(key)(value), 'invalid-domain-payload');
}
export function auditApp() {
  return { id: 'operation_audit', name: '业务操作核对', description: '开发验证的操作身份、预期效果与核对依据。收据只由受控动作产生，不能作为手工业务输入。',
    fields: [keyField(), choiceField('entry_kind', '类型', ['guard', 'operation']), numberField('generation', '数据集代数', 0, { required: true, minValue: '0', maxValue: '999999999999' }), numberField('previous_generation', '提交前代数', 0, { minValue: '0', maxValue: '999999999999' }), ...['semantic_sha', 'blueprint_sha', 'implementation_sha', 'prestate_sha', 'effects_sha'].map((code) => textField(code, code, { maxLength: 64 })), textField('actor_code', '操作者'), ...['semantic_json', 'effects_json', 'scope_json'].map((code) => ({ code, label: code, type: 'MULTI_LINE_TEXT' })), { code: 'occurred_at', label: '请求创建时间', type: 'DATETIME' }], acceptance: ['护栏与所有受支持写入共同推进。', '操作身份唯一，收据不由初始业务输入伪造。'] };
}
export function catalogFor(model) {
  return { schema_version: '0.1', catalog_id: model.id, systems: [{ id: model.id, name: model.name, purpose: model.purpose, apps: [...structuredClone(model.apps), auditApp()], acceptance: model.rules.map((rule) => rule.statement) }] };
}
export function validateDefinition(model) {
  requireBusiness(modelCheck(model), 'invalid-domain-definition');
  uniqueValues(model.apps.map((app) => app.id)); uniqueValues(model.actions.map((action) => action.id)); uniqueValues(model.rules.map((rule) => rule.id));
  requireBusiness(model.apps.every((app) => app.id !== 'operation_audit'), 'reserved-audit-role');
  for (const app of model.apps) {
    const identity = app.fields.find((field) => field.code === 'record_key');
    requireBusiness(identity?.type === 'SINGLE_LINE_TEXT' && identity.unique === true && identity.required === true && identity.maxLength === 64, 'unique-business-key-required');
    for (const field of app.fields) {
      if (field.unique === true) requireBusiness(field.type === 'SINGLE_LINE_TEXT' && field.maxLength <= 64, 'unique-text-length-limit');
      if (field.type === 'SUBTABLE') requireBusiness(field.fields.some((child) => child.code === 'line_key' && child.type === 'SINGLE_LINE_TEXT' && child.required && child.maxLength === 64), 'stable-table-line-key-required');
    }
  }
  for (const action of model.actions) {
    requireBusiness(action.write_roles.every((role) => model.apps.some((app) => app.id === role)) && action.create_roles.every((role) => action.write_roles.includes(role)), 'unknown-action-role');
    requireBusiness(canonical(Object.keys(action.write_fields).sort()) === canonical([...action.write_roles].sort()), 'action-field-ownership-required');
    for (const [role, fields] of Object.entries(action.write_fields)) requireBusiness(fields.every((field) => field !== 'record_key' && model.apps.find((app) => app.id === role).fields.some((known) => known.code === field)), 'unknown-owned-field');
    for (const role of action.create_roles) requireBusiness(model.apps.find((app) => app.id === role).fields.filter((field) => field.code !== 'record_key').every((field) => action.write_fields[role].includes(field.code)), 'incomplete-create-field-ownership');
    requireBusiness(action.rule_ids.every((id) => model.rules.some((rule) => rule.id === id)), 'unknown-action-rule');
    ajv.compile(action.payload_schema);
  }
  ajv.compile(model.initial_schema); compileSubsystemCatalog(catalogFor(model));
  return model;
}
export function validateInput(input, model) {
  requireBusiness(inputCheck(input) && input.system_id === model.id, 'invalid-business-input'); businessDate(input.business_date);
  if (input.kind === 'source-business-preparation') payloadCheck(input.payload, model.initial_schema);
  else {
    const action = model.actions.find((entry) => entry.id === input.action_id);
    requireBusiness(action, 'unsupported-domain-action'); payloadCheck(input.payload, action.payload_schema);
  }
  return input;
}
export function validateBlueprint(blueprint, model, workspace) {
  validateDefinition(model);
  requireBusiness(blueprintCheck(blueprint) && canonical(blueprint.model) === canonical(model), 'blueprint-model-mismatch');
  const proof = blueprint.provenance;
  function bound(path, hash) { const full = checkedFile(workspace, path); requireBusiness(digest(readFileSync(full)) === hash, 'research-evidence-changed'); return readJson(full); }
  const index = bound(proof.index_path, proof.index_sha256), study = bound(proof.study_path, proof.study_sha256), selection = bound(proof.selection_path, proof.selection_sha256), rereads = bound(proof.reread_path, proof.reread_sha256);
  requireBusiness(index.archive_sha256 === proof.archive_sha256 && study.repository === proof.repository && selection.gate?.all_55_studies_validated === true && selection.gate.selection_recommended === true, 'source-selection-not-verified');
  const selected = selection.selected_systems?.filter((entry) => entry.id === model.id);
  requireBusiness(selected?.length === 1 && selected[0].repository === proof.repository && canonical(selected[0].source_references) === canonical(proof.source_references) && selected[0].observed_event_rule_effect === proof.observed_chain, 'source-selection-mismatch');
  const sourceRoot = inside(workspace, resolve(index.source_root));
  requireBusiness(relative(workspace, sourceRoot).startsWith('outputs/'), 'unscoped-source-cache');
  for (const reference of proof.source_references) {
    const known = index.files.find((entry) => entry.id === reference.file_id), [start, end] = reference.lines;
    requireBusiness(known?.repository === proof.repository && known.relative_path === reference.path && known.sha256 === reference.sha256 && start <= end && end <= known.lines, 'invalid-source-reference');
    const reread = rereads.files?.find((entry) => entry.file_id === reference.file_id);
    requireBusiness(reread?.repository === proof.repository && reread.path === reference.path && reread.sha256 === reference.sha256 && reread.truncation === false && reread.line_ranges.some(([first, last]) => first <= start && end <= last), 'source-chain-not-independently-read');
    requireBusiness(digest(readFileSync(checkedFile(workspace, inside(sourceRoot, reference.path)))) === reference.sha256, 'raw-source-changed');
  }
  uniqueValues(proof.rule_bindings.map((binding) => binding.rule_id));
  requireBusiness(proof.rule_bindings.length === model.rules.length, 'incomplete-rule-provenance');
  for (const rule of model.rules) {
    const binding = proof.rule_bindings.find((entry) => entry.rule_id === rule.id);
    requireBusiness(binding && binding.reference_indexes.every((position) => position < proof.source_references.length) && (rule.classification !== 'source-observed' || binding.reference_indexes.length > 0), 'missing-rule-provenance');
  }
  return blueprint;
}
