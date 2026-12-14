import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import { loadBinding } from '../source-business/binding.mjs';
import { readSnapshot, readAudit } from '../source-business/runtime.mjs';
import { createTransport } from '../source-business/transport.mjs';
import { acquireProcessLock } from '../source-business/process-lock.mjs';
import { canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { observationDigest } from '../source-business/evidence.mjs';
import { expectedReceipt, verifyEffects } from '../source-business/transaction.mjs';
import { checkedFile, readJson, durable, secureDirectory, newRun, existingRun, exclusive, releaseOwned } from '../source-business/store.mjs';
import { loadEvolution, verifyEvolution } from './binding.mjs';
import { createReadonlyTransport } from './readonly-transport.mjs';
import { implementationDigest } from './source.mjs';
import { verifyLineage, readVerifiedProof, legacyCommand, verifyLegacyRefusal } from './history.mjs';
import * as oldContract from '../rfq-entry/contract.mjs';
import { classifyRefusal } from './refusal-contract.mjs';
import { createSuccessorRefusalRunner } from './refusal.mjs';
import { protocol, operationKey, readCommand, authorizeCommand, validateReceipt, nativeCommitRequest, nativeResponseMapping, verifyCommandResult } from './contract.mjs';

const same = (a, b) => canonical(a) === canonical(b);
const reason = (error) => typeof error?.code === 'string' && /^[a-z0-9-]+$/.test(error.code) ? error.code : 'local-operation-failed';
const fresh = (date, now) => { const age = now() - Date.parse(date); requireBusiness(Number.isFinite(age) && age >= 0 && age <= 900000, 'preview-expired-or-future'); };
const references = '../../plugins/kintone-env-steward/skills/kintone-env-steward/references/';
const evidenceSchema = JSON.parse(readFileSync(new URL(`${references}rfq-collaboration-v3-evidence.schema.json`, import.meta.url)));
const validateEvidence = new Ajv2020({ strict: true, allErrors: true }).compile(evidenceSchema);
const checkEvidence = (value) => { requireBusiness(validateEvidence(value), 'invalid-native-evidence'); return value; };
function readEvidence(path, event) {
  const value = checkEvidence(readJson(path));
  requireBusiness(value.event === event && Number.isFinite(Date.parse(value.created_at)), 'invalid-native-evidence');
  return value;
}
function createBusinessRunner(dependencies = {}) {
  const now = dependencies.now ?? Date.now, env = dependencies.env ?? process.env, implementation = dependencies.implementationDigest ?? implementationDigest;
  const evolutionLoader = dependencies.loadEvolution ?? loadEvolution, entryVerifier = dependencies.verifyEvolution ?? verifyEvolution;
  const hostRoot = dependencies.stateRoot ?? join(homedir(), '.local', 'share', 'kintone-env-steward', 'source-business');
  const timestamp = () => new Date(now()).toISOString();
  function save(run, name, event, data) { const value = { schema_version: '0.3', kind: 'rfq-collaboration-v3-evidence', event, created_at: timestamp(), data }; durable(join(run, name), checkEvidence(value)); return digest(value); }
  async function load(target, sources, write = false) { return evolutionLoader(target, sources, { write, env }); }
  async function session(loaded, run, beforeWrite, work) {
    const stateRoot = secureDirectory(hostRoot);
    for (const name of ['claims', 'native-history']) secureDirectory(join(stateRoot, name));
    const lock = await acquireProcessLock(join(stateRoot, 'process.lock'));
    try {
      const trace = secureDirectory(join(run, `reads-${randomBytes(5).toString('hex')}`)); let sequence = 0;
      const native = createTransport({ origin: loaded.scope.origin, username: loaded.authentication.username, password: loaded.authentication.password, stateRoot, ...(dependencies.clock ? { clock: dependencies.clock } : {}), ...(dependencies.fetch ? { fetcher: dependencies.fetch } : {}), beforeWrite: async () => { lock.assertHeld(); await beforeWrite(); lock.assertHeld(); } });
      const readonly = createReadonlyTransport({ origin: loaded.scope.origin, username: loaded.authentication.username, password: loaded.authentication.password, stateRoot, appId: loaded.evolution.binding.inbox_app_id, ...(dependencies.clock ? { clock: dependencies.clock } : {}), ...(dependencies.fetch ? { fetcher: dependencies.fetch } : {}), beforeWrite: () => lock.assertHeld() });
      const client = async (endpoint, body) => {
        lock.assertHeld(); const result = await native(endpoint, body);
        if (endpoint !== 'bulk') save(trace, `${++sequence}.json`, 'read', { endpoint, body, response: endpoint === 'users' ? { users: result.users?.map((u) => ({ code: u.code, valid: u.valid })) ?? [] } : result });
        return result;
      };
      client.readonly = readonly;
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
    const receipt = expectedReceipt(loaded, p.identity, p.before, p.plan, evidence.created_at, loaded.authentication.username, p.implementation_sha);
    requireBusiness(same(receipt, p.receipt) && same(nativeCommitRequest(loaded, entry, p.before, p.plan, receipt, p.identity, p.command_before), p.request), 'native-preview-commit-mismatch');
    return p;
  }
  function remember(stateRoot, loaded, run) {
    const preview = readEvidence(join(run, 'preview.json'), 'preview'), verification = readEvidence(join(run, 'verification.json'), 'verification');
    const pointer = { workspace: loaded.workspace, run, preview_sha: digest(preview), verification_sha: digest(verification) };
    const path = join(stateRoot, 'native-history', `${preview.data.identity.operation_key}.json`);
    if (existsSync(path)) requireBusiness(same(readJson(path), pointer), 'native-history-conflict'); else durable(path, pointer);
  }
  async function replay(client, loaded, entry, stateRoot, command, run) {
    const key=operationKey(loaded.scope,command.app_id,command.record_id),oldKey=oldContract.operationKey(loaded.scope,command.app_id,command.record_id);
    const receipt=await readAudit(client,loaded,key),oldReceipt=await readAudit(client,loaded,oldKey);
    requireBusiness(!(receipt&&oldReceipt),'cross-protocol-duplicate');
    if(!receipt&&!oldReceipt){
      if(command.revision==='1')return null;
      if(command.result.result_link.startsWith('rfq-entry-refusal/0.1:') || command.result.result_link==='rfq-amendment-refusal/0.3:stale-version')return {kind:'route-refusal',run};
      requireBusiness(false,'command-result-without-proof');
    }
    const legacy=Boolean(oldReceipt),selected=oldReceipt??receipt,operation=legacy?oldKey:key;
    const pointerPath=join(stateRoot,'native-history',`${operation}.json`);requireBusiness(existsSync(pointerPath),'native-history-missing-reconcile-required');
    const proof=readVerifiedProof(loaded,entry,stateRoot,readJson(pointerPath).run,legacy);
    requireBusiness(same(selected,proof.v.receipt),'native-history-receipt-drift');
    (legacy?oldContract: {verifyCommandResult}).verifyCommandResult(loaded,proof.p.identity,proof.p.command_before,legacy?legacyCommand(command):command);
    const after=await readSnapshot(client,loaded,now);await (dependencies.verifyLineage??verifyLineage)(client,loaded,entry,stateRoot,after);
    const status=observationDigest(after)===observationDigest(proof.v.after)?'unchanged':'changed';
    return {kind:'already-applied',run,originalRun:proof.run,operationStatus:'committed',currentStateStatus:status,operationKey:operation};
  }
  async function preview(target, sources, output) {
    let run;
    try {
      requireBusiness(same(Object.keys(sources).sort(), ['binding', 'commandRecordId'].sort()), 'native-sources-membership');
      const { loaded, entry } = await load(target, sources); run = newRun(loaded.workspace, output);
      return await session(loaded, run, async () => requireBusiness(false, 'preview-cannot-write'), async ({ client, stateRoot }) => {
        const configuration = await entryVerifier(client, entry, loaded, client.readonly), command = await readCommand(client, entry, sources.commandRecordId);
        const prior = await replay(client, loaded, entry, stateRoot, command, run); if (prior) return prior;
        requireBusiness(!existsSync(join(stateRoot, 'claims', `${digest(loaded.scope)}.json`)), 'aggregate-outcome-unresolved');
        const before = await readSnapshot(client, loaded, now), lineage = await (dependencies.verifyLineage ?? verifyLineage)(client,loaded,entry,stateRoot,before);
        if (classifyRefusal(command,before)) return {kind:'route-refusal',run};
        const { identity, plan } = await authorizeCommand(client, loaded, entry, command, before, lineage);
        const implementationSha = implementation(), createdAt = timestamp(), receipt = expectedReceipt(loaded, identity, before, plan, createdAt, loaded.authentication.username, implementationSha), request = nativeCommitRequest(loaded, entry, before, plan, receipt, identity, command);
        const document = { schema_version: '0.3', kind: 'rfq-collaboration-v3-evidence', event: 'preview', created_at: createdAt, data: { protocol, scope: loaded.scope, source_paths: loaded.sourcePaths, source_hashes: loaded.sourceHashes, implementation_sha: implementationSha, configuration_sha: configuration.fingerprint, identity, command_before: command, before, plan, receipt, request } };
        durable(join(run, 'preview.json'), checkEvidence(document));
        return { kind: 'previewed', purpose: 'business', run, previewSha256: digest(document), changes: plan.changes.length, requests: request.requests.length, operationKey: identity.operation_key };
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
      return await session(loaded, run, beforeWrite, async ({ client, stateRoot }) => {
        const configuration = await entryVerifier(client, entry, loaded, client.readonly), command = await readCommand(client, entry, p.command_before.record_id);
        const prior = await replay(client, loaded, entry, stateRoot, command, run); if (prior) return prior;
        fresh(previewDocument.created_at, now);
        requireBusiness(same(loaded.sourceHashes, p.source_hashes) && implementation() === p.implementation_sha, 'preview-source-drift');
        requireBusiness(configuration.fingerprint === p.configuration_sha, 'configuration-drift');
        requireBusiness(same(command, p.command_before), 'command-drift');
        claimPath = join(stateRoot, 'claims', `${digest(loaded.scope)}.json`);
        claim = { schema_version: '0.3', kind: 'rfq-collaboration-v3-claim', scope_sha: digest(loaded.scope), operation_key: p.identity.operation_key, run, preview_sha: expectedSha, nonce: randomBytes(16).toString('hex') };
        releaseClaim = exclusive(claimPath, claim); durable(join(run, 'claim.json'), claim);
        const before = await readSnapshot(client, loaded, now);
        requireBusiness(observationDigest(before) === observationDigest(p.before), 'observation-drift');
        const lineage = await (dependencies.verifyLineage ?? verifyLineage)(client,loaded,entry,stateRoot,before);
        const authorized = await authorizeCommand(client, loaded, entry, command, before, lineage);
        requireBusiness(same(authorized.identity, p.identity) && same(authorized.plan, p.plan), 'native-decision-drift');
        requireBusiness(same(await readCommand(client, entry, command.record_id), command), 'command-drift-before-write');
        const intentSha = save(run, 'intent.json', 'intent', { preview_sha: expectedSha, claim_sha: digest(claim), request: p.request });
        try {
          sent = true; const response = await client('bulk', p.request);
          save(run, 'response.json', 'response', { preview_sha: expectedSha, response });
          const returned = nativeResponseMapping(response, p.request, loaded, before, command);
          const after = await readSnapshot(client, loaded, now), receipt = await readAudit(client, loaded, p.identity.operation_key), commandAfter = await readCommand(client, entry, command.record_id);
          verifyEffects(loaded.scope, loaded.model, before, after, p.plan, p.receipt, receipt, returned); verifyCommandResult(loaded, p.identity, command, commandAfter);
          save(run, 'verification.json', 'verification', { preview_sha: expectedSha, intent_sha: intentSha, after, receipt, command_after: commandAfter, operation_status: 'committed', reconciled: false });
          remember(stateRoot, loaded, run); releaseClaim(); releaseClaim = undefined; sent = false;
          return { kind: 'business-action-verified', run, operationStatus: 'committed', currentStateStatus: 'unchanged', operationKey: p.identity.operation_key };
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
      return await session(loaded, inspectionRun, async () => requireBusiness(false, 'reconcile-cannot-write'), async ({ client, stateRoot }) => {
        await entryVerifier(client, entry, loaded, client.readonly);
        requireBusiness(same(loaded.sourceHashes, p.source_hashes), 'reconciliation-source-drift');
        const intent = readEvidence(checkedFile(loaded.workspace, join(run, 'intent.json')), 'intent'), claim = readJson(checkedFile(loaded.workspace, join(run, 'claim.json')));
        requireBusiness(intent.data.preview_sha === digest(original.preview) && intent.data.claim_sha === digest(claim) && same(intent.data.request, p.request) && claim.scope_sha === digest(loaded.scope) && claim.operation_key === p.identity.operation_key && claim.run === run, 'reconciliation-intent-mismatch');
        const claimPath = join(stateRoot, 'claims', `${digest(loaded.scope)}.json`);
        requireBusiness(existsSync(claimPath) && same(readJson(claimPath), claim), 'reconciliation-claim-mismatch');
        const after = await readSnapshot(client, loaded, now), receipt = await readAudit(client, loaded, p.identity.operation_key), command = await readCommand(client, entry, p.command_before.record_id);
        requireBusiness(receipt, 'outcome-still-unresolved'); validateReceipt(loaded, entry, receipt, command);
        verifyEffects(loaded.scope, loaded.model, p.before, after, p.plan, p.receipt, receipt); verifyCommandResult(loaded, p.identity, p.command_before, command);
        if (!existsSync(join(run, 'verification.json'))) save(run, 'verification.json', 'verification', { preview_sha: digest(original.preview), intent_sha: digest(intent), after, receipt, command_after: command, operation_status: 'committed', reconciled: true });
        remember(stateRoot, loaded, run); releaseOwned(claimPath, claim);
        save(inspectionRun, 'reconciliation.json', 'history', { original_run: run, operation_key: p.identity.operation_key, receipt, command_after: command, after, current_state_status: 'unchanged' });
        return { kind: 'reconciled-committed', run: inspectionRun, originalRun: run, operationStatus: 'committed', currentStateStatus: 'unchanged' };
      });
    } catch (error) {
      if (inspectionRun) save(inspectionRun, 'stop.json', 'stop', { original_run: run, reason: reason(error), operation_status: 'unresolved' });
      return { kind: 'outcome-unknown', ...(inspectionRun ? { run: inspectionRun } : {}), originalRun: run, reason: reason(error), operationStatus: 'unresolved' };
    }
  }
  return { preview, execute, reconcile };
}

export function createCollaborationRunner(dependencies = {}) {
  const business=createBusinessRunner(dependencies), refusal=createSuccessorRefusalRunner(dependencies);
  const preview=async(target,sources,output)=>{const result=await business.preview(target,sources,output);return result.kind==='route-refusal'?refusal.preview(target,sources,join(output,'refusal')):result;};
  const refusalRun=(target,path)=>readJson(checkedFile(target.workspace,join(existingRun(target.workspace,path),'preview.json'))).kind==='rfq-collaboration-v3-refusal-evidence';
  return {preview,execute:(target,path,sha)=>refusalRun(target,path)?refusal.execute(target,path,sha):business.execute(target,path,sha),reconcile:(target,path,out)=>refusalRun(target,path)?refusal.reconcile(target,path,out):business.reconcile(target,path,out),history:async(target,sources,out)=>{const result=await preview(target,sources,out);return ['already-applied','already-published'].includes(result.kind)?result:{kind:'refused',reason:'historical-proof-required',run:result.run};}};
}
