import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import Ajv2020 from 'ajv/dist/2020.js';
import { parseStrictJson, schemaDiagnostics } from './strict-json.mjs';

const schemaPath = new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/app-action-preview-input.schema.json', import.meta.url);
const validateInput = new Ajv2020({ strict: true, allErrors: true }).compile(
  JSON.parse(readFileSync(schemaPath, 'utf8')),
);
const textTypes = new Set(['SINGLE_LINE_TEXT', 'MULTI_LINE_TEXT']);

function requireCondition(ok, message) {
  if (!ok) throw new Error(message);
}

function readField(form, code) {
  requireCondition(Object.hasOwn(form.properties, code) && form.properties[code].code === code,
    'A declared field is absent from its bound form.');
  return form.properties[code];
}

function prepare({ target, readback, action }, inputBytes) {
  const { origin, space_id: spaceId, source_app_id: sourceId, destination_app_id: destinationId } = target;
  const { space, source, destination } = readback;
  const current = source.draft_actions;
  const attachedAppIds = new Set(space.attachedApps.map(({ appId }) => appId));
  requireCondition(URL.canParse(origin) && new URL(origin).origin === origin && readback.origin === origin,
    'The readback must match the exact HTTPS origin.');
  requireCondition(sourceId !== destinationId && space.id === spaceId
    && source.app.appId === sourceId && destination.app.appId === destinationId
    && source.app.spaceId === spaceId && destination.app.spaceId === spaceId
    && attachedAppIds.has(sourceId) && attachedAppIds.has(destinationId),
    'Both distinct Apps must match the bound private Space and its listed membership.');
  requireCondition(source.draft_form.revision === current.revision,
    'The source draft form and action collection must share one revision.');

  const usedDestinations = new Set();
  for (const mapping of action.mappings) {
    const dest = readField(destination.published_form, mapping.destField);
    requireCondition(!usedDestinations.has(mapping.destField), 'A destination field is mapped more than once.');
    usedDestinations.add(mapping.destField);
    requireCondition(!dest.lookup && !dest.expression, 'A destination field must be a directly writable field.');
    if (mapping.srcType === 'RECORD_URL') {
      requireCondition(dest.type === 'LINK' && dest.protocol === 'WEB',
        'A record permalink requires a URL link field.');
    } else {
      const src = readField(source.draft_form, mapping.srcField);
      requireCondition(textTypes.has(src.type) && src.type === dest.type && !src.lookup,
        'Existing field mappings in this preview require matching plain text or text area types.');
    }
  }

  let filterCond = '';
  if (action.condition) {
    const { field, options } = action.condition;
    const sourceField = readField(source.draft_form, field);
    requireCondition(['DROP_DOWN', 'RADIO_BUTTON'].includes(sourceField.type)
      && options.every((option) => Object.hasOwn(sourceField.options ?? {}, option)),
    'The condition must use declared options of a drop-down or radio button.');
    filterCond = `${field} in (${options.map((option) => JSON.stringify(option)).join(', ')})`;
  }

  const existing = Object.entries(current.actions);
  const indices = new Set(existing.map(([, item]) => item.index));
  requireCondition(indices.size === existing.length && existing.every(([name, item]) => name === item.name),
    'Existing actions must have unique indices and default-language names.');
  const previous = Object.hasOwn(current.actions, action.name) ? current.actions[action.name] : null;
  const nextIndex = existing.reduce((max, [, item]) => {
    const index = BigInt(item.index);
    return index > max ? index : max;
  }, -1n) + 1n;
  const update = {
    name: action.name,
    index: previous?.index ?? String(nextIndex),
    destApp: { app: destinationId },
    mappings: action.mappings,
    entities: action.entities,
    filterCond,
  };
  const same = previous?.destApp?.app === destinationId && isDeepStrictEqual(
    [previous.mappings, previous.entities, previous.filterCond],
    [update.mappings, update.entities, update.filterCond],
  );
  // A PUT deletes omitted names. Retain the required name and index of each unrelated action.
  const retainedActions = existing.map(([name, item]) => [name, { name, index: item.index }]);
  const actions = Object.fromEntries([...retainedActions, [action.name, update]]);
  return {
    schema_version: '0.1',
    status: same ? 'already_matches' : 'request_preview',
    target,
    input_sha256: createHash('sha256').update(inputBytes).digest('hex'),
    source_draft_revision: current.revision,
    destination_form_revision: destination.published_form.revision,
    request: same ? null : {
      method: 'PUT',
      path: '/k/v1/preview/app/actions.json',
      body: { app: sourceId, revision: current.revision, actions },
    },
  };
}

function main(args) {
  const usage = 'Usage: node tools/prepare-app-action.mjs <input.json>';
  if (args[0] === '--help' && args.length === 1) { console.log(usage); return 0; }
  if (args.length !== 1 || args[0].startsWith('-')) { console.error(usage); return 2; }
  let bytes;
  try {
    bytes = readFileSync(args[0]);
  } catch {
    console.error('Unable to read the local preview input.');
    return 2;
  }
  const { value, errors } = parseStrictJson(bytes);
  if (errors.length) { console.error(errors.join('\n')); return 1; }
  if (!validateInput(value)) {
    console.error(schemaDiagnostics(validateInput.errors).join('\n'));
    return 1;
  }
  try {
    console.log(JSON.stringify(prepare(value, bytes), null, 2));
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
