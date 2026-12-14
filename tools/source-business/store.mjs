import { readFileSync, writeFileSync, openSync, closeSync, fsyncSync, mkdirSync, existsSync, realpathSync, renameSync, unlinkSync } from 'node:fs';
import { resolve, relative, isAbsolute, dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { parseStrictJson } from '../strict-json.mjs';
import { requireBusiness } from './pure.mjs';

export function inside(root, path) {
  const full = resolve(root, path), part = relative(root, full);
  requireBusiness(part && part !== '..' && !part.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(part), 'path-outside-workspace');
  return full;
}
export function checkedFile(workspace, path) {
  const full = inside(workspace, path);
  requireBusiness(realpathSync(full) === full, 'source-symlink');
  return full;
}
export function readJson(path) {
  const bytes = readFileSync(path), parsed = parseStrictJson(bytes.toString('utf8'));
  requireBusiness(!parsed.errors.length, 'invalid-json');
  return parsed.value;
}
function syncDirectory(path) { const fd = openSync(path, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } }
export function durable(path, value) {
  const fd = openSync(path, 'wx', 0o600);
  try { writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`); fsyncSync(fd); } finally { closeSync(fd); }
  syncDirectory(dirname(path));
}
export function atomic(path, value) {
  const temp = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  durable(temp, value); renameSync(temp, path); syncDirectory(dirname(path));
}
export function secureDirectory(path) {
  let ancestor = path;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  requireBusiness(realpathSync(ancestor) === ancestor, 'state-symlink');
  mkdirSync(path, { recursive: true, mode: 0o700 });
  requireBusiness(realpathSync(path) === path, 'state-symlink');
  return path;
}
export function newRun(workspace, path) {
  const full = inside(join(workspace, 'outputs', 'kintone-env-steward'), resolve(workspace, path));
  requireBusiness(!existsSync(full), 'run-already-exists');
  secureDirectory(full); return full;
}
export function existingRun(workspace, path) {
  const full = inside(join(workspace, 'outputs', 'kintone-env-steward'), resolve(workspace, path));
  requireBusiness(realpathSync(full) === full, 'run-symlink'); return full;
}
export function exclusive(path, value) {
  try { durable(path, value); } catch (error) { if (error.code === 'EEXIST') requireBusiness(false, 'scope-already-claimed'); throw error; }
  return () => releaseOwned(path, value);
}
export function releaseOwned(path, value) {
  requireBusiness(JSON.stringify(readJson(path)) === JSON.stringify(value), 'claim-owner-mismatch');
  unlinkSync(path); syncDirectory(dirname(path));
}
