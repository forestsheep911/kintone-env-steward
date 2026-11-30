import { parseTree } from 'jsonc-parser';

export function parseStrictJson(bytes) {
  let source;
  try {
    source = typeof bytes === 'string' ? bytes : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { errors: ['Invalid JSON encoding; UTF-8 required.'] };
  }
  const parseErrors = [];
  const tree = parseTree(source, parseErrors, { disallowComments: true, allowTrailingComma: false });
  const errors = parseErrors.map((error) => `Invalid JSON at offset ${error.offset} (parse code ${error.error}).`);
  function checkKeys(node) {
    if (node.type === 'object') {
      const seen = new Set();
      for (const property of node.children ?? []) {
        const key = property.children?.[0];
        if (!key) continue;
        if (seen.has(key.value)) errors.push(`Duplicate object key at offset ${key.offset}.`);
        seen.add(key.value);
      }
    }
    for (const child of node.children ?? []) checkKeys(child);
  }
  if (tree) checkKeys(tree);
  else if (!errors.length) errors.push('Invalid JSON at root.');
  return errors.length ? { errors } : { value: JSON.parse(source), errors };
}

export function schemaDiagnostics(errors, logicalMaps = {}) {
  return errors.map((error) => {
    const path = error.instancePath.split('/').map((part, index, parts) => {
      if (Object.entries(logicalMaps).some(([name, depth]) => parts.slice(Math.max(0, index - depth), index).includes(name))) return '[key]';
      return part === '' || /^[a-z_]+$/.test(part) || /^\d+$/.test(part) ? part : '[key]';
    }).join('/');
    let detail = '';
    if (error.keyword === 'required') detail = ` Missing field ${error.params.missingProperty}.`;
    if (error.keyword === 'const') detail = ` Expected ${JSON.stringify(error.params.allowedValue)}.`;
    if (error.keyword === 'enum') detail = ` Allowed ${JSON.stringify(error.params.allowedValues)}.`;
    return `${path || '/'}: ${error.keyword} constraint failed (${error.schemaPath}).${detail}`;
  });
}
