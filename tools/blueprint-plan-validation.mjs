import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { schemaDiagnostics } from './strict-json.mjs';
import { validateBlueprintV02 } from './blueprint-v02-validation.mjs';

const ajv = new Ajv2020({ strict: true, allErrors: true });
const schemas = new Map(['blueprint', 'blueprint-v0.2', 'change-plan'].map((name) => [name, ajv.compile(JSON.parse(readFileSync(new URL(`../plugins/kintone-env-steward/skills/kintone-env-steward/references/${name}.schema.json`, import.meta.url), 'utf8')))]));
const optionalConfigurations = [
  ['views', 'apply_views'],
  ['reports', 'apply_reports'],
  ['reminders', 'apply_reminders'],
];
const corePhases = ['create_app', 'add_fields', 'apply_layout'];
const phases = [...corePhases, ...optionalConfigurations.map(([, phase]) => phase), 'deploy_app'];

export function blueprintSha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function validateBlueprint(blueprint) {
  const validate = schemas.get(blueprint?.schema_version === '0.2' ? 'blueprint-v0.2' : 'blueprint');
  if (!validate(blueprint)) return schemaDiagnostics(validate.errors, { apps: 1, fields: 1, acceptance: 1, keys: 1, references: 1, targets: 1 });
  if (blueprint.schema_version === '0.2') return validateBlueprintV02(blueprint);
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

function validTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().replace('.000Z', 'Z') === value;
}

