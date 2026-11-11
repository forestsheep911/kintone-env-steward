import { readFileSync } from 'node:fs';
import { parseStrictJson } from './strict-json.mjs';

const args = process.argv.slice(2);
const usage = 'Usage: npm run validate:blueprint -- <local-blueprint.json>';
if (args.length === 1 && args[0] === '--help') {
  console.log(usage);
} else if (args.length !== 1 || args[0].startsWith('-')) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    const bytes = readFileSync(args[0]);
    const { validateBlueprint } = await import('./blueprint-plan-validation.mjs');
    const parsed = parseStrictJson(bytes);
    const errors = parsed.errors.length ? parsed.errors : validateBlueprint(parsed.value);
    if (errors.length) {
      for (const error of errors) console.error(error);
      process.exitCode = 1;
    } else console.log('Valid blueprint; execution readiness not assessed.');
  } catch {
    console.error('Unable to read local input or initialize the bundled schemas.');
    process.exitCode = 2;
  }
}
