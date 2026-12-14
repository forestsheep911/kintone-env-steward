import { createMachineConfigurationEntryRunner } from './machine-configuration-entry/runtime.mjs';

const usage = 'Usage: node tools/machine-configuration-entry.mjs preview|execute|reconcile --workspace <path> --environment <id> --origin <url> [mode options]. Native immutable synthetic machine configuration requests only.';
const [mode, ...args] = process.argv.slice(2), common = ['workspace', 'environment', 'origin'];
const modes = {
  preview: [...common, 'blueprint', 'configuration-run', 'entry-binding', 'command-record-id', 'output'],
  execute: [...common, 'run', 'expected-preview-sha256'],
  reconcile: [...common, 'run', 'output'],
};
if (mode === '--help' && !args.length) console.log(`${usage}\nPreview binds a native Creator and exact command. Execute sends one reviewed atomic bulk. Reconcile never resends. No actor, owner or arbitrary input overrides are accepted.`);
else {
  const required = modes[mode], options = {}; let valid = Boolean(required) && args.length === required.length * 2;
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]?.slice(2);
    if (!args[i]?.startsWith('--') || !required?.includes(key) || Object.hasOwn(options, key) || !args[i + 1] || args[i + 1].startsWith('--')) valid = false;
    options[key] = args[i + 1];
  }
  if (!valid || required.some((key) => !options[key])) { console.error(usage); process.exitCode = 2; }
  else {
    const runner = createMachineConfigurationEntryRunner(), target = { workspace: options.workspace, environmentId: options.environment, expectedOrigin: options.origin }; let result;
    try {
      if (mode === 'preview') result = await runner.preview(target, { blueprint: options.blueprint, configuration_run: options['configuration-run'], entry_binding: options['entry-binding'], commandRecordId: options['command-record-id'] }, options.output);
      else if (mode === 'execute') result = await runner.execute(target, options.run, options['expected-preview-sha256']);
      else result = await runner.reconcile(target, options.run, options.output);
    } catch { result = { kind: 'refused', reason: 'local-operation-failed' }; }
    console.log(JSON.stringify(result));
    process.exitCode = ['previewed', 'business-action-verified', 'already-applied', 'reconciled-committed', 'business-refusal-verified', 'reconciled-refusal'].includes(result.kind) ? 0 : 1;
  }
}