export function validateChangePlan(plan, blueprint, blueprintBytes) {
  const errors = validateBlueprint(blueprint).map((error) => `Blueprint ${error}`);
  if (plan?.schema_version === '0.1') return [...errors, '/schema_version: plan v0.1 requires manual migration to v0.2 with Space/thread binding, system manifest, and capacity evidence or absent status.'];
  const validate = schemas.get('change-plan');
  if (!validate(plan)) errors.push(...schemaDiagnostics(validate.errors));
  if (errors.length) return errors;

  if (plan.blueprint.blueprint_id !== blueprint.blueprint_id) errors.push('/blueprint/blueprint_id: supplied blueprint identity mismatch.');
  if (plan.blueprint.sha256 !== blueprintSha256(blueprintBytes)) errors.push('/blueprint/sha256: supplied blueprint byte digest mismatch.');
  if (!canonicalHttpsOrigin(plan.target.environment_origin)) errors.push('/target/environment_origin: canonical HTTPS origin required.');
  for (const name of ['space_id', 'thread_id']) {
    if (!Number.isSafeInteger(Number(plan.target.creation_location[name]))) errors.push(`/target/creation_location/${name}: safe positive integer identity required.`);
  }
  if (plan.baseline.status === 'referenced') {
    if (plan.baseline.environment_origin !== plan.target.environment_origin) errors.push('/baseline/environment_origin: target origin mismatch.');
    if (plan.baseline.provenance !== plan.provenance) errors.push('/baseline/provenance: plan provenance mismatch.');
    if (!validTimestamp(plan.baseline.captured_at)) errors.push('/baseline/captured_at: valid UTC calendar timestamp required.');
  }
  if (plan.capacity.status === 'provided') {
    if (plan.capacity.environment_origin !== plan.target.environment_origin) errors.push('/capacity/environment_origin: target origin mismatch.');
    if (plan.capacity.provenance !== plan.provenance) errors.push('/capacity/provenance: plan provenance mismatch.');
    if (!validTimestamp(plan.capacity.captured_at)) errors.push('/capacity/captured_at: valid UTC calendar timestamp required.');
    const additions = plan.steps.filter((step) => step.action === 'create_app').length;
    if (plan.capacity.usage.app_count > Number.MAX_SAFE_INTEGER - additions) errors.push('/capacity/usage/app_count: projected App count must remain a safe integer.');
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
  const apps = Object.values(blueprint.apps);
  for (const [appIndex, appPhases] of [...owners.values()].entries()) {
    const settings = [];
    for (const [property, phase] of optionalConfigurations) {
      if (apps[appIndex][property]) settings.push(phase);
      else if (appPhases.get(phase).length) errors.push(`/apps/[${appIndex}]: ${phase} requires a matching blueprint configuration.`);
    }
    // Settings phases are mutually independent; each depends on the layout and gates deployment.
    const phaseGroups = [...corePhases.map((phase) => [phase]), ...(settings.length ? [settings] : []), ['deploy_app']];
    let priorIds = [];
    for (const group of phaseGroups) {
      const groupIds = [];
      for (const phase of group) {
        const matches = appPhases.get(phase);
        if (matches.length !== 1) {
          errors.push(`/apps/[${appIndex}]: exactly one ${phase} step required.`);
          continue;
        }
        const [{ id, ancestors, index }] = matches;
        if (priorIds.some((prior) => !ancestors.has(prior))) errors.push(`/steps/${index}/depends_on: same App prior phase must be a dependency ancestor.`);
        groupIds.push(id);
      }
      priorIds = groupIds;
    }
  }

  const manifestApps = new Set();
  const manifestProducers = new Set();
  for (const [index, member] of plan.system.apps.entries()) {
    const prefix = `/system/apps/${index}`;
    if (!owners.has(member.blueprint_app)) errors.push(`${prefix}/blueprint_app: unknown blueprint App reference.`);
    if (manifestApps.has(member.blueprint_app)) errors.push(`${prefix}/blueprint_app: duplicate manifest App.`);
    if (manifestProducers.has(member.created_by)) errors.push(`${prefix}/created_by: duplicate manifest producer.`);
    manifestApps.add(member.blueprint_app);
    manifestProducers.add(member.created_by);
    const producer = steps.get(member.created_by);
    if (!producer || producer.step.action !== 'create_app' || producer.owner !== member.blueprint_app) errors.push(`${prefix}/created_by: producer must create this exact blueprint App.`);
  }
  if ([...owners.keys()].some((app) => !manifestApps.has(app))) errors.push('/system/apps: every blueprint App must be represented exactly once.');
  if (plan.steps.some((step) => step.action === 'create_app' && !manifestProducers.has(step.id))) errors.push('/system/apps: every create_app producer must be represented exactly once.');

  const remaining = new Set(Object.entries(blueprint.apps).flatMap(([app, value]) => Object.keys(value.acceptance).map((criterion) => `${app}/${criterion}`)));
  for (const [index, acceptance] of plan.verification.acceptance.entries()) {
    if (!remaining.delete(`${acceptance.blueprint_app}/${acceptance.criterion}`)) errors.push(`/verification/acceptance/${index}: unknown or repeated blueprint acceptance reference.`);
  }
  if (remaining.size) errors.push('/verification/acceptance: every blueprint acceptance criterion must be covered exactly once.');
  return errors;
}

export function assessPlanCapacity(plan, blueprint, blueprintBytes, review = null) {
  const errors = validateChangePlan(plan, blueprint, blueprintBytes);
  if (review !== null && (typeof review !== 'object' || Array.isArray(review)
    || Object.keys(review).some((key) => !['as_of', 'max_age_seconds'].includes(key))
    || !validTimestamp(review.as_of) || !Number.isSafeInteger(review.max_age_seconds) || review.max_age_seconds < 0)) {
    errors.push('/review: strict UTC as_of and nonnegative safe integer max_age_seconds required.');
  }
  if (errors.length) return { errors, capacity: null };

  const capacity = {
    status: 'unknown',
    required_app_additions: plan.steps.filter((step) => step.action === 'create_app').length,
    required_space_additions: 0,
    projected_app_count: null,
    remaining_app_headroom: null,
    reason: 'capacity-evidence-absent',
    as_of: review?.as_of ?? null,
    max_age_seconds: review?.max_age_seconds ?? null,
    execution_readiness: 'not-assessed',
  };
  const evidence = plan.capacity;
  if (evidence.status === 'absent') return { errors, capacity };
  if (evidence.coverage !== 'complete') capacity.reason = 'capacity-coverage-partial';
  else if (review === null) capacity.reason = 'capacity-review-missing';
  else {
    const age = (Date.parse(review.as_of) - Date.parse(evidence.captured_at)) / 1000;
    if (age < 0) capacity.reason = 'capacity-observation-future';
    else if (age > review.max_age_seconds) capacity.reason = 'capacity-observation-expired';
    else {
      capacity.projected_app_count = evidence.usage.app_count + capacity.required_app_additions;
      capacity.remaining_app_headroom = evidence.quota.app_limit - capacity.projected_app_count;
      capacity.status = capacity.remaining_app_headroom >= 0 ? 'sufficient' : 'insufficient';
      capacity.reason = capacity.status === 'sufficient' ? 'within-declared-app-count-quota' : 'exceeds-declared-app-count-quota';
    }
  }
  return { errors, capacity };
}
