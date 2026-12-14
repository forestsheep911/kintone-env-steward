import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { digest } from '../source-business/pure.mjs';
const root = new URL('../../', import.meta.url);
const references = 'plugins/kintone-env-steward/skills/kintone-env-steward/references/';
export function implementationClosure() {
  const files = new Set(['package-lock.json', 'tools/rfq-collaboration-v3.mjs', 'tools/rfq-collaboration-migrate.mjs', 'tools/rfq-entry.mjs', 'tools/rfq-refusal.mjs', 'tools/subsystem-configuration.mjs', 'tools/subsystem-deployment.mjs', 'tools/strict-json.mjs', 'customizations/rfq-collaboration-v3/entry.js', 'customizations/rfq-entry/entry.js']);
  for (const dir of ['tools/rfq-collaboration-v3/', 'tools/rfq-entry/', 'tools/source-business/', 'tools/source-business/domains/']) for (const file of readdirSync(new URL(dir, root))) if (/\.(mjs|py)$/.test(file)) files.add(dir + file);
  for (const file of readdirSync(new URL(references, root))) if (/^(rfq-|source-business-|subsystem-catalog)/.test(file)) files.add(references + file);
  for (const name of ['readonly-runtime', 'yaml-lite', 'validate-environments']) files.add(`plugins/kintone-env-steward/skills/kintone-env-steward/scripts/${name}.mjs`);
  return [...files].sort().map(path => ({ path, sha256: digest(readFileSync(new URL(path, root))) }));
}
export const implementationDigest = () => digest(implementationClosure());
export function predecessorImplementationDigest() {
  const references = '../../plugins/kintone-env-steward/skills/kintone-env-steward/references/';
  const names = ['./runtime.mjs', './contract.mjs', './binding.mjs', './configuration.mjs', '../rfq-entry.mjs', ...['runtime', 'binding', 'model', 'pure', 'store', 'native', 'transport', 'registry', 'transaction', 'evidence', 'history', 'blueprint', 'process-lock'].map(n => `../source-business/${n}.mjs`), '../source-business/process-lock.py', '../source-business/domains/nonstandard-rfq.mjs', '../subsystem-configuration.mjs', '../subsystem-deployment.mjs', '../strict-json.mjs', '../../package-lock.json'];
  names.push(...['readonly-runtime', 'yaml-lite', 'validate-environments'].map(name => `../../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/${name}.mjs`));
  names.push(...['rfq-entry-evidence', 'rfq-entry-policy', 'rfq-entry-binding', 'rfq-entry-configuration-preview', 'rfq-entry-configuration-evidence', 'source-business-blueprint', 'source-business-input', 'source-business-evidence', 'subsystem-catalog'].map(name => `${references}${name}.schema.json`));
  return digest(names.map(name => ({ name, sha: digest(readFileSync(new URL(name, new URL('../rfq-entry/runtime.mjs', import.meta.url)))) })));
}
export const customizationPath = fileURLToPath(new URL('customizations/rfq-collaboration-v3/entry.js', root));
