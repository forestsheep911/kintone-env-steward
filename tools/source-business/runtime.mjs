import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { acquireProcessLock } from './process-lock.mjs';
import { canonical, digest, requireBusiness } from './pure.mjs';
import { loadBinding, verifyBinding } from './binding.mjs';
import { validateInput, auditApp } from './model.mjs';
import { decodeRecord, readRole } from './native.mjs';
import { createTransport } from './transport.mjs';
import { domainPath } from './registry.mjs';
import { checkedFile, readJson, durable, secureDirectory, newRun, existingRun, exclusive, releaseOwned } from './store.mjs';
import { saveArtifact, readArtifact, observationDigest } from './evidence.mjs';
import { semanticIdentity, decisionFor, expectedReceipt, commitRequest, responseMapping, verifyEffects } from './transaction.mjs';
import { knownOperation, rememberVerified, verifiedFiles } from './history.mjs';

const same = (left, right) => canonical(left) === canonical(right);
const iso = (now) => new Date(now()).toISOString();
const code = (error) => typeof error?.code === 'string' && /^[a-z0-9-]+$/.test(error.code) ? error.code : 'local-operation-failed';
const fresh = (value, now) => { const age = now() - Date.parse(value); requireBusiness(Number.isFinite(age) && age >= 0 && age <= 900000, 'preview-expired-or-future'); };
function implementationDigest(systemId) {
  const names = ['runtime', 'binding', 'model', 'pure', 'store', 'native', 'transport', 'registry', 'transaction', 'evidence', 'history', 'blueprint', 'process-lock'].map((name) => `./${name}.mjs`);
  names.push('./process-lock.py');
  names.push('../source-business.mjs', '../subsystem-configuration.mjs', '../subsystem-deployment.mjs', '../deploy-subsystems-development.mjs', '../strict-json.mjs', '../../package-lock.json');
  const plugin = '../../plugins/kintone-env-steward/skills/kintone-env-steward/';
  names.push(...['readonly-runtime', 'yaml-lite', 'validate-environments'].map((name) => `${plugin}scripts/${name}.mjs`));
  names.push(...['subsystem-catalog', 'source-business-blueprint', 'source-business-input', 'source-business-evidence'].map((name) => `${plugin}references/${name}.schema.json`));
  return digest([...names.map((name) => ({ name, sha: digest(readFileSync(new URL(name, import.meta.url))) })), { name: `domain/${systemId}`, sha: digest(readFileSync(domainPath(systemId))) }]);
}
function stateDirectories(path) {
  const root = secureDirectory(path);
  for (const name of ['claims', 'history']) secureDirectory(join(root, name));
  return root;
}
function attachInput(loaded, path) {
  const full = checkedFile(loaded.workspace, path), bytes = readFileSync(full), input = readJson(full);
  requireBusiness(bytes.equals(readFileSync(full)), 'input-changed-during-load');
  validateInput(input, loaded.model); loaded.sourcePaths.input = full; loaded.sourceHashes[full] = digest(bytes); return input;
}
async function actor(client, username) {
  const response = await client('users', { codes: [username] });
  requireBusiness(Array.isArray(response.users) && response.users.length === 1 && response.users[0].code === username && response.users[0].valid === true, 'runtime-identity-unverified');
  return username;
}
export async function readAudit(client, loaded, key) {
  requireBusiness(key === 'guard' || /^[a-f0-9]{64}$/.test(key), 'invalid-audit-key');
  const app = auditApp(), appId = loaded.scope.apps.find((entry) => entry.id === app.id).app_id;
  const response = await client('records', { app: appId, query: `record_key = "${key}" limit 2`, fields: [...app.fields.map((field) => field.code), '$id', '$revision'], totalCount: true });
  requireBusiness(response && same(Object.keys(response).sort(), ['records', 'totalCount']) && Array.isArray(response.records) && ['0', '1'].includes(response.totalCount) && response.records.length === Number(response.totalCount), 'audit-query-incomplete-or-ambiguous');
  if (!response.records.length) return null;
  const entity = decodeRecord(app, response.records[0]);
  requireBusiness(entity.record.record_key === key && entity.record.scope_json === canonical(loaded.scope) && entity.record.entry_kind === (key === 'guard' ? 'guard' : 'operation'), 'audit-scope-mismatch');
  return entity;
}
export async function readSnapshot(client, loaded, now = Date.now) {
  const guard = await readAudit(client, loaded, 'guard'), roles = {}, manifests = [];
  for (const app of loaded.model.apps) {
    const appId = loaded.scope.apps.find((entry) => entry.id === app.id).app_id, result = await readRole(client, app, appId);
    roles[app.id] = result.entities; manifests.push(result.manifest);
  }
  const finalGuard = await readAudit(client, loaded, 'guard');
  requireBusiness(same(guard, finalGuard), 'guard-changed-during-read');
  requireBusiness(guard || Object.values(roles).every((records) => records.length === 0), 'unguarded-existing-data');
  return { captured_at: iso(now), guard, roles, manifests };
}
function rollbackResponse(response, count) {
  if (!response || !same(Object.keys(response), ['results']) || !Array.isArray(response.results) || response.results.length !== count) return false;
  let errors = 0;
  for (const result of response.results) {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return false;
    if (!Object.keys(result).length) continue;
    if (typeof result.code !== 'string' || typeof result.message !== 'string' || !Object.keys(result).every((key) => ['code', 'message', 'id', 'errors'].includes(key))) return false;
    errors++;
  }
  return errors === 1;
}
export function createSourceBusinessRunner(dependencies = {}) {
  const now = dependencies.now ?? Date.now, env = dependencies.env ?? process.env;
  const bindingLoader = dependencies.loadBinding ?? loadBinding, bindingVerifier = dependencies.verifyBinding ?? verifyBinding;
  const implementation = dependencies.implementationDigest ?? implementationDigest;
  const hostStateRoot = dependencies.stateRoot ?? join(homedir(), '.local', 'share', 'kintone-env-steward', 'source-business');
  const timestamp = () => iso(now);
  const argsFor = (target, paths) => ({ ...target, blueprintPath: paths.blueprint, configurationRun: paths.configuration_run });
  async function session(loaded, run, mode, beforeWrite, work) {
    const stateRoot = stateDirectories(hostStateRoot), lock = await acquireProcessLock(join(stateRoot, 'process.lock'));
    try {
      const trace = secureDirectory(join(run, 'observations', `${mode}-${randomBytes(6).toString('hex')}`)); let sequence = 0;
      const native = createTransport({ origin: loaded.scope.origin, username: loaded.authentication.username, password: loaded.authentication.password, stateRoot, ...(dependencies.clock ? { clock: dependencies.clock } : {}), ...(dependencies.fetch ? { fetcher: dependencies.fetch } : {}), beforeWrite: async () => { lock.assertHeld(); await beforeWrite(); lock.assertHeld(); } });
      const client = async (endpoint, body) => {
        lock.assertHeld();
        const response = await native(endpoint, body);
        if (endpoint === 'bulk') return response;
        const projected = endpoint === 'users' ? { users: Array.isArray(response.users) ? response.users.map((user) => ({ code: user.code, valid: user.valid })) : [] } : response;
        saveArtifact(trace, `read-${String(++sequence).padStart(4, '0')}.json`, { schema_version: '0.1', kind: 'source-business-read', created_at: timestamp(), endpoint, request_body: body, response: projected, projection: endpoint === 'users' ? 'identity-code-valid-only' : 'complete-response' });
        return response;
      };
      return await work({ client, stateRoot });
    } finally { await lock.release(); }
  }
  function unavailable(run, error, scope = undefined, identity = undefined) {
    const value = { schema_version: '0.1', kind: 'source-business-unavailable', created_at: timestamp(), ...(scope ? { scope } : {}), ...(identity ? { semantic_sha: identity.semantic_sha, operation_key: identity.operation_key } : {}), reason: code(error), operation_status: 'refused-no-write', current_state_status: 'unverified' };
    saveArtifact(run, `unavailable-${randomBytes(6).toString('hex')}.json`, value);
    return { kind: 'refused', reason: value.reason, run, operationStatus: value.operation_status, currentStateStatus: value.current_state_status };
  }
  async function historical(loaded, stateRoot, client, identity, run) {
    const receipt = await readAudit(client, loaded, identity.operation_key);
    if (receipt) requireBusiness(receipt.record.semantic_sha === identity.semantic_sha, 'operation-semantic-conflict');
    const original = knownOperation(loaded, stateRoot, identity, receipt);
    if (!original) return null;
    const current = await readSnapshot(client, loaded, now), status = observationDigest(current) === observationDigest(original.verification.after) ? 'unchanged' : 'changed';
    saveArtifact(run, `history-check-${randomBytes(6).toString('hex')}.json`, { schema_version: '0.1', kind: 'source-business-history-check', created_at: timestamp(), scope: loaded.scope, semantic_sha: identity.semantic_sha, operation_key: identity.operation_key, original_run: original.run, original_verification_sha: digest(original.verification), after: current, receipt, operation_status: 'committed', current_state_status: status });
    return { kind: 'already-applied', operationStatus: 'committed', currentStateStatus: status, originalRun: original.run, run };
  }
  async function preview(target, sources, output) {
    let run, loaded, identity;
    try {
      loaded = await bindingLoader({ ...target, blueprintPath: sources.blueprint, configurationRun: sources.configuration_run }, { env });
      const input = attachInput(loaded, sources.input); identity = semanticIdentity(loaded.scope, input); run = newRun(loaded.workspace, output);
      return await session(loaded, run, 'preview', async () => { requireBusiness(false, 'preview-cannot-write'); }, async ({ client, stateRoot }) => {
        const actorCode = await actor(client, loaded.authentication.username), configuration = await bindingVerifier(client, loaded);
        const prior = await historical(loaded, stateRoot, client, identity, run); if (prior) return prior;
        requireBusiness(!existsSync(join(stateRoot, 'claims', `${identity.scope_sha}.json`)), 'aggregate-outcome-unresolved');
        const before = await readSnapshot(client, loaded, now);
        requireBusiness(input.kind === 'source-business-preparation' || before.guard, 'dataset-not-prepared');
        const plan = decisionFor(loaded.domain, input, before);
        if (plan.kind === 'refused') {
          const after = await readSnapshot(client, loaded, now), unchanged = observationDigest(before) === observationDigest(after);
          saveArtifact(run, 'refusal.json', { schema_version: '0.1', kind: 'source-business-refusal', created_at: timestamp(), scope: loaded.scope, semantic_sha: identity.semantic_sha, operation_key: identity.operation_key, before, after, operation_status: 'refused-no-write', current_state_status: unchanged ? 'unchanged' : 'changed', reason: plan.code });
          return { kind: 'refused-no-write', reason: plan.code, run, currentStateStatus: unchanged ? 'unchanged' : 'changed' };
        }
        const createdAt = timestamp(), implementationSha = implementation(loaded.model.id), receipt = expectedReceipt(loaded, identity, before, plan, createdAt, actorCode, implementationSha);
        const request = commitRequest(loaded.scope, loaded.model, before, plan, receipt);
        const doc = { schema_version: '0.1', kind: 'source-business-preview', created_at: createdAt, scope: loaded.scope, actor_code: actorCode, source_paths: loaded.sourcePaths, source_hashes: loaded.sourceHashes, implementation_sha: implementationSha, configuration_sha: configuration.fingerprint, ...identity, observation_sha: observationDigest(before), effects_sha: digest(plan.changes), before, plan, expected_receipt: receipt, request };
        const previewSha256 = saveArtifact(run, 'preview.json', doc);
        return { kind: 'previewed', run, previewSha256, changes: plan.changes.length, requests: request.requests.length, operationKey: identity.operation_key };
      });
    } catch (error) { if (run) return unavailable(run, error, loaded?.scope, identity); return { kind: 'refused', reason: code(error) }; }
  }
  function readRun(target, inputRun) {
    const workspace = realpathSync(target.workspace), run = existingRun(workspace, inputRun), preview = readArtifact(checkedFile(workspace, join(run, 'preview.json')), 'source-business-preview');
    return { workspace, run, preview };
  }
  async function execute(target, inputRun, expectedPreviewSha) {
    let run, preview, loaded, claim, claimPath, releaseClaim, writeMayHaveHappened = false, verificationSaved = false;
    try {
      ({ run, preview } = readRun(target, inputRun));
      requireBusiness(/^[a-f0-9]{64}$/.test(expectedPreviewSha) && digest(preview) === expectedPreviewSha, 'preview-digest-mismatch');
      loaded = await bindingLoader(argsFor(target, preview.source_paths), { write: true, env });
      requireBusiness(same(loaded.scope, preview.scope), 'scope-drift');
      const identity = semanticIdentity(loaded.scope, validateInput(preview.semantic.input, loaded.model));
      requireBusiness(same(identity.semantic, preview.semantic) && identity.semantic_sha === preview.semantic_sha && identity.operation_key === preview.operation_key && identity.scope_sha === preview.scope_sha, 'preview-semantic-mismatch');
      const beforeWrite = async () => {
        fresh(preview.created_at, now);
        const current = await bindingLoader(argsFor(target, preview.source_paths), { write: true, env }); attachInput(current, preview.source_paths.input);
        requireBusiness(same(current.sourceHashes, preview.source_hashes) && implementation(loaded.model.id) === preview.implementation_sha, 'source-drift-before-write');
        requireBusiness(current.authentication.username === loaded.authentication.username && current.authentication.password === loaded.authentication.password && same(readJson(claimPath), claim), 'authority-or-claim-drift');
        requireBusiness(digest(readArtifact(join(run, 'preview.json'), 'source-business-preview')) === expectedPreviewSha && readArtifact(join(run, 'intent.json'), 'source-business-intent').claim_sha === digest(claim), 'intent-drift-before-write');
      };
      return await session(loaded, run, 'execute', beforeWrite, async ({ client, stateRoot }) => {
        const replay = await historical(loaded, stateRoot, client, identity, run); if (replay) return replay;
        fresh(preview.created_at, now); attachInput(loaded, preview.source_paths.input);
        requireBusiness(same(loaded.sourceHashes, preview.source_hashes) && implementation(loaded.model.id) === preview.implementation_sha, 'preview-source-drift');
        requireBusiness(await actor(client, loaded.authentication.username) === preview.actor_code, 'operator-drift');
        const configuration = await bindingVerifier(client, loaded); requireBusiness(configuration.fingerprint === preview.configuration_sha, 'configuration-drift');
        claimPath = join(stateRoot, 'claims', `${identity.scope_sha}.json`);
        claim = { schema_version: '0.1', kind: 'source-business-claim', scope_sha: identity.scope_sha, operation_key: identity.operation_key, run, preview_sha: expectedPreviewSha, nonce: randomBytes(16).toString('hex') };
        releaseClaim = exclusive(claimPath, claim); durable(join(run, 'claim.json'), claim);
        const before = await readSnapshot(client, loaded, now);
        requireBusiness(observationDigest(before) === preview.observation_sha, 'observation-drift');
        const plan = decisionFor(loaded.domain, preview.semantic.input, before);
        requireBusiness(same(plan, preview.plan), 'decision-drift');
        const receipt = expectedReceipt(loaded, identity, before, plan, preview.created_at, preview.actor_code, preview.implementation_sha), request = commitRequest(loaded.scope, loaded.model, before, plan, receipt);
        requireBusiness(same(receipt, preview.expected_receipt) && same(request, preview.request), 'commit-plan-drift');
        const intent = { schema_version: '0.1', kind: 'source-business-intent', created_at: timestamp(), scope: loaded.scope, actor_code: preview.actor_code, preview_sha: expectedPreviewSha, semantic_sha: preview.semantic_sha, operation_key: preview.operation_key, observation_sha: preview.observation_sha, effects_sha: preview.effects_sha, claim_sha: digest(claim), request };
        const intentSha = saveArtifact(run, 'intent.json', intent); let response, responseSha = null;
        try {
          writeMayHaveHappened = true; response = await client('bulk', request);
          responseSha = saveArtifact(run, 'response.json', { schema_version: '0.1', kind: 'source-business-response', created_at: timestamp(), preview_sha: expectedPreviewSha, response });
          requireBusiness(!rollbackResponse(response, request.requests.length), 'terminal-bulk-rejection');
          const returned = responseMapping(response, request, loaded.scope, before), after = await readSnapshot(client, loaded, now), actualReceipt = await readAudit(client, loaded, preview.operation_key);
          verifyEffects(loaded.scope, loaded.model, before, after, plan, receipt, actualReceipt, returned);
          saveArtifact(run, 'verification.json', { schema_version: '0.1', kind: 'source-business-verification', created_at: timestamp(), scope: loaded.scope, preview_sha: expectedPreviewSha, intent_sha: intentSha, response_sha: responseSha, semantic_sha: preview.semantic_sha, operation_key: preview.operation_key, effects_sha: preview.effects_sha, after, receipt: actualReceipt, operation_status: 'committed', current_state_status: 'unchanged', reconciled: false });
          verificationSaved = true;
          rememberVerified(loaded.workspace, stateRoot, run, loaded.model); releaseClaim(); releaseClaim = undefined; writeMayHaveHappened = false;
          return { kind: 'business-action-verified', run, operationStatus: 'committed', currentStateStatus: 'unchanged', operationKey: preview.operation_key };
        } catch (error) {
          if (error.sent === false) writeMayHaveHappened = false;
          const terminal = error.code === 'terminal-bulk-rejection' || error.code === 'http-failure' && [400, 401, 403, 404, 409, 422].includes(error.httpStatus);
          if (terminal) {
            const after = await readSnapshot(client, loaded, now), existing = await readAudit(client, loaded, preview.operation_key);
            if (!existing && observationDigest(after) === observationDigest(before)) {
              saveArtifact(run, 'refusal.json', { schema_version: '0.1', kind: 'source-business-refusal', created_at: timestamp(), scope: loaded.scope, semantic_sha: preview.semantic_sha, operation_key: preview.operation_key, before, after, operation_status: 'refused-no-write', current_state_status: 'unchanged', reason: 'server-rejected-and-rollback-verified' });
              releaseClaim(); releaseClaim = undefined; writeMayHaveHappened = false;
              return { kind: 'refused-no-write', reason: 'server-rejected-and-rollback-verified', run, currentStateStatus: 'unchanged' };
            }
          }
          throw error;
        }
      });
    } catch (error) {
      if (verificationSaved) {
        try {
          const original = verifiedFiles(loaded.workspace, run, loaded.model);
          if (digest(original.preview) === expectedPreviewSha) return { kind: 'business-action-verified', run, operationStatus: 'committed', currentStateStatus: 'unchanged', localStateWarning: 'local-finalization-failed', reason: code(error) };
        } catch {}
      }
      if (releaseClaim && !writeMayHaveHappened) { releaseClaim(); releaseClaim = undefined; }
      if (!run) return { kind: 'refused', reason: code(error) };
      if (writeMayHaveHappened) {
        saveArtifact(run, `stop-${randomBytes(6).toString('hex')}.json`, { schema_version: '0.1', kind: 'source-business-stop', created_at: timestamp(), preview_sha: digest(preview), operation_status: 'unresolved', reason: code(error) });
        return { kind: 'outcome-unknown', run, reason: code(error), operationStatus: 'unresolved' };
      }
      return unavailable(run, error, loaded?.scope);
    }
  }
  async function inspect(target, inputRun, output, reconcile) {
    let run, preview, loaded, inspectionRun;
    try {
      ({ run, preview } = readRun(target, inputRun)); loaded = await bindingLoader(argsFor(target, preview.source_paths), { env });
      requireBusiness(same(loaded.scope, preview.scope), 'scope-drift');
      inspectionRun = newRun(loaded.workspace, output);
      return await session(loaded, inspectionRun, reconcile ? 'reconcile' : 'verify', async () => { requireBusiness(false, 'read-only-inspection'); }, async ({ client, stateRoot }) => {
        await actor(client, loaded.authentication.username); await bindingVerifier(client, loaded);
        const identity = semanticIdentity(loaded.scope, validateInput(preview.semantic.input, loaded.model));
        if (!reconcile) {
          const result = await historical(loaded, stateRoot, client, identity, inspectionRun); requireBusiness(result, 'no-verified-operation'); return { ...result, kind: 'historical-action-verified' };
        }
        const intent = readArtifact(checkedFile(loaded.workspace, join(run, 'intent.json')), 'source-business-intent'), claim = readJson(checkedFile(loaded.workspace, join(run, 'claim.json')));
        requireBusiness(intent.preview_sha === digest(preview) && intent.claim_sha === digest(claim) && same(intent.request, preview.request) && same(intent.scope, preview.scope) && claim.scope_sha === identity.scope_sha && claim.operation_key === identity.operation_key && claim.run === run, 'reconciliation-intent-mismatch');
        const after = await readSnapshot(client, loaded, now), receipt = await readAudit(client, loaded, identity.operation_key);
        requireBusiness(receipt, 'outcome-still-unresolved');
        let returned = null, responseSha = null;
        if (existsSync(join(run, 'response.json'))) {
          const response = readArtifact(checkedFile(loaded.workspace, join(run, 'response.json')), 'source-business-response'); requireBusiness(response.preview_sha === digest(preview), 'reconciliation-response-mismatch');
          responseSha = digest(response); returned = responseMapping(response.response, preview.request, preview.scope, preview.before);
        }
        verifyEffects(loaded.scope, loaded.model, preview.before, after, preview.plan, preview.expected_receipt, receipt, returned);
        if (!existsSync(join(run, 'verification.json'))) saveArtifact(run, 'verification.json', { schema_version: '0.1', kind: 'source-business-verification', created_at: timestamp(), scope: loaded.scope, preview_sha: digest(preview), intent_sha: digest(intent), response_sha: responseSha, semantic_sha: preview.semantic_sha, operation_key: identity.operation_key, effects_sha: preview.effects_sha, after, receipt, operation_status: 'committed', current_state_status: 'unchanged', reconciled: true });
        const original = rememberVerified(loaded.workspace, stateRoot, run, loaded.model);
        const path = join(stateRoot, 'claims', `${identity.scope_sha}.json`); requireBusiness(existsSync(path), 'reconciliation-claim-missing'); releaseOwned(path, claim);
        saveArtifact(inspectionRun, 'reconciliation.json', { schema_version: '0.1', kind: 'source-business-history-check', created_at: timestamp(), scope: loaded.scope, semantic_sha: identity.semantic_sha, operation_key: identity.operation_key, original_run: run, original_verification_sha: digest(original.verification), after, receipt, operation_status: 'committed', current_state_status: 'unchanged' });
        return { kind: 'reconciled-committed', run: inspectionRun, originalRun: run, operationStatus: 'committed', currentStateStatus: 'unchanged' };
      });
    } catch (error) {
      if (inspectionRun && reconcile) {
        saveArtifact(inspectionRun, 'reconciliation-stop.json', { schema_version: '0.1', kind: 'source-business-stop', created_at: timestamp(), preview_sha: digest(preview), original_run: run, operation_status: 'unresolved', reason: code(error) });
        return { kind: 'outcome-unknown', run: inspectionRun, originalRun: run, operationStatus: 'unresolved', reason: code(error) };
      }
      if (inspectionRun) return unavailable(inspectionRun, error, loaded?.scope);
      return { kind: 'refused', reason: code(error) };
    }
  }
  return { preview, execute, verify: (target, run, output) => inspect(target, run, output, false), reconcile: (target, run, output) => inspect(target, run, output, true) };
}
