import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { requireBusiness, digest } from './pure.mjs';
import { durable, readJson } from './store.mjs';

const references = new URL('../../plugins/kintone-env-steward/skills/kintone-env-steward/references/', import.meta.url);
const ajv = new Ajv2020({ strict: true, allErrors: true });
ajv.addSchema(JSON.parse(readFileSync(new URL('source-business-input.schema.json', references))));
const check = ajv.compile(JSON.parse(readFileSync(new URL('source-business-evidence.schema.json', references))));
export function checkArtifact(value, kind) { requireBusiness(check(value) && (!kind || value.kind === kind), 'invalid-business-evidence'); return value; }
export function saveArtifact(run, name, value) { checkArtifact(value); durable(join(run, name), value); return digest(value); }
export function readArtifact(path, kind) { return checkArtifact(readJson(path), kind); }
export const observationIdentity = ({ guard, roles, manifests }) => ({ guard, roles, manifests });
export const observationDigest = (snapshot) => digest(observationIdentity(snapshot));
