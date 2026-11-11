import { readFileSync } from 'node:fs';
import { parseStrictJson } from './strict-json.mjs';

const args = process.argv.slice(2);
const usage = 'Usage: npm run validate:plan -- <local-plan.json> --blueprint <local-blueprint.json>';
if (args.length === 1 && args[0] === '--help') {
  console.log(usage);
} else if (args.length !== 3 || args[0].startsWith('-') || args[1] !== '--blueprint' || args[2].startsWith('-')) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    const planBytes = readFileSync(args[0]);
    const blueprintBytes = readFileSync(args[2]);
    const { validateChangePlan } = await import('./blueprint-plan-validation.mjs');
    const plan = parseStrictJson(planBytes);
    const blueprint = parseStrictJson(blueprintBytes);
    const errors = [...plan.errors.map((error) => `Plan ${error}`), ...blueprint.errors.map((error) => `Blueprint ${error}`)];
    if (!errors.length) errors.push(...validateChangePlan(plan.value, blueprint.value, blueprintBytes));
    if (errors.length) {
      for (const error of errors) console.error(error);
      process.exitCode = 1;
    } else console.log('Valid draft change plan; execution readiness not assessed.');
  } catch {
    console.error('Unable to read local inputs or initialize the bundled schemas.');
    process.exitCode = 2;
  }
}
