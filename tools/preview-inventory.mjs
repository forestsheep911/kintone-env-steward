import { readFileSync, writeFileSync } from 'node:fs';

const usage = 'Usage: npm run preview:inventory -- <local-blueprint.json> --operations <local-operations.json> --output <new-local-file.json>';
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log(`${usage}\nConfiguration preview only. Business execution NOT IMPLEMENTED. Exit codes: 0 preview written; 1 invalid input or unsupported mapping; 2 usage or local I/O failure.`);
} else if (args.length !== 5 || args[1] !== '--operations' || args[3] !== '--output' || [args[0], args[2], args[4]].some((arg) => arg.startsWith('-'))) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    const blueprint = readFileSync(args[0]);
    const operations = readFileSync(args[2]);
    const { compileInventoryConfiguration } = await import('./inventory-configuration.mjs');
    const { errors, bundle } = compileInventoryConfiguration(blueprint, operations);
    if (errors.length) {
      for (const error of errors) console.error(error);
      process.exitCode = 1;
    } else {
      writeFileSync(args[4], `${JSON.stringify(bundle, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
      console.log(`Configuration preview only. ${bundle.apps.length} Apps, ${bundle.constraints.fields.length} leaf fields. Business execution NOT IMPLEMENTED.`);
    }
  } catch {
    console.error('Unable to read local inputs, initialize bundled schemas, or exclusively create the output. Existing output is never overwritten.');
    process.exitCode = 2;
  }
}
