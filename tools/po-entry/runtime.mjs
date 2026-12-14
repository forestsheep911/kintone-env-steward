import { readFileSync } from 'node:fs';
import { createNativeRequestRunner } from '../native-request/runner.mjs';
import { digest } from '../source-business/pure.mjs';
import * as contract from './contract.mjs';
import { loadEntryBinding, verifyEntryBinding } from './binding.mjs';

const root = new URL('../../', import.meta.url);
const skill = 'plugins/kintone-env-steward/skills/kintone-env-steward/';
const schemaNames = ['po-entry-evidence', 'source-business-blueprint', 'source-business-input', 'source-business-evidence', 'subsystem-catalog'];
const evidenceSchema = JSON.parse(readFileSync(new URL(skill + 'references/po-entry-evidence.schema.json', root)));

function implementationDigest() {
  const paths = [
    'package-lock.json', 'tools/po-entry.mjs', 'tools/native-request/runner.mjs', 'customizations/po-entry/entry.js',
    'tools/rfq-collaboration-v3/readonly-transport.mjs', 'tools/subsystem-configuration.mjs', 'tools/subsystem-deployment.mjs', 'tools/strict-json.mjs',
    ...['binding', 'configuration', 'contract', 'runtime'].map(name => `tools/po-entry/${name}.mjs`),
    ...['runtime', 'binding', 'model', 'pure', 'store', 'native', 'transport', 'registry', 'transaction', 'evidence', 'history', 'blueprint', 'process-lock'].map(name => `tools/source-business/${name}.mjs`),
    'tools/source-business/process-lock.py', 'tools/source-business/domains/po-commission-release.mjs',
    ...['readonly-runtime', 'yaml-lite', 'validate-environments'].map(name => `${skill}scripts/${name}.mjs`),
    ...schemaNames.map(name => `${skill}references/${name}.schema.json`),
  ];
  return digest(paths.map(path => ({ path, sha256: digest(readFileSync(new URL(path, root))) })));
}

export function createPoEntryRunner(dependencies) {
  return createNativeRequestRunner({
    namespace: 'po', systemId: 'po_commission_release', evidenceSchema, implementationDigest,
    loadEntryBinding, verifyEntryBinding, contract,
  }, dependencies);
}
