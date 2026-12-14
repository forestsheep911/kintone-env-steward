import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { checkedFile, readJson, existingRun } from '../source-business/store.mjs';
import { canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { verifyBinding } from '../source-business/binding.mjs';
import { compareSubsystemFields, normalizeSubsystemLayout } from '../subsystem-configuration.mjs';
import { RFQ_ENTRY_CONFIGURATION, desiredPermissions } from './configuration.mjs';
const same = (a, b) => canonical(a) === canonical(b);
const root = new URL('../../plugins/kintone-env-steward/skills/kintone-env-steward/references/', import.meta.url);
const ajv = new Ajv2020({ strict: true, allErrors: true });
ajv.addFormat('date-time', { type: 'string', validate: (value) => Number.isFinite(Date.parse(value)) });
const validators = new Map();
export function validateEntryArtifact(name, value) {
  if (!validators.has(name)) validators.set(name, ajv.compile(JSON.parse(readFileSync(new URL(`rfq-entry-${name}.schema.json`, root)))));
  requireBusiness(validators.get(name)(value), `invalid-entry-${name}`); return value;
}
function checkReadback(raw, binding) {
  requireBusiness(raw?.metadata?.appId === binding.inbox_app_id && raw.metadata.name === RFQ_ENTRY_CONFIGURATION.name && raw.metadata.spaceId === binding.space_id && raw.metadata.threadId === binding.thread_id, 'entry-metadata-mismatch');
  const initial = raw.initial;
  requireBusiness(initial?.fields?.properties && Array.isArray(initial.layout?.layout), 'entry-native-defaults-missing');
  const system = Object.values(initial.fields.properties);
  requireBusiness(same(system.map((field) => field.type).sort(), ['RECORD_NUMBER','CREATOR','CREATED_TIME','MODIFIER','UPDATED_TIME','STATUS','STATUS_ASSIGNEE','CATEGORY'].sort()), 'entry-native-defaults-mismatch');
  requireBusiness(system.filter((field) => field.type === 'CREATOR').length === 1 && initial.fields.properties[binding.creator_field]?.type === 'CREATOR', 'entry-creator-field-mismatch');
  for (const [code, field] of Object.entries(initial.fields.properties)) {
    requireBusiness(code === field.code && !Object.hasOwn(RFQ_ENTRY_CONFIGURATION.properties, code) && Object.keys(field).every((key) => ['type','code','label','noLabel','enabled'].includes(key)), 'entry-native-defaults-mismatch');
    if (['STATUS','CATEGORY','STATUS_ASSIGNEE'].includes(field.type)) requireBusiness(field.enabled === false || field.type === 'STATUS_ASSIGNEE' && field.enabled === undefined, 'entry-native-defaults-mismatch');
  }
  requireBusiness(normalizeSubsystemLayout(initial.layout.layout).every((row) => row.type === 'ROW' && row.fields.every((field) => initial.fields.properties[field.code]?.type === field.type)), 'entry-native-defaults-mismatch');
  const current = raw.fields?.properties;
  requireBusiness(current && raw.fields.revision === raw.layout?.revision, 'entry-configuration-revision-mismatch');
  const declared = Object.fromEntries(Object.entries(current).filter(([code]) => !Object.hasOwn(initial.fields.properties, code)));
  requireBusiness(same(Object.fromEntries(Object.entries(current).filter(([code]) => Object.hasOwn(initial.fields.properties, code))), initial.fields.properties), 'entry-system-fields-drift');
  compareSubsystemFields(declared, RFQ_ENTRY_CONFIGURATION.properties);
  requireBusiness(same(normalizeSubsystemLayout(raw.layout.layout), [...RFQ_ENTRY_CONFIGURATION.layout, ...normalizeSubsystemLayout(initial.layout.layout)]), 'entry-layout-mismatch');
  const desired = desiredPermissions(binding.creator_field);
  for (const [key, expected] of [['appPermissions',desired.app],['recordPermissions',desired.record],['fieldPermissions',desired.field]]) {
    requireBusiness(raw[key] && same(Object.keys(raw[key]).sort(), ['revision','rights']) && raw[key].revision === raw.fields.revision && same(raw[key].rights, expected), 'entry-permissions-mismatch');
  }
  requireBusiness(raw.status?.apps?.length === 1 && raw.status.apps[0].app === binding.inbox_app_id && raw.status.apps[0].status === 'SUCCESS', 'entry-not-deployed');
}
export function loadEntryBinding(baseLoaded, { entryBinding, policy }) {
  const sourceHashes = {}, sourcePaths = {};
  const read = (name, path) => { const full = checkedFile(baseLoaded.workspace, path); sourcePaths[name] = full; sourceHashes[full] = digest(readFileSync(full)); return readJson(full); };
  const binding = validateEntryArtifact('binding', read('entry_binding', entryBinding));
  const rules = validateEntryArtifact('policy', read('policy', policy));
  requireBusiness(baseLoaded.model.id === 'nonstandard_rfq' && binding.origin === baseLoaded.scope.origin && binding.space_id === baseLoaded.scope.space_id && binding.thread_id === baseLoaded.scope.thread_id && binding.base_scope_sha === digest(baseLoaded.scope) && !baseLoaded.scope.apps.some((app) => app.app_id === binding.inbox_app_id), 'entry-base-binding-mismatch');
  for (const key of ['origin','space_id','thread_id','base_scope_sha','inbox_app_id']) requireBusiness(rules[key] === binding[key], 'entry-policy-target-mismatch');
  requireBusiness(digest(rules) === binding.policy_sha && baseLoaded.authentication.username === rules.executor_code, 'entry-policy-authority-mismatch');
  const run = existingRun(baseLoaded.workspace, binding.deployment_run);
  const preview = validateEntryArtifact('configuration-preview', read('deploymentPreview', join(run,'preview.json')));
  const evidence = validateEntryArtifact('configuration-evidence', read('deploymentEvidence', join(run,'evidence.json')));
  const configuration = read('configuration', join(run,'configuration.json'));
  const readback = read('readback', join(run,'readback.json'));
  const initial = read('initial', join(run,'initial.json'));
  const journalPath = checkedFile(baseLoaded.workspace, join(run,'journal.jsonl')), journalBytes = readFileSync(journalPath);
  sourceHashes[journalPath] = digest(journalBytes); sourcePaths.journal = journalPath;
  const journal = journalBytes.toString('utf8').trim().split('\n').map((line) => JSON.parse(line));
  requireBusiness(evidence.status === 'configuration-verified' && evidence.app_id === binding.inbox_app_id && evidence.creator_field === binding.creator_field && evidence.preview_sha === binding.preview_sha && digest(preview) === binding.preview_sha && same(configuration, RFQ_ENTRY_CONFIGURATION) && evidence.configuration_sha === digest(configuration) && preview.configuration_sha === digest(configuration) && evidence.journal_sha === digest(journalBytes) && evidence.readback_sha === sourceHashes[sourcePaths.readback] && same(initial, readback.initial), 'entry-deployment-provenance-mismatch');
  for (const key of ['origin','space_id','thread_id']) requireBusiness(preview[key] === binding[key] && evidence[key] === binding[key], 'entry-deployment-target-mismatch');
  requireBusiness(preview.base_scope_sha === binding.base_scope_sha && same([...preview.existing_app_ids].sort(), baseLoaded.scope.apps.map((app) => app.app_id).sort()), 'entry-original-inventory-mismatch');
  requireBusiness(same(preview.source_hashes, baseLoaded.sourceHashes), 'entry-original-sources-mismatch');
  const capacity = read('capacity', preview.capacity_path);
  requireBusiness(sourceHashes[sourcePaths.capacity] === preview.capacity_sha && capacity.origin === binding.origin && capacity.coverage === 'complete-including-undeployed' && Array.isArray(capacity.app_ids) && capacity.app_ids.length === capacity.app_count && new Set(capacity.app_ids).size === capacity.app_count && !capacity.app_ids.includes(binding.inbox_app_id), 'entry-capacity-provenance-mismatch');
  const endpoints = ['entryCreate','entryAddFields','entrySetLayout','entryAppPermissions','entryRecordPermissions','entryFieldPermissions','entryDeploy'];
  requireBusiness(journal[0]?.event === 'run-started' && journal[0].preview_sha === binding.preview_sha && journal.at(-1)?.event === 'configuration-verified' && journal.at(-1).readback_sha === evidence.readback_sha, 'entry-deployment-journal-mismatch');
  const writes = journal.filter((event) => ['write-intent','write-result'].includes(event.event));
  requireBusiness(writes.length === endpoints.length * 2, 'entry-deployment-write-count');
  let revision;
  const desired = desiredPermissions(binding.creator_field);
  for (let index = 0; index < endpoints.length; index++) {
    const intent = writes[index*2], result = writes[index*2+1], endpoint = endpoints[index];
    requireBusiness(intent.event === 'write-intent' && result.event === 'write-result' && intent.endpoint === endpoint && result.endpoint === endpoint && result.result_sha256 === digest(result.result), 'entry-deployment-write-chain');
    requireBusiness(index === 0 ? !Object.hasOwn(intent,'app_id') && !Object.hasOwn(result,'app_id') : intent.app_id === binding.inbox_app_id && result.app_id === binding.inbox_app_id, 'entry-deployment-write-target');
    let body;
    if (!index) { body = {name: configuration.name, space: Number(binding.space_id), thread: Number(binding.thread_id)}; requireBusiness(result.result?.app === binding.inbox_app_id && /^[0-9]+$/.test(result.result.revision) && initial.fields.revision === result.result.revision && initial.layout.revision === result.result.revision, 'entry-create-identity-mismatch'); }
    else if (endpoint === 'entryDeploy') body = {apps:[{app:binding.inbox_app_id,revision}]};
    else { body = {app:binding.inbox_app_id,revision,...(endpoint === 'entryAddFields' ? {properties:configuration.properties} : endpoint === 'entrySetLayout' ? {layout:[...configuration.layout,...normalizeSubsystemLayout(initial.layout.layout)]} : {rights:desired[{entryAppPermissions:'app',entryRecordPermissions:'record',entryFieldPermissions:'field'}[endpoint]]})}; }
    requireBusiness(intent.request_sha256 === digest(body), 'entry-deployment-request-mismatch');
    requireBusiness(same(Object.keys(result.result).sort(), index === 0 ? ['app','revision'] : endpoint === 'entryDeploy' ? [] : ['revision']), 'entry-deployment-result-shape');
    if (endpoint !== 'entryDeploy') { requireBusiness(/^[0-9]+$/.test(result.result.revision) && (!index || BigInt(result.result.revision) === BigInt(revision)+1n), 'entry-deployment-revision-mismatch'); revision = result.result.revision; }
  }
  const observed = journal.filter((event) => event.event === 'initial-observed');
  requireBusiness(observed.length === 1 && observed[0].initial_sha256 === sourceHashes[sourcePaths.initial] && journal.indexOf(observed[0]) === 3 && journal.length === 17 && readback.fields.revision === revision, 'entry-initial-provenance-mismatch');
  checkReadback(readback, binding);
  return { binding, policy:rules, sourceHashes, sourcePaths, configuration, readback };
}
export async function verifyEntryBinding(client, entry, baseLoaded) {
  const {binding, policy, readback} = entry;
  const base = await verifyBinding(client, baseLoaded, {additionalApps:[binding.inbox_app_id]});
  const members = await client('spaceMembers', {id:binding.space_id});
  const expectedMembers = [{code:policy.executor_code,admin:true}, ...[...policy.requester_codes,policy.operator_code,policy.reviewer_code].map((code) => ({code,admin:false}))].sort((a,b) => a.code.localeCompare(b.code));
  requireBusiness(Array.isArray(members.members) && same(members.members.map((member) => ({code:member.entity?.type === 'USER' ? member.entity.code : '',admin:member.isAdmin})).sort((a,b) => a.code.localeCompare(b.code)),expectedMembers), 'entry-space-membership-drift');
  const app = binding.inbox_app_id;
  const current = {space:base.observation.space,initial:readback.initial,metadata:await client('metadata',{id:app}),fields:await client('fields',{app,lang:'default'}),layout:await client('layout',{app}),appPermissions:await client('appPermissions',{app}),recordPermissions:await client('recordPermissions',{app}),fieldPermissions:await client('fieldPermissions',{app}),status:readback.status};
  checkReadback(current,binding);
  const businessPermissions = await verifyBasePermissions(client, baseLoaded, policy);
  return {fingerprint:digest({base:base.fingerprint,current,members,businessPermissions}),observation:{base:base.observation,current,members,businessPermissions}};
}

export async function verifyBasePermissions(client, baseLoaded, policy) {
  const businessPermissions = [];
  for (const target of baseLoaded.scope.apps) {
    const acl = await client('appPermissions',{app:target.app_id}), record = await client('recordPermissions',{app:target.app_id}), field = await client('fieldPermissions',{app:target.app_id});
    requireBusiness(Array.isArray(acl.rights) && Array.isArray(record.rights) && Array.isArray(field.rights), 'entry-business-acl-unverified');
    const everyone = acl.rights.find((right) => right.entity?.type === 'GROUP' && right.entity.code === 'everyone');
    const ordinary = [...policy.requester_codes,policy.operator_code,policy.reviewer_code];
    const identities = acl.rights.map((right) => `${right.entity?.type}:${right.entity?.code ?? ''}`);
    requireBusiness(new Set(identities).size === identities.length, 'entry-business-duplicate-permission');
    const allDenied = (right, view) => right && right.appEditable === false && right.recordAddable === false && right.recordEditable === false && right.recordDeletable === false && right.recordImportable === false && right.recordExportable === false && right.recordViewable === view;
    requireBusiness(allDenied(everyone,false) && record.rights.length === 0 && field.rights.length === 0, 'entry-business-permissions-drift');
    for (const code of ordinary) { const grant = acl.rights.find((right) => right.entity?.type === 'USER' && right.entity.code === code); requireBusiness(target.id === 'operation_audit' ? !grant : allDenied(grant,true), 'entry-business-permissions-drift'); }
    requireBusiness(acl.rights.every((right) => right === everyone || right.entity?.type === 'CREATOR' || right.entity?.type === 'USER' && ordinary.includes(right.entity.code)), 'entry-business-extra-permission');
    businessPermissions.push({app:target.app_id,acl,record,field});
  }
  return businessPermissions;
}
