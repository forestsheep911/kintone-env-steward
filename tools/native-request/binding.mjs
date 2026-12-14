import { readFileSync } from 'node:fs';
import { compareSubsystemFields, normalizeSubsystemLayout } from '../subsystem-configuration.mjs';
import { verifyBinding } from '../source-business/binding.mjs';
import { canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { checkedFile, readJson } from '../source-business/store.mjs';

const same = (a, b) => canonical(a) === canonical(b);
const id = (value) => typeof value === 'string' && /^[1-9]\d*$/.test(value);
const sha = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const members = (object, names) => object && !Array.isArray(object) && same(Object.keys(object).sort(), names.sort());
const creator = 'Created_by';
const systemTypes = ['CATEGORY', 'CREATED_TIME', 'CREATOR', 'MODIFIER', 'RECORD_NUMBER', 'STATUS', 'STATUS_ASSIGNEE', 'UPDATED_TIME'];

export function createEntryBinding(profile) {
  const { namespace, configuration, expectedPermissions, target, pilotPolicy, requesterCodes, customizationSource } = profile;
  function loadEntryBinding(loaded, path) {
    requireBusiness(same(loaded.scope, target), 'native-entry-pilot-target-mismatch');
    const bindingPath = checkedFile(loaded.workspace, path);
    const bytes = readFileSync(bindingPath), binding = readJson(bindingPath);
    requireBusiness(bytes.equals(readFileSync(bindingPath)), 'native-entry-binding-read-drift');
    requireBusiness(members(binding, ['schema_version', 'kind', 'scope_sha256', 'inbox_app_id', 'creator_field', 'policy', 'customization_sha256', 'settings_sha256']), 'native-entry-binding-membership');
    requireBusiness(binding.schema_version === '0.1' && binding.kind === `${namespace}-entry-binding` && binding.scope_sha256 === digest(target), 'native-entry-binding-scope');
    requireBusiness(id(binding.inbox_app_id) && !target.apps.some(({ app_id }) => app_id === binding.inbox_app_id) && binding.creator_field === creator, 'native-entry-binding-app');
    requireBusiness(sha(binding.settings_sha256) && sha(binding.customization_sha256) && binding.customization_sha256 === digest(readFileSync(customizationSource)), 'native-entry-binding-customization');
    const policy = binding.policy;
    requireBusiness(same(policy, pilotPolicy) && policy.executor_code === loaded.authentication.username, 'native-entry-binding-executor');
    return { binding, policy, sourcePaths: { entry_binding: bindingPath }, sourceHashes: { [bindingPath]: digest(bytes) } };
  }

  function checkForm(form) {
    const properties = form.fields?.properties;
    requireBusiness(properties && properties[creator]?.type === 'CREATOR', 'native-entry-inbox-creator-field');
    const standard = Object.fromEntries(Object.entries(properties).filter(([code]) => !Object.hasOwn(configuration.properties, code)));
    requireBusiness(same(Object.values(standard).map(({ type }) => type).sort(), systemTypes), 'native-entry-inbox-system-fields');
    requireBusiness(Object.entries(standard).every(([code, field]) => field.code === code
      && (!['CATEGORY', 'STATUS', 'STATUS_ASSIGNEE'].includes(field.type) || field.enabled === false || field.type === 'STATUS_ASSIGNEE' && field.enabled === undefined)), 'native-entry-inbox-unexpected-system-feature');
    const declared = Object.fromEntries(Object.entries(properties).filter(([code]) => Object.hasOwn(configuration.properties, code)));
    compareSubsystemFields(declared, configuration.properties);
    const rows = normalizeSubsystemLayout(form.layout?.layout);
    const inputRows = rows.filter((row) => row.type === 'SUBTABLE' || row.fields.some(({ code }) => Object.hasOwn(declared, code)));
    requireBusiness(same(inputRows, configuration.layout) && rows.filter((row) => !inputRows.includes(row)).every((row) => row.fields.every(({ code, type }) => standard[code]?.type === type)), 'native-entry-inbox-layout');
    requireBusiness(typeof form.fields.revision === 'string' && form.fields.revision === form.layout.revision, 'native-entry-inbox-revision');
  }

  async function verifyPermissions(client, app, wanted) {
    const actual = {};
    for (const [key, endpoint] of [['app', 'appPermissions'], ['record', 'recordPermissions'], ['field', 'fieldPermissions']]) {
      actual[key] = await client(endpoint, { app });
      requireBusiness(same(actual[key]?.rights ?? null, wanted[key]), `native-entry-${key}-permissions-drift`);
    }
    return actual;
  }

  async function observeEntry(client, settingsClient, loaded, entry, { beforeMembers = false } = {}) {
    requireBusiness(same(loaded.scope, target), 'native-entry-pilot-target-mismatch');
    const { inbox_app_id: app, creator_field } = entry.binding;
    const base = await verifyBinding(client, loaded, { additionalApps: [app] });
    const membersResult = await client('spaceMembers', { id: target.space_id });
    const wanted = [{ code: entry.policy.executor_code, admin: true }];
    if (!beforeMembers) wanted.push(...requesterCodes.map((code) => ({ code, admin: false })));
    const sort = (items) => [...items].sort((a, b) => a.code.localeCompare(b.code));
    const observed = membersResult.members?.map((member) => ({ code: member.entity?.type === 'USER' ? member.entity.code : '', admin: member.isAdmin }));
    requireBusiness(Array.isArray(observed) && same(sort(observed), sort(wanted)), 'native-entry-space-membership-drift');
    const permissions = expectedPermissions(creator_field);
    const business = {};
    for (const { id, app_id } of target.apps) {
      const acl = await verifyPermissions(client, app_id, permissions[id]);
      const customize = await settingsClient('customize', { app: app_id });
      requireBusiness(['desktop', 'mobile'].every((surface) => ['js', 'css'].every((type) => same(customize[surface]?.[type], []))), 'native-entry-business-customization-drift');
      business[id] = { acl, customize };
    }
    const metadata = await client('metadata', { id: app });
    requireBusiness(metadata?.appId === app && metadata.spaceId === target.space_id && metadata.threadId === target.thread_id && metadata.name === configuration.name, 'native-entry-inbox-metadata');
    const fields = await client('fields', { app, lang: 'default' });
    const layout = await client('layout', { app });
    checkForm({ fields, layout });
    const inbox = await verifyPermissions(client, app, permissions.inbox);
    requireBusiness(Object.values(inbox).every(({ revision }) => revision === fields.revision), 'native-entry-inbox-permission-revisions');
    const customize = await settingsClient('customize', { app });
    const files = customize.desktop?.js;
    requireBusiness(customize.scope === 'ALL' && Array.isArray(files) && files.length === 1 && files[0].type === 'FILE' && typeof files[0].file?.fileKey === 'string'
      && same(customize.desktop?.css, []) && same(customize.mobile?.js, []) && same(customize.mobile?.css, []), 'native-entry-inbox-customization-shape');
    const asset = await settingsClient('file', { fileKey: files[0].file.fileKey });
    requireBusiness(sha(asset.sha256) && asset.sha256 === digest(readFileSync(customizationSource)), 'native-entry-inbox-script-drift');
    return { base: base.observation, metadata, fields, layout, inbox, business, members: sort(observed), customize, asset: { sha256: asset.sha256, size: asset.size } };
  }

  async function verifyEntryBinding(client, settingsClient, loaded, entry) {
    const observation = await observeEntry(client, settingsClient, loaded, entry);
    const fingerprint = digest(observation);
    requireBusiness(fingerprint === entry.binding.settings_sha256, 'native-entry-settings-drift');
    return { fingerprint, observation };
  }
  return { loadEntryBinding, observeEntry, verifyEntryBinding };
}
