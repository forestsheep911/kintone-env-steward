import { readFileSync } from 'node:fs';
import { parseStrictJson } from './strict-json.mjs';

const args = process.argv.slice(2);
const usage = 'Usage: npm run validate:operations -- <local-contract.json> --blueprint <local-blueprint.json>';
if (args.length === 1 && args[0] === '--help') {
  console.log(`${usage}\nExit codes: 0 valid; 1 invalid JSON or contract; 2 usage, read, or initialization failure. Execution readiness is never assessed.`);
} else if (args.length !== 3 || args[1] !== '--blueprint' || args[0].startsWith('-') || args[2].startsWith('-')) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    const contractBytes = readFileSync(args[0]);
    const blueprintBytes = readFileSync(args[2]);
    const { validateBusinessOperations } = await import('./business-operation-validation.mjs');
    const contract = parseStrictJson(contractBytes);
    const blueprint = parseStrictJson(blueprintBytes);
    const errors = [...contract.errors.map((error) => `Contract ${error}`), ...blueprint.errors.map((error) => `Blueprint ${error}`)];
    if (!errors.length) errors.push(...validateBusinessOperations(contract.value, blueprint.value, blueprintBytes));
    if (errors.length) {
      for (const error of errors) console.error(error);
      process.exitCode = 1;
    } else console.log('Business contract valid; execution readiness not assessed.');
  } catch {
    console.error('Unable to read local inputs or initialize the bundled schemas.');
    process.exitCode = 2;
  }
}
