import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { parseStrictJson, schemaDiagnostics } from './strict-json.mjs';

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
    source = readFileSync(args[0]);
    const schema = JSON.parse(readFileSync(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/capability-catalog.schema.json', import.meta.url), 'utf8'));
    validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
  } catch {
    console.error('Unable to read local input or initialize the bundled schema.');
    process.exitCode = 2;
  }
  if (validate) {
    const parsed = parseStrictJson(source);
    if (parsed.errors.length) {
      for (const error of parsed.errors) console.error(error);
      process.exitCode = 1;
    } else if (!validate(parsed.value)) {
      for (const error of schemaDiagnostics(validate.errors, { capabilities: 2 })) console.error(error);
      process.exitCode = 1;
    } else {
      console.log('Valid capability catalog.');
    }
  }
}
