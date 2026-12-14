import { realpathSync } from 'node:fs';
import { createSourceBusinessRunner } from './source-business/runtime.mjs';
import { buildSourceBlueprint } from './source-business/blueprint.mjs';
import { loadDomain } from './source-business/registry.mjs';
import { validateBlueprint, catalogFor } from './source-business/model.mjs';
import { checkedFile, readJson } from './source-business/store.mjs';

const usage = 'Usage: node tools/source-business.mjs blueprint|validate|preview|execute|verify|reconcile --workspace <path> [mode-specific options]. Developer demonstration only; no ordinary-user approval or external completion claim.';
const [mode, ...args] = process.argv.slice(2);
const common = ['workspace', 'environment', 'origin'];
const modes = {
  blueprint: ['workspace', 'research-root', 'system', 'rule-bindings', 'output'],
  validate: ['workspace', 'blueprint'],
  preview: [...common, 'blueprint', 'configuration-run', 'input', 'output'],
  execute: [...common, 'run', 'expected-preview-sha256'],
  verify: [...common, 'run', 'output'], reconcile: [...common, 'run', 'output'],
};
if (mode === '--help' && args.length === 0) console.log(`${usage}\npreview accepts a closed preparation or command file. execute sends at most one reviewed atomic bulk. verify/reconcile never write remotely. Unknown outcomes stop and keep the aggregate claim.`);
else {
  const required = modes[mode], options = {}; let valid = required && args.length === required.length * 2;
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index]?.slice(2);
    if (!args[index]?.startsWith('--') || !required?.includes(key) || Object.hasOwn(options, key) || !args[index + 1] || args[index + 1].startsWith('--')) valid = false;
    options[key] = args[index + 1];
  }
  if (!valid || required.some((key) => !options[key])) { console.error(usage); process.exitCode = 2; }
  else {
    let result;
    try {
      if (mode === 'blueprint') result = await buildSourceBlueprint({ workspace: options.workspace, researchRoot: options['research-root'], systemId: options.system, ruleBindings: readJson(checkedFile(realpathSync(options.workspace), options['rule-bindings'])), output: options.output });
      else if (mode === 'validate') {
        const workspace = realpathSync(options.workspace), blueprint = readJson(checkedFile(workspace, options.blueprint)), domain = await loadDomain(blueprint.model?.id);
        validateBlueprint(blueprint, domain.definition, workspace);
        result = { kind: 'source-blueprint-validated', system: domain.definition.id, apps: catalogFor(domain.definition).systems[0].apps.length };
      } else {
        const runner = createSourceBusinessRunner(), target = { workspace: options.workspace, environmentId: options.environment, expectedOrigin: options.origin };
        if (mode === 'preview') result = await runner.preview(target, { blueprint: options.blueprint, configuration_run: options['configuration-run'], input: options.input }, options.output);
        else if (mode === 'execute') result = await runner.execute(target, options.run, options['expected-preview-sha256']);
        else result = await runner[mode](target, options.run, options.output);
      }
    } catch (error) { result = { kind: 'refused', reason: typeof error.code === 'string' && /^[a-z0-9-]+$/.test(error.code) ? error.code : 'local-operation-failed' }; }
    console.log(JSON.stringify(result));
    process.exitCode = !result.localStateWarning && ['source-blueprint-validated', 'previewed', 'business-action-verified', 'already-applied', 'historical-action-verified', 'reconciled-committed'].includes(result.kind) ? 0 : 1;
  }
}
