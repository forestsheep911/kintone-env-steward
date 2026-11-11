import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { schemaDiagnostics } from './strict-json.mjs';

const ajv = new Ajv2020({ strict: true, allErrors: true });
const schemas = new Map(['blueprint', 'change-plan'].map((name) => [name, ajv.compile(JSON.parse(readFileSync(new URL(`../plugins/kintone-env-steward/skills/kintone-env-steward/references/${name}.schema.json`, import.meta.url), 'utf8')))]));
const phases = ['create_app', 'add_fields', 'apply_layout', 'deploy_app'];

export function blueprintSha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function validateBlueprint(blueprint) {
  const validate = schemas.get('blueprint');
  if (!validate(blueprint)) return schemaDiagnostics(validate.errors, { apps: 1, fields: 1, acceptance: 1 });
  const errors = [];
  for (const [appIndex, app] of Object.values(blueprint.apps).entries()) {
    const prefix = `/apps/[${appIndex}]`;
    const codes = new Set();
    for (const field of Object.values(app.fields)) {
      if (codes.has(field.code)) errors.push(`${prefix}: duplicate field code.`);
      codes.add(field.code);
    }
    const placed = new Set();
    for (const row of app.layout) {
      for (const field of row.fields) {
        if (!Object.hasOwn(app.fields, field)) errors.push(`${prefix}/layout: unknown local field reference.`);
        if (placed.has(field)) errors.push(`${prefix}/layout: repeated field reference.`);
        placed.add(field);
      }
    }
    if (Object.keys(app.fields).some((field) => !placed.has(field))) errors.push(`${prefix}/layout: every declared field must appear exactly once.`);
  }
  return errors;
}

function canonicalHttpsOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value;
  } catch {
    return false;
  }
}

export function validateChangePlan(plan, blueprint, blueprintBytes) {
  const errors = validateBlueprint(blueprint).map((error) => `Blueprint ${error}`);
  const validate = schemas.get('change-plan');
  if (!validate(plan)) errors.push(...schemaDiagnostics(validate.errors));
  if (errors.length) return errors;

  if (plan.blueprint.blueprint_id !== blueprint.blueprint_id) errors.push('/blueprint/blueprint_id: supplied blueprint identity mismatch.');
  if (plan.blueprint.sha256 !== blueprintSha256(blueprintBytes)) errors.push('/blueprint/sha256: supplied blueprint byte digest mismatch.');
  if (!canonicalHttpsOrigin(plan.target.environment_origin)) errors.push('/target/environment_origin: canonical HTTPS origin required.');
  if (plan.baseline.status === 'referenced') {
    if (plan.baseline.environment_origin !== plan.target.environment_origin) errors.push('/baseline/environment_origin: target origin mismatch.');
    if (plan.baseline.provenance !== plan.provenance) errors.push('/baseline/provenance: plan provenance mismatch.');
    const date = new Date(plan.baseline.captured_at);
    if (!Number.isFinite(date.getTime()) || date.toISOString().replace('.000Z', 'Z') !== plan.baseline.captured_at) errors.push('/baseline/captured_at: valid UTC calendar timestamp required.');
  }

  const steps = new Map();
  const owners = new Map(Object.keys(blueprint.apps).map((app) => [app, new Map(phases.map((phase) => [phase, []]))]));
  for (const [index, step] of plan.steps.entries()) {
    const prefix = `/steps/${index}`;
    if (steps.has(step.id)) errors.push(`${prefix}/id: duplicate step identity.`);
    const ancestors = new Set();
    for (const dependency of step.depends_on) {
      const prior = steps.get(dependency);
      if (!prior) errors.push(`${prefix}/depends_on: dependency must name an earlier step.`);
      else {
        ancestors.add(dependency);
        for (const ancestor of prior.ancestors) ancestors.add(ancestor);
      }
    }
    let owner;
    if (step.action === 'create_app') {
      owner = step.blueprint_app;
      if (!owners.has(owner)) errors.push(`${prefix}/blueprint_app: unknown blueprint App reference.`);
    } else {
      const creation = steps.get(step.target.created_by);
      if (!creation || creation.step.action !== 'create_app') errors.push(`${prefix}/target/created_by: preceding create_app required.`);
      else {
        owner = creation.owner;
        if (!ancestors.has(step.target.created_by)) errors.push(`${prefix}/depends_on: target creation must be a dependency ancestor.`);
      }
    }
    if (owners.has(owner)) owners.get(owner).get(step.action).push({ id: step.id, ancestors, index });
    if (!steps.has(step.id)) steps.set(step.id, { step, owner, ancestors });
  }
  for (const [appIndex, appPhases] of [...owners.values()].entries()) {
    for (const [phaseIndex, phase] of phases.entries()) {
      const matches = appPhases.get(phase);
      if (matches.length !== 1) errors.push(`/apps/[${appIndex}]: exactly one ${phase} step required.`);
      if (phaseIndex === 0 || matches.length !== 1) continue;
      const previous = appPhases.get(phases[phaseIndex - 1]);
      if (previous.length === 1 && !matches[0].ancestors.has(previous[0].id)) errors.push(`/steps/${matches[0].index}/depends_on: same App prior phase must be a dependency ancestor.`);
    }
  }

  const remaining = new Set(Object.entries(blueprint.apps).flatMap(([app, value]) => Object.keys(value.acceptance).map((criterion) => `${app}/${criterion}`)));
  for (const [index, acceptance] of plan.verification.acceptance.entries()) {
    if (!remaining.delete(`${acceptance.blueprint_app}/${acceptance.criterion}`)) errors.push(`/verification/acceptance/${index}: unknown or repeated blueprint acceptance reference.`);
  }
  if (remaining.size) errors.push('/verification/acceptance: every blueprint acceptance criterion must be covered exactly once.');
  return errors;
}
