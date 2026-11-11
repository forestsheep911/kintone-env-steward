import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const schema = JSON.parse(readFileSync(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/capability-catalog.schema.json', import.meta.url), 'utf8'));
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/capability-catalog/${name}.synthetic.json`, import.meta.url), 'utf8'));
const discovery = fixture('discovery');
const mutation = fixture('future-mutation');
const write = (doc) => doc.capabilities.field.update;
const read = (doc) => doc.capabilities.app.read;

for (const [name, document] of [['discovery', discovery], ['future mutation', mutation]]) {
  test(`actual schema accepts ${name}`, () => assert.equal(validate(document), true, JSON.stringify(validate.errors)));
}

test('implementation origin is consistent without asserting authenticity', () => {
  const doc = structuredClone(mutation);
  doc.catalog_kind = 'implementation';
  for (const operation of Object.values(doc.capabilities.field)) {
    for (const evidence of operation.evidence ?? []) evidence.origin = 'real';
  }
  assert.equal(validate(doc), true, JSON.stringify(validate.errors));
});

const invalidCases = [
  ['unsupported version', discovery, (d) => d.schema_version = '99', '/schema_version', 'const'],
  ['unsupported state', discovery, (d) => read(d).maturity = 'executable', '/capabilities/app/read/maturity', 'const'],
  ['unsupported operation', discovery, (d) => d.capabilities.app.upsert = read(d), '/capabilities/app', 'additionalProperties'],
  ['write disguised as read', discovery, (d) => d.capabilities.app.create = read(d), '/capabilities/app/create/maturity', 'const'],
  ['read disguised as write', mutation, (d) => d.capabilities.field.read = write(d), '/capabilities/field/read/maturity', 'const'],
  ['empty evidence', mutation, (d) => write(d).evidence = [], '/capabilities/field/update/evidence', 'minItems'],
  ['missing evidence', mutation, (d) => delete write(d).evidence, '/capabilities/field/update', 'required'],
  ['missing recovery', mutation, (d) => delete write(d).recovery, '/capabilities/field/update', 'required'],
  ['unknown executable dependencies', mutation, (d) => write(d).dependencies.knowledge = 'unknown', '/capabilities/field/update/dependencies/knowledge', 'const'],
  ['extra root property', discovery, (d) => d.approved = true, '', 'additionalProperties'],
  ['extra nested property', mutation, (d) => write(d).adapter.secret = 'never-print-this-token', '/capabilities/field/update/adapter', 'additionalProperties'],
  ['whitespace string', discovery, (d) => read(d).scope = ' \t\n', '/capabilities/app/read/scope', 'pattern'],
  ['synthetic implementation evidence', mutation, (d) => d.catalog_kind = 'implementation', '/capabilities/field/update/evidence/0/origin', 'const'],
  ['real evidence in synthetic example', discovery, (d) => read(d).evidence[0].origin = 'real', '/capabilities/app/read/evidence/0/origin', 'const'],
  ['uncovered operation with adapter', discovery, (d) => d.capabilities.app.create.adapter = read(d).adapter, '/capabilities/app/create', 'additionalProperties'],
  ['read with mutation activation', discovery, (d) => read(d).effects.activation = 'deploy', '/capabilities/app/read/effects/activation', 'const'],
  ['read with recovery', discovery, (d) => read(d).recovery = write(mutation).recovery, '/capabilities/app/read', 'unevaluatedProperties'],
  ['unimplemented adapter', discovery, (d) => read(d).adapter.status = 'proposed', '/capabilities/app/read/adapter/status', 'const'],
  ['planner lacking planning test', mutation, (d) => d.capabilities.field.create.evidence.pop(), '/capabilities/field/create/evidence', 'contains'],
  ['executable with untested recovery', mutation, (d) => write(d).recovery.support = 'documented', '/capabilities/field/update/recovery/support', 'const'],
];
for (const kind of ['implementation', 'planning-test', 'isolated-execution', 'readback', 'business-acceptance', 'recovery-test']) {
  invalidCases.push([`executable missing ${kind}`, mutation, (d) => write(d).evidence = write(d).evidence.filter((e) => e.kind !== kind), '/capabilities/field/update/evidence', 'contains']);
}
for (const [name, source, change, path, keyword] of invalidCases) {
  test(`schema rejects ${name} with relevant diagnostic`, () => {
    const document = structuredClone(source);
    change(document);
    assert.equal(validate(document), false);
    assert.ok(validate.errors.some((e) => e.instancePath === path && e.keyword === keyword), JSON.stringify(validate.errors));
  });
}

const cli = (...args) => spawnSync(process.execPath, [join(root, 'tools/validate-capabilities.mjs'), ...args], { encoding: 'utf8', cwd: tmpdir() });
test('real CLI accepts both fixtures independently of current directory', () => {
  for (const name of ['discovery', 'future-mutation']) {
    const result = cli(join(root, `tests/fixtures/capability-catalog/${name}.synthetic.json`));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Valid capability catalog/);
  }
});
test('real CLI usage, help and filesystem failures have distinct status', () => {
  assert.equal(cli('--help').status, 0);
  for (const args of [[], ['--unknown'], ['--help', 'extra'], ['one', 'two']]) {
    const result = cli(...args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage:/);
  }
  const missing = cli(join(root, 'tests/fixtures/does-not-exist.json'));
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /Unable to read/);
  assert.equal(cli(root).status, 2);
});

for (const [name, source, diagnostic] of [
  ['schema failure', JSON.stringify({ ...discovery, schema_version: 'never-print-this-token' }), /\/schema_version: const constraint/],
  ['malformed JSON', '{"token":"never-print-this-token"', /Invalid JSON at offset/],
  ['empty file', '', /Invalid JSON/],
  ['comment', '// never-print-this-token\n' + JSON.stringify(discovery), /Invalid JSON at offset/],
  ['trailing comma', '{"a":1,}', /Invalid JSON at offset/],
  ['duplicate key', '{"a":1,"a":2}', /Duplicate object key at offset/],
  ['escaped duplicate key', '{"a":1,"\\u0061":2}', /Duplicate object key at offset/],
  ['nested duplicate key', '{"outer":[{"a":1,"a":2}]}', /Duplicate object key at offset/],
  ['multiple JSON values', '{} {}', /Invalid JSON at offset/],
  ['secret property', JSON.stringify({ ...discovery, 'never-print-this-token': true }), /additionalProperties constraint/],
  ['custom capability name', JSON.stringify({ ...discovery, capabilities: { ...discovery.capabilities, never_print_this_token: { unsupported: {} } } }), /\/capabilities\/\[key\]: additionalProperties constraint/],
  ['custom operation name', JSON.stringify({ ...discovery, capabilities: { abc: { never_print_this_token: { evidence: [{ origin: 'real' }] } } } }), /\/capabilities\/\[key\]\/\[key\]\/evidence\/0\/origin/],
]) {
  test(`real CLI rejects ${name}, preserves input and omits raw values`, () => {
    const directory = mkdtempSync(join(tmpdir(), 'capability-catalog-'));
    try {
      const path = join(directory, 'input.json');
      writeFileSync(path, source);
      const result = cli(path);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, diagnostic);
      assert.doesNotMatch(result.stderr + result.stdout, /never[-_]print[-_]this[-_]token/);
      assert.equal(readFileSync(path, 'utf8'), source);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

test('real CLI identifies missing fields and evidence constraints without input values', () => {
  const directory = mkdtempSync(join(tmpdir(), 'capability-diagnostics-'));
  try {
    const doc = structuredClone(mutation);
    delete write(doc).recovery;
    write(doc).evidence = write(doc).evidence.filter((e) => e.kind !== 'readback');
    write(doc).description = 'never-print-this-token';
    const path = join(directory, 'input.json');
    writeFileSync(path, JSON.stringify(doc));
    const result = cli(path);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Missing field recovery/);
    assert.match(result.stderr, /contains constraint failed \(#\/properties\/evidence/);
    assert.match(result.stderr, /Expected "readback"/);
    assert.doesNotMatch(result.stderr, /never-print-this-token/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
