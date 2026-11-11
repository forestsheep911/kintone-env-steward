import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { parseTree } from 'jsonc-parser';

const args = process.argv.slice(2);
const usage = 'Usage: npm run validate:capabilities -- <local.json>';
if (args.length === 1 && args[0] === '--help') {
  console.log(usage);
} else if (args.length !== 1 || args[0].startsWith('-')) {
  console.error(usage);
  process.exitCode = 2;
} else {
  let source;
  let validate;
  try {
    source = readFileSync(args[0], 'utf8');
    const schema = JSON.parse(readFileSync(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/capability-catalog.schema.json', import.meta.url), 'utf8'));
    validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
  } catch {
    console.error('Unable to read local input or initialize the bundled schema.');
    process.exitCode = 2;
  }
  if (validate) {
    const errors = [];
    const tree = parseTree(source, errors, { disallowComments: true, allowTrailingComma: false });
    const duplicates = [];
    function checkKeys(node) {
      if (node.type === 'object') {
        const seen = new Set();
        for (const property of node.children) {
          const key = property.children[0];
          if (seen.has(key.value)) duplicates.push(key.offset);
          seen.add(key.value);
        }
      }
      for (const child of node.children ?? []) checkKeys(child);
    }
    if (tree) checkKeys(tree);
    if (errors.length || !tree || duplicates.length) {
      for (const error of errors) console.error(`Invalid JSON at offset ${error.offset} (parse code ${error.error}).`);
      for (const offset of duplicates) console.error(`Duplicate object key at offset ${offset}.`);
      if (!tree && !errors.length) console.error('Invalid JSON at root.');
      process.exitCode = 1;
    } else if (!validate(JSON.parse(source))) {
      for (const error of validate.errors) {
        const sanitizedInstancePath = error.instancePath.split('/').map((part) => part === '' || /^[a-z_]+$/.test(part) || /^\d+$/.test(part) ? part : '[key]').join('/');
        let detail = '';
        if (error.keyword === 'required') detail = ` Missing field ${error.params.missingProperty}.`;
        if (error.keyword === 'const') detail = ` Expected ${JSON.stringify(error.params.allowedValue)}.`;
        if (error.keyword === 'enum') detail = ` Allowed ${JSON.stringify(error.params.allowedValues)}.`;
        console.error(`${sanitizedInstancePath || '/'}: ${error.keyword} constraint failed (${error.schemaPath}).${detail}`);
      }
      process.exitCode = 1;
    } else {
      console.log('Valid capability catalog.');
    }
  }
}
