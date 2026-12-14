import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonical, digest, requireBusiness } from './pure.mjs';
import { checkedFile, readJson, durable, existingRun } from './store.mjs';
import { readArtifact, observationDigest } from './evidence.mjs';
import { responseMapping, verifyEffects, semanticIdentity } from './transaction.mjs';
import { validateInput } from './model.mjs';

const same = (left, right) => canonical(left) === canonical(right);
export function operationFile(stateRoot, operationKey) { requireBusiness(/^[a-f0-9]{64}$/.test(operationKey), 'invalid-operation-key'); return join(stateRoot, 'history', `${operationKey}.json`); }
export function verifiedFiles(workspace, run, model) {
  run = existingRun(workspace, run);
  const preview = readArtifact(checkedFile(workspace, join(run, 'preview.json')), 'source-business-preview');
  const intent = readArtifact(checkedFile(workspace, join(run, 'intent.json')), 'source-business-intent');
  const verification = readArtifact(checkedFile(workspace, join(run, 'verification.json')), 'source-business-verification');
  validateInput(preview.semantic.input, model);
  const semantic = semanticIdentity(preview.scope, preview.semantic.input);
  requireBusiness(semantic.scope_sha === preview.scope_sha && semantic.semantic_sha === preview.semantic_sha && semantic.operation_key === preview.operation_key && same(semantic.semantic, preview.semantic), 'historical-semantic-mismatch');
  requireBusiness(intent.preview_sha === digest(preview) && verification.preview_sha === digest(preview) && verification.intent_sha === digest(intent), 'historical-evidence-chain-mismatch');
  requireBusiness(same(intent.request, preview.request) && intent.semantic_sha === preview.semantic_sha && intent.effects_sha === preview.effects_sha && intent.observation_sha === preview.observation_sha && intent.actor_code === preview.actor_code && intent.operation_key === preview.operation_key && same(intent.scope, preview.scope) && same(verification.scope, preview.scope), 'historical-intent-mismatch');
  requireBusiness(verification.semantic_sha === preview.semantic_sha && verification.operation_key === preview.operation_key && verification.effects_sha === digest(preview.plan.changes) && preview.effects_sha === verification.effects_sha && preview.observation_sha === observationDigest(preview.before), 'historical-effect-mismatch');
  const blueprintPath = checkedFile(workspace, preview.source_paths.blueprint), blueprint = readJson(blueprintPath);
  requireBusiness(digest(readFileSync(blueprintPath)) === preview.source_hashes[blueprintPath] && same(blueprint.model, model), 'historical-model-mismatch');
  const receipt = preview.expected_receipt;
  requireBusiness(receipt.semantic_sha === preview.semantic_sha && receipt.blueprint_sha === preview.source_hashes[blueprintPath] && receipt.implementation_sha === preview.implementation_sha && receipt.prestate_sha === preview.observation_sha && receipt.effects_sha === preview.effects_sha && receipt.semantic_json === canonical(preview.semantic) && receipt.effects_json === canonical(preview.plan.changes) && receipt.scope_json === canonical(preview.scope), 'historical-receipt-binding-mismatch');
  let response = null, returned = null;
  if (verification.response_sha !== null) {
    response = readArtifact(checkedFile(workspace, join(run, 'response.json')), 'source-business-response');
    requireBusiness(digest(response) === verification.response_sha && response.preview_sha === digest(preview), 'historical-response-mismatch');
    returned = responseMapping(response.response, preview.request, preview.scope, preview.before);
  } else requireBusiness(verification.reconciled === true, 'missing-original-response');
  verifyEffects(preview.scope, model, preview.before, verification.after, preview.plan, receipt, verification.receipt, returned);
  return { run, preview, intent, response, verification };
}
export function rememberVerified(workspace, stateRoot, run, model) {
  const original = verifiedFiles(workspace, run, model), { preview, intent, response, verification } = original;
  const pointer = { schema_version: '0.1', kind: 'source-business-history', workspace, scope_sha: digest(preview.scope), operation_key: preview.operation_key, semantic_sha: preview.semantic_sha, run: original.run, preview_sha: digest(preview), intent_sha: digest(intent), response_sha: response ? digest(response) : null, verification_sha: digest(verification) };
  const path = operationFile(stateRoot, pointer.operation_key);
  if (existsSync(path)) requireBusiness(same(readJson(checkedFile(stateRoot, path)), pointer), 'historical-pointer-conflict');
  else durable(path, pointer);
  return original;
}
export function knownOperation(loaded, stateRoot, identity, currentReceipt) {
  const path = operationFile(stateRoot, identity.operation_key);
  if (!existsSync(path)) { requireBusiness(!currentReceipt, 'receipt-without-verified-history'); return null; }
  const pointer = readJson(checkedFile(stateRoot, path));
  requireBusiness(pointer.workspace === loaded.workspace, 'historical-workspace-mismatch');
  requireBusiness(pointer.schema_version === '0.1' && pointer.kind === 'source-business-history' && pointer.scope_sha === identity.scope_sha && pointer.operation_key === identity.operation_key && pointer.semantic_sha === identity.semantic_sha, 'operation-semantic-conflict');
  requireBusiness(currentReceipt, 'historical-receipt-missing');
  const original = verifiedFiles(loaded.workspace, pointer.run, loaded.model), { preview, intent, response, verification } = original;
  requireBusiness(pointer.preview_sha === digest(preview) && pointer.intent_sha === digest(intent) && pointer.response_sha === (response ? digest(response) : null) && pointer.verification_sha === digest(verification), 'historical-pointer-digest-mismatch');
  requireBusiness(same(preview.semantic, identity.semantic) && same(preview.scope, loaded.scope) && same(currentReceipt, verification.receipt), 'historical-receipt-mismatch');
  return original;
}
