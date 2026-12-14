import { isDeepStrictEqual } from 'node:util';

export function ownValue(map, key) {
  return map && Object.hasOwn(map, key) ? map[key] : undefined;
}

export function resolveBlueprintField(blueprint, path) {
  const fields = ownValue(blueprint.apps, path.app)?.fields;
  const field = path.table === undefined ? ownValue(fields, path.field) : ownValue(ownValue(fields, path.table)?.fields, path.field);
  return field?.type === 'table' ? undefined : field;
}

function scaledDecimal(value, scale) {
  if (!/^-?(0|[1-9][0-9]*)(\.[0-9]*[1-9])?$/.test(value) || value === '-0') return null;
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
  if (fraction.length > scale) return null;
  const integer = BigInt(whole + fraction.padEnd(scale, '0'));
  return negative ? -integer : integer;
}

function compatible(source, target) {
  if (!source || !target || source.type !== target.type || source.format !== target.format) return false;
  if (source.type === 'number') return source.scale === target.scale;
  if (source.type === 'enum') return isDeepStrictEqual(source.options.map((item) => item.value).sort(), target.options.map((item) => item.value).sort());
  return true;
}

function localInScope(path, scope) {
  return path.table === undefined || path.table === scope.table;
}

export function validateBlueprintV02(blueprint) {
  const errors = [];
  for (const [appIndex, [appId, app]] of Object.entries(blueprint.apps).entries()) {
    const prefix = `/apps/[${appIndex}]`;
    const codes = new Set();
    function validateFields(fields, layout, path) {
      for (const field of Object.values(fields)) {
        if (codes.has(field.code)) errors.push(`${path}: duplicate field code.`);
        codes.add(field.code);
        if (field.type === 'number') {
          const min = scaledDecimal(field.minimum, field.scale);
          const max = scaledDecimal(field.maximum, field.scale);
          if (min === null || max === null || min > max) errors.push(`${path}: decimal-bounds constraint failed.`);
        }
        if (field.type === 'enum' && new Set(field.options.map((item) => item.value)).size !== field.options.length) errors.push(`${path}: enum-values constraint failed.`);
        if (field.type === 'table') {
          const identity = ownValue(field.fields, field.row_identity);
          if (!identity || identity.type !== 'text' || identity.format !== 'uuid' || !identity.required || identity.ownership !== 'fixed') errors.push(`${path}: row-identity constraint failed.`);
          if (field.min_rows > field.max_rows) errors.push(`${path}: table-bounds constraint failed.`);
          validateFields(field.fields, field.layout, `${path}/fields`);
        }
      }
      const placed = new Set();
      for (const row of layout) for (const field of row.fields) {
        if (!Object.hasOwn(fields, field)) errors.push(`${path}/layout: unknown local field reference.`);
        if (placed.has(field)) errors.push(`${path}/layout: repeated field reference.`);
        placed.add(field);
      }
      if (Object.keys(fields).some((field) => !placed.has(field))) errors.push(`${path}/layout: every declared field must appear exactly once.`);
    }
    validateFields(app.fields, app.layout, prefix);
    for (const [keyIndex, key] of Object.values(app.keys).entries()) {
      const path = `${prefix}/keys/[${keyIndex}]`;
      const leaves = key.fields.map((field) => resolveBlueprintField(blueprint, { app: appId, ...field }));
      if (leaves.some((leaf) => !leaf)) errors.push(`${path}: key-leaf constraint failed.`);
      if (key.scope === 'record') {
        if (key.fields.some((field) => field.table !== undefined)) errors.push(`${path}: record-key-scope constraint failed.`);
        if (key.enforcement === 'platform_unique' && (leaves.length !== 1 || !['text', 'number'].includes(leaves[0]?.type))) errors.push(`${path}: platform-unique constraint failed.`);
      } else {
        const table = ownValue(app.fields, key.table);
        const parent = key.fields.slice(0, -1);
        const identity = key.fields.at(-1);
        const parentKey = Object.values(app.keys).some((candidate) => candidate.scope === 'record' && isDeepStrictEqual(candidate.fields, parent));
        if (table?.type !== 'table' || !parentKey || parent.some((field) => field.table !== undefined)
          || leaves.slice(0, -1).some((field) => !field?.required || field.ownership !== 'fixed')
          || identity.table !== key.table || identity.field !== table.row_identity) errors.push(`${path}: row-parent-identity constraint failed.`);
      }
    }
    for (const [referenceIndex, reference] of Object.values(app.references).entries()) {
      const path = `${prefix}/references/[${referenceIndex}]`;
      if (reference.scope.table !== undefined && ownValue(app.fields, reference.scope.table)?.type !== 'table') errors.push(`${path}: reference-scope constraint failed.`);
      const source = reference.from.map((field) => resolveBlueprintField(blueprint, { app: appId, ...field }));
      if (reference.from.some((field) => !localInScope(field, reference.scope))) errors.push(`${path}: reference-source-scope constraint failed.`);
      let targets = [reference.to];
      if (reference.targets) {
        const discriminator = resolveBlueprintField(blueprint, { app: appId, ...reference.discriminator });
        if (!localInScope(reference.discriminator, reference.scope) || discriminator?.type !== 'enum'
          || !isDeepStrictEqual(discriminator.options.map((option) => option.value).sort(), Object.keys(reference.targets).sort())) errors.push(`${path}: discriminator-coverage constraint failed.`);
        targets = Object.values(reference.targets);
      }
      for (const target of targets) {
        const key = ownValue(ownValue(blueprint.apps, target.app)?.keys, target.key);
        if (!key) {
          errors.push(`${path}: reference-target-key constraint failed.`);
          continue;
        }
        const targetFields = key.fields.map((field) => resolveBlueprintField(blueprint, { app: target.app, ...field }));
        if (source.length !== targetFields.length || source.some((field, index) => !compatible(field, targetFields[index]))) errors.push(`${path}: reference-tuple constraint failed.`);
      }
    }
  }
  return errors;
}
