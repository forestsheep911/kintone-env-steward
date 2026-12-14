import { readFileSync } from 'node:fs';
import { parseStrictJson } from './strict-json.mjs';

const args = process.argv.slice(2);
const usage = 'Usage: npm run validate:plan -- <local-plan.json> --blueprint <local-blueprint.json> [--as-of YYYY-MM-DDTHH:mm:ssZ --max-age-seconds N]';
const help = `${usage}\nExit codes: 0 valid draft with sufficient declared App-count capacity; 1 invalid JSON/schema/semantics; 2 usage/read/setup failure; 3 valid draft with unknown capacity; 4 valid draft with insufficient capacity. Execution readiness is never assessed. No review defaults are supplied.`;
const options = new Map();
let validArgs = args.length >= 3 && !args[0].startsWith('-') && args.length % 2 === 1;
for (let index = 1; validArgs && index < args.length; index += 2) {
  const flag = args[index];
  const value = args[index + 1];
  if (!['--blueprint', '--as-of', '--max-age-seconds'].includes(flag) || options.has(flag) || value.startsWith('-')) validArgs = false;
  else options.set(flag, value);
}
validArgs &&= options.has('--blueprint') && options.has('--as-of') === options.has('--max-age-seconds');
let review = null;
if (validArgs && options.has('--as-of')) {
  const as_of = options.get('--as-of');
  const age = options.get('--max-age-seconds');
  const date = new Date(as_of);
  validArgs = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(as_of) && Number.isFinite(date.getTime())
    && date.toISOString().replace('.000Z', 'Z') === as_of && /^(0|[1-9][0-9]*)$/.test(age) && Number.isSafeInteger(Number(age));
  if (validArgs) review = { as_of, max_age_seconds: Number(age) };
}
if (args.length === 1 && args[0] === '--help') {
  console.log(help);
} else if (!validArgs) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    const planBytes = readFileSync(args[0]);
    const blueprintBytes = readFileSync(options.get('--blueprint'));
    const { assessPlanCapacity } = await import('./blueprint-plan-validation.mjs');
    const plan = parseStrictJson(planBytes);
    const blueprint = parseStrictJson(blueprintBytes);
    const errors = [...plan.errors.map((error) => `Plan ${error}`), ...blueprint.errors.map((error) => `Blueprint ${error}`)];
    let capacity;
    if (!errors.length) {
      const assessment = assessPlanCapacity(plan.value, blueprint.value, blueprintBytes, review);
      errors.push(...assessment.errors);
      capacity = assessment.capacity;
    }
    if (errors.length) {
      for (const error of errors) console.error(error);
      process.exitCode = 1;
    } else {
      console.log(`Draft valid; declared App capacity ${capacity.status} (${capacity.reason}); execution readiness not assessed.`);
      console.log(`Capacity counts: App additions=${capacity.required_app_additions}; Space additions=${capacity.required_space_additions}; projected Apps=${capacity.projected_app_count ?? 'unknown'}; App headroom=${capacity.remaining_app_headroom ?? 'unknown'}.`);
      if (review !== null) console.log(`Review: as-of=${capacity.as_of}; max-age-seconds=${capacity.max_age_seconds}.`);
      process.exitCode = { sufficient: 0, unknown: 3, insufficient: 4 }[capacity.status];
    }
  } catch {
    console.error('Unable to read local inputs or initialize the bundled schemas.');
    process.exitCode = 2;
  }
}
