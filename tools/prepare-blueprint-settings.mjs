import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import Ajv2020 from 'ajv/dist/2020.js';
import { blueprintSha256, validateChangePlan } from './blueprint-plan-validation.mjs';
import { compareBlueprintReadback } from './compare-blueprint-readback.mjs';
import { compileBlueprintConfiguration } from './compile-blueprint-form.mjs';
import { parseStrictJson, schemaDiagnostics } from './strict-json.mjs';

const settings = new Map([
  ['apply_views', 'views'],
  ['apply_reports', 'reports'],
  ['apply_reminders', 'reminders'],
]);
const schemaUrl = new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/blueprint-draft-readback.schema.json', import.meta.url);
const validateReadback = new Ajv2020({ strict: true, allErrors: true }).compile(
  JSON.parse(readFileSync(schemaUrl, 'utf8')),
);

function refuse(message) {
  console.error(message);
  return 1;
}

function main(args) {
  const usage = 'Usage: node tools/prepare-blueprint-settings.mjs <plan.json> <blueprint.json> <step-id> <draft-readback.json>';
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage);
    return 0;
  }
  if (args.length !== 4 || args.some((arg) => arg.startsWith('-'))) {
    console.error(usage);
    return 2;
  }
  const [planPath, blueprintPath, stepId, readbackPath] = args;
  let sources;
  try {
    sources = [planPath, blueprintPath, readbackPath].map((path) => readFileSync(path));
  } catch {
    console.error('Unable to read local inputs.');
    return 2;
  }
  const entries = sources.map(parseStrictJson);
  const parseErrors = entries.flatMap(({ errors }) => errors);
  if (parseErrors.length) return refuse(parseErrors.join('\n'));

  const [{ value: plan }, { value: blueprint }, { value: readback }] = entries;
  const errors = validateChangePlan(plan, blueprint, sources[1]);
  if (errors.length) return refuse(errors.join('\n'));
  if (plan.schema_version !== '0.2') return refuse('A scoped change plan v0.2 is required.');
  if (!validateReadback(readback)) return refuse(schemaDiagnostics(validateReadback.errors).join('\n'));

  const step = plan.steps.find(({ id }) => id === stepId);
  const section = settings.get(step?.action);
  if (!section) return refuse('The selected step must apply native lists, reports or reminders.');
  const creation = plan.steps.find(({ id }) => id === step.target.created_by);
  const planDigest = blueprintSha256(sources[0]);
  const capturedAt = new Date(readback.captured_at);
  if (!Number.isFinite(capturedAt.getTime()) || capturedAt.toISOString() !== readback.captured_at.replace('Z', '.000Z')) {
    return refuse('The readback capture timestamp is invalid.');
  }
  if (readback.plan_sha256 !== planDigest || readback.origin !== plan.target.environment_origin) {
    return refuse('The readback plan or environment binding does not match.');
  }
  if (readback.space.id !== plan.target.creation_location.space_id ||
      readback.app.space_id !== readback.space.id ||
      readback.creation.step_id !== creation.id || readback.creation.app_id !== readback.app.id) {
    return refuse('The readback App, Space or creation step binding does not match.');
  }

  const appEndpoint = section === 'reminders' ? 'app/notifications/reminder' : 'app/' + section;
  const current = readback.draft[appEndpoint];
  if (!current) return refuse('Readback of the current draft collection is required.');
  const revisions = new Set(Object.values(readback.draft).map(({ revision }) => revision));
  const app = Number(readback.app.id);
  const revision = Number(current.revision);
  if (revisions.size !== 1 || !Number.isSafeInteger(app) || !Number.isSafeInteger(revision)) {
    return refuse('The App and draft responses must use valid IDs and one common revision.');
  }

  const compiled = compileBlueprintConfiguration(blueprint.apps[creation.blueprint_app], blueprint.schema_version);
  const { properties, layout } = compiled;
  const comparison = compareBlueprintReadback({ properties, layout }, readback.draft);
  if (!comparison.matches) return refuse('The draft form must match the blueprint before preparing this step.');
  const targetSettings = compiled[section];
  const body = { app, revision };
  if (section === 'reminders') {
    const { notifications, timezone } = current;
    if (notifications.length && !isDeepStrictEqual({ notifications, timezone }, targetSettings)) {
      return refuse('Replacing the reminder collection would change existing draft rules or their time zone.');
    }
    Object.assign(body, targetSettings);
  } else {
    for (const [name, existing] of Object.entries(current[section])) {
      if (!Object.hasOwn(targetSettings, name)) {
        return refuse('Replacing the named collection would remove an existing draft setting.');
      }
      if (existing?.name !== name || typeof existing.id !== 'string' || !/^[1-9][0-9]*$/.test(existing.id)) {
        return refuse('The current draft collection contains an invalid setting or ID.');
      }
      if (section === 'views' && existing.type !== 'LIST') {
        return refuse('The current view uses a type outside the native list plan.');
      }
    }
    body[section] = targetSettings;
  }

  const preview = {
    schema_version: '0.1',
    status: 'request_preview',
    origin: readback.origin,
    space_id: readback.space.id,
    app_id: readback.app.id,
    blueprint_app: creation.blueprint_app,
    step_id: step.id,
    readback_captured_at: readback.captured_at,
    plan_sha256: planDigest,
    blueprint_sha256: plan.blueprint.sha256,
    readback_sha256: blueprintSha256(sources[2]),
    request: {
      method: 'PUT',
      path: '/k/v1/preview/' + appEndpoint + '.json',
      body,
    },
  };
  console.log(JSON.stringify(preview, null, 2));
  return 0;
}

process.exitCode = main(process.argv.slice(2));
