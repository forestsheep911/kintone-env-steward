import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import { loadBinding } from '../source-business/binding.mjs';
import { readSnapshot, readAudit } from '../source-business/runtime.mjs';
import { createReadonlyTransport } from '../rfq-collaboration-v3/readonly-transport.mjs';
import { createTransport } from '../source-business/transport.mjs';
import { acquireProcessLock } from '../source-business/process-lock.mjs';
import { canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { observationDigest } from '../source-business/evidence.mjs';
import { expectedReceipt, verifyEffects } from '../source-business/transaction.mjs';
import { checkedFile, readJson, durable, secureDirectory, newRun, existingRun, exclusive, releaseOwned } from '../source-business/store.mjs';
import { loadEntryBinding, verifyEntryBinding } from './binding.mjs';
import { protocol, operationKey, readCommand, authorizeCommand, validateReceipt, nativeCommitRequest, nativeResponseMapping, verifyCommandResult, refusalMessages } from './contract.mjs';

const same = (a, b) => canonical(a) === canonical(b);
const reason = (error) => typeof error?.code === 'string' && /^[a-z0-9-]+$/.test(error.code) ? error.code : 'local-operation-failed';
const resultStatus = (plan) => plan.kind === 'request-refused' ? 'refusal-published' : 'committed';
function receiptFor(loaded, identity, before, plan, at, implementationSha) {
  return plan.kind === 'request-refused' ? null : expectedReceipt(loaded, identity, before, plan, at, loaded.authentication.username, implementationSha);
}
function verifyOutcome(loaded, p, after, receipt, commandAfter, returned) {
  if (p.plan.kind === 'request-refused') {
    requireBusiness(receipt === null && observationDigest(after) === observationDigest(p.before), 'formula-refusal-business-drift');
  } else {
    verifyEffects(loaded.scope, loaded.model, p.before, after, p.plan, p.receipt, receipt, returned);
  }
  verifyCommandResult(loaded, p.identity, p.command_before, commandAfter, p.plan.code);
}
const fresh = (date, now) => { const age = now() - Date.parse(date); requireBusiness(Number.isFinite(age) && age >= 0 && age <= 900000, 'preview-expired-or-future'); };
const references = '../../plugins/kintone-env-steward/skills/kintone-env-steward/references/';
const evidenceSchema = JSON.parse(readFileSync(new URL(`${references}formula-entry-evidence.schema.json`, import.meta.url)));
const validateEvidence = new Ajv2020({ strict: true, allErrors: true }).compile(evidenceSchema);
const checkEvidence = (value) => { requireBusiness(validateEvidence(value), 'invalid-native-evidence'); return value; };
function implementationDigest() {
  const names = ['./runtime.mjs', './contract.mjs', './binding.mjs', './configuration.mjs', '../formula-entry.mjs', '../rfq-collaboration-v3/readonly-transport.mjs', '../../customizations/formula-entry/entry.js', ...['runtime', 'binding', 'model', 'pure', 'store', 'native', 'transport', 'registry', 'transaction', 'evidence', 'history', 'blueprint', 'process-lock'].map((n) => `../source-business/${n}.mjs`), '../source-business/process-lock.py', '../source-business/domains/formula-balance.mjs', '../subsystem-configuration.mjs', '../subsystem-deployment.mjs', '../strict-json.mjs', '../../package-lock.json'];
  names.push(...['readonly-runtime', 'yaml-lite', 'validate-environments'].map((name) => `../../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/${name}.mjs`));
  names.push(...['formula-entry-evidence', 'source-business-blueprint', 'source-business-input', 'source-business-evidence', 'subsystem-catalog'].map((name) => `${references}${name}.schema.json`));
  return digest(names.map((name) => ({ name, sha: digest(readFileSync(new URL(name, import.meta.url))) })));
}
function readEvidence(path, event) {
  const value = checkEvidence(readJson(path));
  requireBusiness(value.event === event && Number.isFinite(Date.parse(value.created_at)), 'invalid-native-evidence');
  return value;
}
export function createFormulaEntryRunner(dependencies = {}) {
  const now = dependencies.now ?? Date.now, env = dependencies.env ?? process.env, implementation = dependencies.implementationDigest ?? implementationDigest;
  const bindingLoader = dependencies.loadBinding ?? loadBinding, entryLoader = dependencies.loadEntryBinding ?? loadEntryBinding, entryVerifier = dependencies.verifyEntryBinding ?? verifyEntryBinding;
  const hostRoot = dependencies.stateRoot ?? join(homedir(), '.local', 'share', 'kintone-env-steward', 'source-business');
  const timestamp = () => new Date(now()).toISOString();
  function save(run, name, event, data) { const value = { schema_version: '0.1', kind: 'formula-entry-evidence', event, created_at: timestamp(), data }; durable(join(run, name), checkEvidence(value)); return digest(value); }
  async function load(target, sources, write = false) {
    const loaded = await bindingLoader({ ...target, blueprintPath: sources.blueprint, configurationRun: sources.configuration_run }, { write, env });
    requireBusiness(loaded.model.id === 'formula_balance' && loaded.scope.system_id === 'formula_balance', 'formula-entry-system-required');
    const entry = await entryLoader(loaded, sources.entry_binding);
    loaded.sourcePaths = { ...loaded.sourcePaths, ...entry.sourcePaths };
    loaded.sourceHashes = { ...loaded.sourceHashes, ...entry.sourceHashes };
    return { loaded, entry };
  }
  async function session(loaded, entry, run, beforeWrite, work) {
    const stateRoot = secureDirectory(hostRoot);
    for (const name of ['claims', 'formula-native-history', 'formula-native-frozen']) secureDirectory(join(stateRoot, name));
    const lock = await acquireProcessLock(join(stateRoot, 'process.lock'));
    try {
      const trace = secureDirectory(join(run, `reads-${randomBytes(5).toString('hex')}`)); let sequence = 0;
      const native = createTransport({ origin: loaded.scope.origin, username: loaded.authentication.username, password: loaded.authentication.password, stateRoot, ...(dependencies.clock ? { clock: dependencies.clock } : {}), ...(dependencies.fetch ? { fetcher: dependencies.fetch } : {}), beforeWrite: async () => { lock.assertHeld(); await beforeWrite(); lock.assertHeld(); } });
      const settings = new Map([entry.binding.inbox_app_id, ...loaded.scope.apps.map(({ app_id }) => app_id)].map((appId) => [appId, createReadonlyTransport({ origin: loaded.scope.origin, username: loaded.authentication.username, password: loaded.authentication.password, stateRoot, appId, ...(dependencies.clock ? { clock: dependencies.clock } : {}), ...(dependencies.fetch ? { fetcher: dependencies.fetch } : {}), beforeWrite: () => lock.assertHeld() })]));
      const client = async (endpoint, body) => {
        lock.assertHeld(); const result = await (['customize', 'file'].includes(endpoint) ? settings.get(body.app ?? entry.binding.inbox_app_id) : native)(endpoint, body);
        if (endpoint !== 'bulk') save(trace, `${++sequence}.json`, 'read', { endpoint, body, response: endpoint === 'users' ? { users: result.users?.map((u) => ({ code: u.code, valid: u.valid })) ?? [] } : endpoint === 'file' ? { sha256: result.sha256, size: result.size } : result });
        return result;
      };
      return await work({ client, stateRoot });
    } finally { await lock.release(); }
  }
  function refused(run, error) {
    const code = reason(error);
    if (run) save(run, `refusal-${randomBytes(5).toString('hex')}.json`, 'refusal', { reason: code, operation_status: 'refused-no-write', current_state_status: 'unverified' });
    return { kind: 'refused', reason: code, ...(run ? { run } : {}), operationStatus: 'refused-no-write' };
  }
  function readRun(target, inputRun) {
    const workspace = realpathSync(target.workspace), run = existingRun(workspace, inputRun);
    return { run, preview: readEvidence(checkedFile(workspace, join(run, 'preview.json')), 'preview') };
  }
  function checkPreview(loaded, entry, evidence) {
    const p = evidence.data;
    requireBusiness(same(Object.keys(p).sort(), ['protocol', 'scope', 'source_paths', 'source_hashes', 'implementation_sha', 'configuration_sha', 'identity', 'command_before', 'before', 'plan', 'receipt', 'request'].sort()), 'native-preview-membership');
    requireBusiness(p.protocol === protocol && same(p.scope, loaded.scope) && p.identity.scope_sha === digest(loaded.scope) && p.identity.semantic_sha === digest(p.identity.semantic) && p.identity.operation_key === operationKey(loaded.scope, p.command_before.app_id, p.command_before.record_id) && p.command_before.app_id === entry.binding.inbox_app_id, 'native-preview-identity-mismatch');
    const receipt = receiptFor(loaded, p.identity, p.before, p.plan, evidence.created_at, p.implementation_sha);
    requireBusiness(same(receipt, p.receipt) && same(nativeCommitRequest(loaded, entry, p.before, p.plan, receipt, p.identity, p.command_before), p.request), 'native-preview-commit-mismatch');
    return p;
  }
  function frozenPath(stateRoot, scope, recordId) {
    return join(stateRoot, 'formula-native-frozen', `${digest({ scope, recordId })}.json`);
  }
  function remember(stateRoot, loaded, run) {
    const preview = readEvidence(join(run, 'preview.json'), 'preview'), verification = readEvidence(join(run, 'verification.json'), 'verification');
    const pointer = { workspace: loaded.workspace, run, preview_sha: digest(preview), verification_sha: digest(verification) };
    const path = join(stateRoot, 'formula-native-history', `${preview.data.identity.operation_key}.json`);
    if (existsSync(path)) requireBusiness(same(readJson(path), pointer), 'native-history-conflict'); else durable(path, pointer);
    const p = preview.data;
    if (p.plan.kind === 'planned' && p.command_before.payload.action === 'formula.freeze') {
      const owner = p.identity.semantic.authority.ownership;
      const frozen = frozenPath(stateRoot, loaded.scope, owner.formula_id);
      const reference = { commandId: p.command_before.record_id, operationKey: p.identity.operation_key };
      if (existsSync(frozen)) requireBusiness(same(readJson(frozen), reference), 'formula-frozen-history-conflict'); else durable(frozen, reference);
    }
  }
  async function replay(client, loaded, entry, stateRoot, command, run) {
    const key = operationKey(loaded.scope, command.app_id, command.record_id), receipt = await readAudit(client, loaded, key);
    const path = join(stateRoot, 'formula-native-history', `${key}.json`);
    if (!receipt && command.revision === '1') {
      requireBusiness(!existsSync(path), 'native-history-missing-result');
      return null;
    }
    if (receipt) {
      requireBusiness(receipt.record.implementation_sha === implementation(), 'native-history-implementation-mismatch');
      validateReceipt(loaded, entry, receipt, command);
    } else {
      requireBusiness(command.revision === '2' && Object.values(refusalMessages).includes(command.result.result_status) &&
        command.result.result_operation_key === key, 'native-history-missing-reconcile-required');
    }
    requireBusiness(existsSync(path), 'native-history-missing-reconcile-required');
    const pointer = readJson(path); requireBusiness(same(Object.keys(pointer).sort(), ['workspace', 'run', 'preview_sha', 'verification_sha'].sort()), 'native-history-pointer-invalid'); requireBusiness(pointer.workspace === loaded.workspace, 'native-history-workspace-mismatch');
    const original = existingRun(loaded.workspace, pointer.run), preview = readEvidence(checkedFile(loaded.workspace, join(original, 'preview.json')), 'preview');
    const p = checkPreview(loaded, entry, preview), intent = readEvidence(checkedFile(loaded.workspace, join(original, 'intent.json')), 'intent'), verification = readEvidence(checkedFile(loaded.workspace, join(original, 'verification.json')), 'verification');
    const claim = readJson(checkedFile(loaded.workspace, join(original, 'claim.json')));
    requireBusiness(same(Object.keys(claim).sort(), ['schema_version', 'kind', 'scope_sha', 'operation_key', 'run', 'preview_sha', 'nonce'].sort()) && claim.schema_version === '0.1' && claim.kind === 'formula-entry-claim' && claim.scope_sha === p.identity.scope_sha && claim.operation_key === key && claim.run === original && claim.preview_sha === pointer.preview_sha && intent.data.claim_sha === digest(claim), 'native-history-claim-mismatch');
    requireBusiness(digest(preview) === pointer.preview_sha && digest(verification) === pointer.verification_sha && intent.data.preview_sha === pointer.preview_sha && same(intent.data.request, p.request) && verification.data.preview_sha === pointer.preview_sha && verification.data.intent_sha === digest(intent) && verification.data.operation_status === resultStatus(p.plan) && same(verification.data.receipt, receipt), 'native-history-proof-mismatch');
    requireBusiness(same(p.source_hashes, loaded.sourceHashes) && p.implementation_sha === implementation(), 'native-history-source-drift');
    verifyCommandResult(loaded, p.identity, p.command_before, command, p.plan.code);
    let returned = null;
    if (!verification.data.reconciled) {
      const response = readEvidence(checkedFile(loaded.workspace, join(original, 'response.json')), 'response');
      requireBusiness(response.data.preview_sha === pointer.preview_sha, 'native-history-response-mismatch');
      returned = nativeResponseMapping(response.data.response, p.request, loaded, p.before, p.command_before);
    }
    verifyOutcome(loaded, p, verification.data.after, receipt, verification.data.command_after, returned);
    const after = await readSnapshot(client, loaded, now), status = observationDigest(after) === observationDigest(verification.data.after) ? 'unchanged' : 'changed';
    if (receipt) requireBusiness(after.guard && BigInt(after.guard.record.generation) >= BigInt(receipt.record.generation), 'native-history-guard-mismatch');
    save(run, `history-${randomBytes(5).toString('hex')}.json`, 'history', { original_run: original, operation_key: key, receipt, command_after: command, after, current_state_status: status });
    return { kind: 'already-applied', run, originalRun: original, operationStatus: resultStatus(p.plan), currentStateStatus: status, operationKey: key };
  }
  async function authorize(client, loaded, entry, stateRoot, run, command, before) {
    const authorized = await authorizeCommand(client, loaded, entry, command, before, { allowRefusal: true });
    if (command.payload.action === 'formula.freeze') {
      const owner = authorized.identity.semantic.authority.ownership;
      const draft = await readCommand(client, entry, owner.draft_request_id);
      const proof = await replay(client, loaded, entry, stateRoot, draft, run);
      requireBusiness(proof?.operationKey === owner.draft_operation_key, 'formula-draft-transaction-proof-required');
      const verification = readEvidence(checkedFile(loaded.workspace, join(proof.originalRun, 'verification.json')), 'verification');
      const created = verification.data.after.roles.formulas.filter(({ record }) => record.record_key === owner.formula_key);
      requireBusiness(created.length === 1 && created[0].id === owner.formula_id && created[0].revision === owner.formula_revision, 'formula-draft-created-identity-mismatch');
      if (authorized.plan.kind === 'request-refused') {
        const path = frozenPath(stateRoot, loaded.scope, owner.formula_id);
        requireBusiness(existsSync(path), 'formula-frozen-transaction-proof-required');
        const reference = readJson(path);
        const previous = await readCommand(client, entry, reference.commandId);
        const frozenProof = await replay(client, loaded, entry, stateRoot, previous, run);
        requireBusiness(frozenProof?.operationStatus === 'committed' && frozenProof.operationKey === reference.operationKey &&
          previous.creator_code === command.creator_code && previous.payload.action === 'formula.freeze' &&
          previous.payload.draft_request_id === owner.draft_request_id && previous.payload.formula_id === owner.formula_id &&
          previous.payload.formula_revision === owner.formula_revision, 'formula-frozen-transaction-proof-required');
        const frozen = readEvidence(checkedFile(loaded.workspace, join(frozenProof.originalRun, 'verification.json')), 'verification');
        const record = frozen.data.after.roles.formulas.find(({ id }) => id === owner.formula_id);
        const observed = before.roles.formulas.find(({ id }) => id === owner.formula_id);
        requireBusiness(record && observed && same(record, observed) && before.guard &&
          BigInt(before.guard.record.generation) >= BigInt(frozen.data.receipt.record.generation), 'formula-frozen-record-drift');
      }
    }
    return authorized;
  }
  async function preview(target, sources, output) {
    let run;
    try {
      requireBusiness(same(Object.keys(sources).sort(), ['blueprint', 'configuration_run', 'entry_binding', 'commandRecordId'].sort()), 'native-sources-membership');
      const { loaded, entry } = await load(target, sources); run = newRun(loaded.workspace, output);
      return await session(loaded, entry, run, async () => requireBusiness(false, 'preview-cannot-write'), async ({ client, stateRoot }) => {
        const configuration = await entryVerifier(client, client, loaded, entry), command = await readCommand(client, entry, sources.commandRecordId);
        const prior = await replay(client, loaded, entry, stateRoot, command, run); if (prior) return prior;
        requireBusiness(!existsSync(join(stateRoot, 'claims', `${digest(loaded.scope)}.json`)), 'aggregate-outcome-unresolved');
        const before = await readSnapshot(client, loaded, now);
        const { identity, plan } = await authorize(client, loaded, entry, stateRoot, run, command, before);
        const implementationSha = implementation(), createdAt = timestamp(), receipt = receiptFor(loaded, identity, before, plan, createdAt, implementationSha), request = nativeCommitRequest(loaded, entry, before, plan, receipt, identity, command);
        const document = { schema_version: '0.1', kind: 'formula-entry-evidence', event: 'preview', created_at: createdAt, data: { protocol, scope: loaded.scope, source_paths: loaded.sourcePaths, source_hashes: loaded.sourceHashes, implementation_sha: implementationSha, configuration_sha: configuration.fingerprint, identity, command_before: command, before, plan, receipt, request } };
        durable(join(run, 'preview.json'), checkEvidence(document));
        return { kind: 'previewed', ...(plan.code ? { refusal: plan.code } : {}), run, previewSha256: digest(document), changes: plan.changes.length, requests: request.requests.length, operationKey: identity.operation_key };
      });
    } catch (error) { return refused(run, error); }
  }
  async function execute(target, inputRun, expectedSha) {
    let run, previewDocument, p, claim, claimPath, releaseClaim, sent = false;
    try {
      ({ run, preview: previewDocument } = readRun(target, inputRun));
      requireBusiness(typeof expectedSha === 'string' && /^[a-f0-9]{64}$/.test(expectedSha) && digest(previewDocument) === expectedSha, 'preview-digest-mismatch');
      const { loaded, entry } = await load(target, previewDocument.data.source_paths, true); p = checkPreview(loaded, entry, previewDocument);
      const beforeWrite = async () => {
        fresh(previewDocument.created_at, now);
        const current = await load(target, p.source_paths, true);
        requireBusiness(same(current.loaded.sourceHashes, p.source_hashes) && implementation() === p.implementation_sha, 'source-drift-before-write');
        requireBusiness(current.loaded.authentication.username === loaded.authentication.username && current.loaded.authentication.password === loaded.authentication.password && same(readJson(claimPath), claim), 'authority-or-claim-drift');
        requireBusiness(digest(readEvidence(join(run, 'preview.json'), 'preview')) === expectedSha && readEvidence(join(run, 'intent.json'), 'intent').data.claim_sha === digest(claim), 'intent-drift-before-write');
      };
      return await session(loaded, entry, run, beforeWrite, async ({ client, stateRoot }) => {
        const configuration = await entryVerifier(client, client, loaded, entry), command = await readCommand(client, entry, p.command_before.record_id);
        const prior = await replay(client, loaded, entry, stateRoot, command, run); if (prior) return prior;
        fresh(previewDocument.created_at, now);
        requireBusiness(same(loaded.sourceHashes, p.source_hashes) && implementation() === p.implementation_sha, 'preview-source-drift');
        requireBusiness(configuration.fingerprint === p.configuration_sha, 'configuration-drift');
        requireBusiness(same(command, p.command_before), 'command-drift');
        claimPath = join(stateRoot, 'claims', `${digest(loaded.scope)}.json`);
        claim = { schema_version: '0.1', kind: 'formula-entry-claim', scope_sha: digest(loaded.scope), operation_key: p.identity.operation_key, run, preview_sha: expectedSha, nonce: randomBytes(16).toString('hex') };
        releaseClaim = exclusive(claimPath, claim); durable(join(run, 'claim.json'), claim);
        const before = await readSnapshot(client, loaded, now);
        requireBusiness(observationDigest(before) === observationDigest(p.before), 'observation-drift');
        const authorized = await authorize(client, loaded, entry, stateRoot, run, command, before);
        requireBusiness(same(authorized.identity, p.identity) && same(authorized.plan, p.plan), 'native-decision-drift');
        requireBusiness(same(await readCommand(client, entry, command.record_id), command), 'command-drift-before-write');
        const intentSha = save(run, 'intent.json', 'intent', { preview_sha: expectedSha, claim_sha: digest(claim), request: p.request });
        try {
          sent = true; const response = await client('bulk', p.request);
          save(run, 'response.json', 'response', { preview_sha: expectedSha, response });
          const returned = nativeResponseMapping(response, p.request, loaded, before, command);
          const after = await readSnapshot(client, loaded, now), receipt = await readAudit(client, loaded, p.identity.operation_key), commandAfter = await readCommand(client, entry, command.record_id);
          verifyOutcome(loaded, p, after, receipt, commandAfter, returned);
          save(run, 'verification.json', 'verification', { preview_sha: expectedSha, intent_sha: intentSha, after, receipt, command_after: commandAfter, operation_status: resultStatus(p.plan), reconciled: false });
          remember(stateRoot, loaded, run); releaseClaim(); releaseClaim = undefined; sent = false;
          return { kind: p.plan.kind === 'request-refused' ? 'business-refusal-verified' : 'business-action-verified', run, operationStatus: resultStatus(p.plan), currentStateStatus: 'unchanged', operationKey: p.identity.operation_key };
        } catch (error) {
          if (error.sent === false) sent = false;
          if (error.code === 'http-failure' && [400, 401, 403, 404, 409, 422].includes(error.httpStatus)) {
            const after = await readSnapshot(client, loaded, now), receipt = await readAudit(client, loaded, p.identity.operation_key), afterCommand = await readCommand(client, entry, command.record_id);
            if (!receipt && observationDigest(after) === observationDigest(before) && same(afterCommand, command)) {
              save(run, 'rollback.json', 'refusal', { reason: 'server-rejected-and-rollback-verified', before, after, command_before: command, command_after: afterCommand, operation_status: 'refused-no-write', current_state_status: 'unchanged' });
              releaseClaim(); releaseClaim = undefined; sent = false;
              return { kind: 'refused-no-write', run, reason: 'server-rejected-and-rollback-verified', operationStatus: 'refused-no-write', currentStateStatus: 'unchanged' };
            }
          }
          throw error;
        }
      });
    } catch (error) {
      if (releaseClaim && !sent) releaseClaim();
      if (sent) { save(run, `stop-${randomBytes(5).toString('hex')}.json`, 'stop', { preview_sha: digest(previewDocument), reason: reason(error), operation_status: 'unresolved' }); return { kind: 'outcome-unknown', run, reason: reason(error), operationStatus: 'unresolved' }; }
      return refused(run, error);
    }
  }
  async function reconcile(target, inputRun, output) {
    let run, inspectionRun;
    try {
      const original = readRun(target, inputRun); run = original.run;
      const { loaded, entry } = await load(target, original.preview.data.source_paths), p = checkPreview(loaded, entry, original.preview);
      inspectionRun = newRun(loaded.workspace, output);
      return await session(loaded, entry, inspectionRun, async () => requireBusiness(false, 'reconcile-cannot-write'), async ({ client, stateRoot }) => {
        await entryVerifier(client, client, loaded, entry);
        requireBusiness(same(loaded.sourceHashes, p.source_hashes) && implementation() === p.implementation_sha, 'reconciliation-source-drift');
        const intent = readEvidence(checkedFile(loaded.workspace, join(run, 'intent.json')), 'intent'), claim = readJson(checkedFile(loaded.workspace, join(run, 'claim.json')));
        requireBusiness(intent.data.preview_sha === digest(original.preview) && intent.data.claim_sha === digest(claim) && same(intent.data.request, p.request) && claim.scope_sha === digest(loaded.scope) && claim.operation_key === p.identity.operation_key && claim.run === run, 'reconciliation-intent-mismatch');
        const claimPath = join(stateRoot, 'claims', `${digest(loaded.scope)}.json`);
        requireBusiness(existsSync(claimPath) && same(readJson(claimPath), claim), 'reconciliation-claim-mismatch');
        const after = await readSnapshot(client, loaded, now), receipt = await readAudit(client, loaded, p.identity.operation_key), command = await readCommand(client, entry, p.command_before.record_id);
        if (p.plan.kind === 'planned') {
          requireBusiness(receipt, 'outcome-still-unresolved');
          validateReceipt(loaded, entry, receipt, command);
        }
        verifyOutcome(loaded, p, after, receipt, command);
        if (!existsSync(join(run, 'verification.json'))) save(run, 'verification.json', 'verification', { preview_sha: digest(original.preview), intent_sha: digest(intent), after, receipt, command_after: command, operation_status: resultStatus(p.plan), reconciled: true });
        remember(stateRoot, loaded, run); releaseOwned(claimPath, claim);
        save(inspectionRun, 'reconciliation.json', 'history', { original_run: run, operation_key: p.identity.operation_key, receipt, command_after: command, after, current_state_status: 'unchanged' });
        return { kind: p.plan.kind === 'request-refused' ? 'reconciled-refusal' : 'reconciled-committed', run: inspectionRun, originalRun: run, operationStatus: resultStatus(p.plan), currentStateStatus: 'unchanged' };
      });
    } catch (error) {
      if (inspectionRun) save(inspectionRun, 'stop.json', 'stop', { original_run: run, reason: reason(error), operation_status: 'unresolved' });
      return { kind: 'outcome-unknown', ...(inspectionRun ? { run: inspectionRun } : {}), originalRun: run, reason: reason(error), operationStatus: 'unresolved' };
    }
  }
  return { preview, execute, reconcile };
}
