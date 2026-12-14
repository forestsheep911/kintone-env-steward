import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { inventoryOperations, inventoryRequirements } from './inventory-profile.mjs';

const object = (properties, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, required, properties });
const array = (items) => ({ type: 'array', items });
const ref = (name) => ({ $ref: `#/$defs/${name}` });
const blueprint = (path) => ({ $ref: `https://kintone-env-steward.invalid/schemas/blueprint/0.2#/${path}` });
const contract = (path) => ({ $ref: `https://kintone-env-steward.invalid/schemas/business-operation/0.1#/${path}` });
const text = { type: 'string', minLength: 1 };
const logical = { type: 'string', pattern: '^[a-z][a-z0-9_]{0,63}$' };
const code = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_]{0,63}$' };
const label = { type: 'string', minLength: 1, maxLength: 128 };
const boolean = { type: 'boolean' };
const integerString = { type: 'string', pattern: '^(0|-?[1-9][0-9]*)$' };
const decimalString = { type: 'string', pattern: '^-?(0|[1-9][0-9]*)(\\.[0-9]+)?$' };
const unimplemented = { const: 'NOT IMPLEMENTED' };
const nativeTypes = ['SINGLE_LINE_TEXT', 'MULTI_LINE_TEXT', 'NUMBER', 'DROP_DOWN', 'DATE', 'DATETIME', 'USER_SELECT'];
const nativeMap = (items) => ({ type: 'object', minProperties: 1, propertyNames: code, additionalProperties: items });
const leaf = (type, properties = {}) => object({ type: { const: type }, code, label, required: boolean, ...properties });
const nativeLeaf = { oneOf: [
  leaf('SINGLE_LINE_TEXT', { unique: boolean, maxLength: { type: 'integer', minimum: 1, maximum: 65535 } }),
  leaf('MULTI_LINE_TEXT'),
  leaf('NUMBER', { unique: { const: false }, minValue: integerString, maxValue: integerString, displayScale: { enum: [0, 3] } }),
  leaf('DROP_DOWN', { options: { type: 'object', minProperties: 1, additionalProperties: object({ label, index: { type: 'integer', minimum: 0 } }) } }),
  ...['DATE', 'DATETIME', 'USER_SELECT'].map((type) => leaf(type)),
] };
nativeLeaf.oneOf[0].required = ['type', 'code', 'label', 'required', 'unique'];
const fieldView = object({ type: { enum: nativeTypes }, code });
const binding = contract('$defs/fieldPath');
const localTable = object({ app: logical, field: logical });
const operationConstraints = object({ implementation: unimplemented, ownership: { enum: ['fixed', 'draft', 'master', 'system', 'derived'] },
  format: { enum: ['uuid', 'sha256', 'lot_code', 'json_tuple'] }, pattern: text, minimum: decimalString, maximum: decimalString, scale: { enum: [0, 3] }, maximum_users: { const: 1 },
}, ['implementation', 'ownership']);

export const inventoryConfigurationSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://kintone-env-steward.invalid/schemas/inventory-configuration/0.2',
  ...object({ schema_version: { const: '0.2' }, kind: { const: 'inventory-configuration-preview' }, profile: { const: 'inventory-six-app/0.1' },
    native_mapping_profile: { const: 'kintone-inventory-native/0.2' }, configuration_only: { const: true }, business_execution_ready: { const: false },
    declared_projection_only: { const: true }, system_fields_policy: { const: 'future-writer-must-preserve-observed-system-fields-and-compare-declared-projection' },
    layout_projection: { const: 'table-child-rows-become-columns-and-grouping-changes' },
    inputs: object({ blueprint: object({ blueprint_id: logical, sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' } }),
      operations: object({ contract_id: logical, sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' } }) }),
    apps: { type: 'array', minItems: 6, maxItems: 6, items: object({ role: logical, blueprint_app: logical, name: { type: 'string', minLength: 1, maxLength: 64 },
      properties: nativeMap(ref('nativeField')), layout: array(ref('nativeRow')), acceptance: blueprint('$defs/app/properties/acceptance') }) },
    transformations: array({ oneOf: [object({ app: logical, kind: { const: 'split-root-row-around-table' }, source_row: { type: 'integer', minimum: 0 } }),
      object({ app: logical, table: logical, kind: { const: 'flatten-table-rows-to-columns' }, source_rows: array(array(logical)) })] }),
    constraints: object({
      fields: array({ ...object({ role: logical, binding, native: object({ code, type: { enum: nativeTypes } }),
        native_configured: { type: 'array', uniqueItems: true, items: { enum: ['required', 'unique', 'maxLength', 'minValue', 'maxValue', 'displayScale', 'options'] } },
        operation_required: operationConstraints }), allOf: [{ if: { properties: { native: { type: 'object', properties: { type: { const: 'NUMBER' } } } } }, then: { properties: { operation_required: { type: 'object', properties: { minimum: decimalString, maximum: decimalString, scale: { enum: [0, 3] } }, required: ['minimum', 'maximum', 'scale'] } } } }] }),
      tables: array(object({ role: text, binding: localTable, native_code: code, implementation: unimplemented,
        min_rows: { const: 1 }, max_rows: { const: 20 }, row_identity: binding, stable_nonreused_identity: { const: true }, retain_platform_row_ids: { const: true } })),
      keys: array(object({ role: text, binding: contract('$defs/keyBinding'), definition: blueprint('$defs/key'), implementation: { enum: ['NATIVE_CONFIGURATION', 'NOT IMPLEMENTED'] } })),
      references: array(object({ role: text, binding: contract('$defs/referenceBinding'), definition: blueprint('$defs/reference'), implementation: unimplemented })),
      operations: { const: inventoryOperations }, profile_requirements: { const: inventoryRequirements },
    }),
  }),
  $defs: {
    nativeLeaf,
    nativeField: { oneOf: [ref('nativeLeaf'), object({ type: { const: 'SUBTABLE' }, code, label, fields: nativeMap(ref('nativeLeaf')) })] },
    nativeRow: { oneOf: [object({ type: { const: 'ROW' }, fields: { type: 'array', minItems: 1, items: fieldView } }),
      object({ type: { const: 'SUBTABLE' }, code, fields: { type: 'array', minItems: 1, items: fieldView } })] },
  },
};

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  writeFileSync(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/inventory-configuration.schema.json', import.meta.url), `${JSON.stringify(inventoryConfigurationSchema, null, 2)}\n`);
}
