import { previewInventoryDevelopment, executeInventoryDevelopment, previewInventoryDevelopmentRecovery, executeInventoryDevelopmentRecovery, previewInventoryDevelopmentContinuation, executeInventoryDevelopmentContinuation } from './inventory-deployment.mjs';
const usage = 'Usage: npm run deploy:inventory:development -- preview|execute|recovery-preview|recovery-execute|continuation-preview|continuation-execute --workspace <workspace> --environment <id> --origin <https-origin> --blueprint <file> --operations <file> --plan <file> --capacity-evidence <file> (--output <new-directory> | --run <preview-directory> --expected-preview-sha256 <digest>)';
const [mode, ...args] = process.argv.slice(2);
if (mode === '--help' && !args.length) console.log(`${usage}\nConfiguration only. Business execution NOT IMPLEMENTED. Exit codes: 0 completed; 1 refused or stopped; 2 usage or local I/O failure. No generic resume or cleanup. recovery-preview also requires --original-run, --original-plan, --original-capacity-evidence and --draft-evidence. continuation-preview requires --predecessor-run, --predecessor-plan and --predecessor-capacity-evidence. Each scoped execute derives its historical paths from the reviewed preview.`);
else {
  const isPreview = ['preview', 'recovery-preview', 'continuation-preview'].includes(mode);
  const required = ['workspace', 'environment', 'origin', 'blueprint', 'operations', 'plan', 'capacity-evidence', ...(isPreview ? ['output'] : ['run', 'expected-preview-sha256']), ...(mode === 'recovery-preview' ? ['original-run', 'original-plan', 'original-capacity-evidence', 'draft-evidence'] : []), ...(mode === 'continuation-preview' ? ['predecessor-run', 'predecessor-plan', 'predecessor-capacity-evidence'] : [])];
  const options = {};
  let valid = ['preview', 'execute', 'recovery-preview', 'recovery-execute', 'continuation-preview', 'continuation-execute'].includes(mode) && args.length === required.length * 2;
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]?.slice(2);
    if (!args[i]?.startsWith('--') || !required.includes(key) || Object.hasOwn(options, key) || !args[i + 1] || args[i + 1].startsWith('-')) valid = false;
    options[key] = args[i + 1];
  }
  if (!valid || required.some((key) => !options[key])) { console.error(usage); process.exitCode = 2; }
  else {
    const target = { workspace: options.workspace, environmentId: options.environment, expectedOrigin: options.origin };
    const sources = { blueprint: options.blueprint, operations: options.operations, plan: options.plan, capacityEvidence: options['capacity-evidence'] };
    const actions = {
      preview: () => previewInventoryDevelopment(target, sources, options.output),
      execute: () => executeInventoryDevelopment(target, sources, options.run, options['expected-preview-sha256']),
      'recovery-preview': () => previewInventoryDevelopmentRecovery(target, sources, { directory: options['original-run'], plan_path: options['original-plan'], capacity_path: options['original-capacity-evidence'] }, options['draft-evidence'], options.output),
      'recovery-execute': () => executeInventoryDevelopmentRecovery(target, sources, options.run, options['expected-preview-sha256']),
      'continuation-preview': () => previewInventoryDevelopmentContinuation(target, sources, { directory: options['predecessor-run'], plan_path: options['predecessor-plan'], capacity_path: options['predecessor-capacity-evidence'] }, options.output),
      'continuation-execute': () => executeInventoryDevelopmentContinuation(target, sources, options.run, options['expected-preview-sha256']),
    };
    const result = await actions[mode]();
    console.log(JSON.stringify(result));
    process.exitCode = ['previewed', 'configuration-verified'].includes(result.kind) ? 0 : result.exitCode ?? 1;
  }
}
