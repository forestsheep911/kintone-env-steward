import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, properties, required });
const s = { type: 'string', minLength: 1 };
const hash = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const id = { type: 'string', pattern: '^[1-9][0-9]*$' };
const revision = { type: 'string', pattern: '^(0|[1-9][0-9]*)$' };
const timestamp = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{3})?Z$' };
const count = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const ref = (name) => ({ $ref: `#/$defs/${name}` });
const array = (items) => ({ type: 'array', items });
const phases = ['create_app', 'add_fields', 'apply_layout', 'deploy_app'];
const target = obj({ environment_id: s, origin: s, space_id: id, thread_id: id, system_id: s, credential_ref: obj({ method: { const: 'password' }, usernameEnv: s, passwordEnv: s }) });
const binding = obj({ role: s, blueprint_app: s, app_id: id, revision, name: s, phase: { enum: [...phases, 'verified'] } });
const space = obj({ id, defaultThread: id, isGuest: { const: false }, name: s, isPrivate: { type: 'boolean' }, createApp: { enum: ['EVERYONE', 'ADMIN'] } });
const outcome = obj({ schema_version: { const: '0.1' }, kind: { const: 'inventory-deployment-outcome' }, status: { enum: ['started', 'stopped', 'configuration-verified'] }, preview_sha256: hash, target, apps: array(binding), business_execution: { const: 'NOT IMPLEMENTED' }, outcome_unknown: { type: 'boolean' }, reason: s });
const eventBase = { schema_version: { const: '0.1' }, seq: { type: 'integer', minimum: 1 }, timestamp, target };
const event = (kind, fields) => obj({ ...eventBase, event: { const: kind }, ...fields });
export const inventoryDeploymentSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'https://kintone-env-steward.invalid/schemas/inventory-deployment/0.2',
  oneOf: [ref('capacity'), ref('preview'), ref('outcome'), ref('event'), ref('draftEvidence'), ref('recoveryPreview'), ref('continuationPreview')],
  $defs: {
    httpError: obj({ schema_version: { const: '0.1' }, status: { type: 'integer', minimum: 100, maximum: 599 }, code: { anyOf: [{ type: 'string', pattern: '^(CB|GAIA)_[A-Z]{2}[0-9]{2}$' }, { type: 'null' }] }, field_paths: { type: 'array', maxItems: 100, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 1024 } }, body_status: { enum: ['parsed', 'invalid-json', 'too-large', 'unavailable'] } }),
    capacity: obj({ schema_version: { const: '0.1' }, kind: { const: 'inventory-license-capacity' }, origin: s, captured_at: timestamp, app_limit: count, app_count: count, coverage: { const: 'complete-including-undeployed' }, source_url: s }),
    preview: obj({ schema_version: { const: '0.1' }, kind: { const: 'inventory-development-preview' }, created_at: timestamp, run_label: { type: 'string', pattern: '^[a-f0-9]{12}$' }, target, space,
      sources: obj({ blueprint: hash, operations: hash, plan: hash, capacityEvidence: hash, baseline: { anyOf: [hash, { type: 'null' }] } }),
      compiler: obj({ version: { const: 'inventory-deployer/0.1' }, native_profile: s, implementation_sha256: hash }), configuration_sha256: hash,
      apps: { type: 'array', minItems: 6, maxItems: 6, items: obj({ role: s, blueprint_app: s, name: s }) },
      actions: array(obj({ step: s, action: { enum: phases }, blueprint_app: s, app: s, revision: s })),
      limits: obj({ freshness_seconds: { const: 900 }, interval_ms: { const: 1000 }, timeout_ms: { const: 30000 }, response_bytes: { const: 2097152 }, poll_count: { const: 60 }, poll_interval_ms: { const: 5000 } }),
      request_estimate: obj({ execution_minimum: count, execution_maximum: count, writes: count, preview_reads: { const: 1 } }),
      recovery: { const: 'stop-and-preserve-no-resume' }, business_execution: { const: 'NOT IMPLEMENTED' } }),
    outcome,
    event: { oneOf: [event('run-started', { preview_sha256: hash, configuration_sha256: hash }),
      event('write-intent', { step: s, method: { enum: ['POST', 'PUT'] }, endpoint: { enum: ['create', 'addFields', 'putLayout', 'deploy'] }, request_sha256: hash }),
      event('write-result', { step: s, binding, response_sha256: hash }),
      event('read-observed', { app_id: id, stage: { enum: ['initial', 'deployed'] }, evidence_sha256: hash }),
      event('read-verified', { binding, evidence_sha256: hash }),
      event('stopped', { reason: s, outcome_unknown: { type: 'boolean' } }),
      event('configuration-verified', { manifest_sha256: hash })] },
  },
};
const legacyOutcome = inventoryDeploymentSchema.$defs.outcome;
const currentOutcome = structuredClone(legacyOutcome);
currentOutcome.properties.schema_version = { const: '0.2' };
currentOutcome.properties.http_error = ref('httpError');
inventoryDeploymentSchema.$defs.outcome = { oneOf: [legacyOutcome, currentOutcome] };
const currentEvents = structuredClone(inventoryDeploymentSchema.$defs.event.oneOf);
for (const variant of currentEvents) {
  variant.properties.schema_version = { const: '0.2' };
  if (variant.properties.event.const === 'stopped') variant.properties.http_error = ref('httpError');
}
inventoryDeploymentSchema.$defs.event.oneOf.push(...currentEvents);
const previewProperties = inventoryDeploymentSchema.$defs.preview.properties;
inventoryDeploymentSchema.$defs.draftEvidence = obj({
  schema_version: { const: '0.1' }, kind: { const: 'inventory-draft-browser-evidence' },
  origin: s, captured_at: timestamp, source_url: s, source_kind: { const: 'browser-observation' },
  app_id: id, name: s, space_id: id, status: { const: 'draft' },
});
inventoryDeploymentSchema.$defs.recoveryPreview = obj({
  ...previewProperties, kind: { const: 'inventory-development-recovery-preview' },
  original: obj({ directory: s, plan_path: s, capacity_path: s, hashes: obj(Object.fromEntries(['preview', 'configuration', 'manifest', 'preview_observation', 'scope_lock', 'plan', 'capacity', 'journal', 'initial_products', 'deployed_products', 'initial_purchase_orders', 'stopped_readback'].map((name) => [name, hash]))) }),
  draft_evidence: obj({ path: s, sha256: hash }),
  observations_sha256: hash, source_upgrade_sha256: hash,
  reused_apps: { type: 'array', minItems: 2, maxItems: 2, items: binding },
  request_estimate: obj({ execution_minimum: count, execution_maximum: count, writes: { const: 19 }, preview_reads: { const: 7 } }),
  recovery: { const: 'one-use-proven-stopped-prefix' },
});
inventoryDeploymentSchema.$defs.continuationPreview = obj({
  ...previewProperties, kind: { const: 'inventory-development-continuation-preview' },
  predecessor: obj({ directory: s, plan_path: s, capacity_path: s, hashes: obj(Object.fromEntries(['preview', 'configuration', 'manifest', 'observations', 'source_upgrade', 'plan', 'capacity', 'draft_evidence', 'journal', 'purchase_native', 'recovery_claim'].map((name) => [name, hash]))) }),
  observations_sha256: hash,
  reused_apps: { type: 'array', minItems: 2, maxItems: 2, items: binding },
  actions: { ...previewProperties.actions, minItems: 16, maxItems: 16 },
  request_estimate: obj({ execution_minimum: count, execution_maximum: count, writes: { const: 16 }, preview_reads: { const: 7 } }),
  recovery: { const: 'one-use-published-purchase-prefix' },
});
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) writeFileSync(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/inventory-deployment.schema.json', import.meta.url), `${JSON.stringify(inventoryDeploymentSchema, null, 2)}\n`);
