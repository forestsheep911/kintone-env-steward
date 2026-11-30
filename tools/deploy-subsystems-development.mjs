import { createSubsystemDeployer } from './subsystem-deployment.mjs';
const usage = 'Usage: node tools/deploy-subsystems-development.mjs preview|execute|verify|recovery-preview|recovery-execute --workspace <path> --environment <id> --origin <https-origin> --catalog <file> --bindings <file> --capacity-evidence <file> --system <id> [--output <new-run> | --run <run> --expected-preview-sha256 <digest>] [--recovery-capacity-evidence <file>]';
const [mode, ...args] = process.argv.slice(2);
if (mode === '--help' && !args.length) console.log(`${usage}\nNew App configuration only. Space creation and business execution are not implemented. Unknown writes stop; partial systems require a narrowly supported recovery preview.`);
else {
  const required = ['workspace', 'environment', 'origin', 'catalog', 'bindings', 'capacity-evidence', 'system', ...(mode === 'preview' ? ['output'] : ['run']), ...(['execute', 'recovery-execute'].includes(mode) ? ['expected-preview-sha256'] : []), ...(mode?.startsWith('recovery-') ? ['recovery-capacity-evidence'] : [])];
  const options = {}; let valid = ['preview', 'execute', 'verify', 'recovery-preview', 'recovery-execute'].includes(mode) && args.length === required.length * 2;
  for (let i = 0; i < args.length; i += 2) { const key = args[i]?.slice(2); if (!args[i]?.startsWith('--') || !required.includes(key) || Object.hasOwn(options, key) || !args[i + 1] || args[i + 1].startsWith('-')) valid = false; options[key] = args[i + 1]; }
  if (!valid || required.some((key) => !options[key])) { console.error(usage); process.exitCode = 2; }
  else {
    const deployer = createSubsystemDeployer(), target = { workspace: options.workspace, environmentId: options.environment, expectedOrigin: options.origin }, sources = { catalog: options.catalog, bindings: options.bindings, capacityEvidence: options['capacity-evidence'] };
    const result = mode === 'recovery-preview' ? await deployer.recoveryPreview(target, sources, options.system, options.run, options['recovery-capacity-evidence']) : mode === 'recovery-execute' ? await deployer.recoveryExecute(target, sources, options.system, options.run, options['expected-preview-sha256'], options['recovery-capacity-evidence']) : await deployer[mode](target, sources, options.system, options.output ?? options.run, options['expected-preview-sha256']); console.log(JSON.stringify(result)); process.exitCode = ['previewed', 'recovery-previewed', 'configuration-verified'].includes(result.kind) ? 0 : 1;
  }
}
