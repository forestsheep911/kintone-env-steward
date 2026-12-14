import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import { blueprintSha256, validateBlueprint, validateChangePlan } from '../tools/blueprint-plan-validation.mjs';
import { compareBlueprintReadback } from '../tools/compare-blueprint-readback.mjs';
import { compileBlueprintConfiguration } from '../tools/compile-blueprint-form.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixturePath = (name) => join(root, `tests/fixtures/blueprint-plan/${name}.synthetic.json`);
const bytes = readFileSync(fixturePath('blueprint'));
const blueprint = JSON.parse(bytes);
const plan = JSON.parse(readFileSync(fixturePath('plan')));
const copy = (value) => structuredClone(value);
const check = (p, b = blueprint, source = bytes) => validateChangePlan(p, b, source);
const app = (b) => b.apps.contacts;
const cli = (name, ...args) => spawnSync(process.execPath, [join(root, `tools/validate-${name}.mjs`), ...args], { encoding: 'utf8', cwd: tmpdir() });
const bound = (p, b) => {
  const source = Buffer.from(JSON.stringify(b));
  p.blueprint = { blueprint_id: b.blueprint_id, sha256: blueprintSha256(source) };
  return source;
};

for (const [name, document] of [['blueprint', blueprint], ['change-plan', plan]]) {
  test(`bundled ${name} schema accepts synthetic fixture under strict Ajv`, () => {
    const schema = JSON.parse(readFileSync(join(root, `plugins/kintone-env-steward/skills/kintone-env-steward/references/${name}.schema.json`)));
    const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
    assert.equal(validate(document), true, JSON.stringify(validate.errors));
  });
}

test('single-App synthetic draft validates with exact supplied bytes', () => {
  assert.deepEqual(validateBlueprint(blueprint), []);
  assert.deepEqual(check(plan), []);
});

test('compiles required date-times, minute calculation and numeric views together', () => {
  const input = fixturePath('duty-duration');
  const draft = JSON.parse(readFileSync(input));
  assert.deepEqual(validateBlueprint(draft), []);
  const result = spawnSync(process.execPath,
    [join(root, 'tools/compile-blueprint-form.mjs'), input, 'duty'], { encoding: 'utf8', cwd: tmpdir() });
  assert.equal(result.status, 0, result.stderr);
  const compiled = JSON.parse(result.stdout);
  assert.deepEqual(compiled.properties.start_at,
    { type: 'DATETIME', code: 'start_at', label: '开始日期时间', required: true, defaultNowValue: true });
  assert.equal(compiled.properties.end_at.defaultNowValue, false);
  assert.equal(compiled.properties.duration_minutes.expression, '(end_at-start_at)/60');
  assert.equal(compiled.properties.duration_minutes.displayScale, '0');
  assert.equal(compiled.views['有效时段'].filterCond, 'duration_minutes >= "0"');
  assert.equal(compiled.views['待更正'].filterCond, 'duration_minutes <= "-1"');
  assert.equal(compiled.views['待更正'].sort, 'start_at desc');

  const invalidTimes = copy(draft);
  invalidTimes.apps.duty.fields.end.required = false;
  assert.match(validateBlueprint(invalidTimes).join('\n'), /two distinct required date-time fields/);
  const invalidFilter = copy(draft);
  invalidFilter.apps.duty.views[0].filter.field = 'location';
  assert.match(validateBlueprint(invalidFilter).join('\n'), /number or calculated field/);
  invalidFilter.apps.duty.views[0].filter.field = 'minutes';
  invalidFilter.apps.duty.views[0].filter.operator = '<';
  assert.match(validateBlueprint(invalidFilter).join('\n'), /\/operator: enum constraint failed/);
});

test('compiles a fixed-zone business date and calendar-day native views', () => {
  const input = fixturePath('business-date');
  const draft = JSON.parse(readFileSync(input));
  assert.deepEqual(validateBlueprint(draft), []);
  const result = spawnSync(process.execPath,
    [join(root, 'tools/compile-blueprint-form.mjs'), input, 'patrol'], { encoding: 'utf8', cwd: tmpdir() });
  assert.equal(result.status, 0, result.stderr);
  const compiled = JSON.parse(result.stdout);
  assert.equal(compiled.properties.business_day.type, 'SINGLE_LINE_TEXT');
  assert.equal(compiled.properties.business_day.expression, 'DATE_FORMAT(visit_at, "YYYY-MM-dd", "Asia/Shanghai")');
  assert.equal(compiled.properties.business_day.hideExpression, false);
  assert.equal(compiled.views['2026-12-31 巡场记录'].filterCond, 'business_day = "2026-12-31"');
  assert.equal(compiled.views['2027-01-01 巡场记录'].filterCond, 'business_day = "2027-01-01"');

  const badZone = copy(draft);
  badZone.apps.patrol.fields.day.business_date.time_zone = 'Asia/Unknown_City';
  assert.match(validateBlueprint(badZone).join('\n'), /recognized regional time zone/);
  const badSource = copy(draft);
  badSource.apps.patrol.fields.day.business_date.datetime = 'patrol_no';
  assert.match(validateBlueprint(badSource).join('\n'), /requires a required date-time field/);
  const badView = copy(draft);
  badView.apps.patrol.views[0].filter.business_date = '2026-02-29';
  assert.match(validateBlueprint(badView).join('\n'), /valid calendar date/);
  badView.apps.patrol.views[0].filter = { field: 'area', business_date: '2028-02-29' };
  assert.match(validateBlueprint(badView).join('\n'), /derived business-date field/);
  badView.apps.patrol.views[0].filter.field = 'day';
  assert.deepEqual(validateBlueprint(badView), []);
});

const invalidBlueprints = [
  ['version', (b) => b.schema_version = '99', /const/],
  ['unknown root property', (b) => b.approved = true, /additionalProperties/],
  ['blank description', (b) => b.description = ' \n\t', /pattern/],
  ['no Apps', (b) => b.apps = {}, /minProperties/],
  ['numeric App identity', (b) => b.apps['123'] = app(b), /propertyNames/],
  ['physical App ID', (b) => app(b).app_id = '123', /additionalProperties/],
  ['missing purpose', (b) => delete app(b).purpose, /required/],
  ['no fields', (b) => app(b).fields = {}, /minProperties/],
  ['unsupported field type', (b) => app(b).fields.amount.type = 'lookup', /enum/],
  ['field payload', (b) => app(b).fields.amount.payload = {}, /additionalProperties/],
  ['unsafe field code', (b) => app(b).fields.amount.code = '123', /pattern/],
  ['duplicate field codes', (b) => app(b).fields.amount.code = 'ContactName', /duplicate field code/],
  ['dangling field', (b) => app(b).layout[0].fields.push('foreign'), /unknown local field/],
  ['repeat field in row', (b) => app(b).layout[0].fields.push('amount'), /uniqueItems/],
  ['repeat field across rows', (b) => app(b).layout.push({ fields: ['amount'] }), /repeated field/],
  ['missing layout field', (b) => app(b).layout[0].fields.pop(), /every declared field/],
  ['no acceptance', (b) => app(b).acceptance = {}, /minProperties/],
  ['missing acceptance', (b) => delete app(b).acceptance, /required/],
  ['acceptance result', (b) => app(b).acceptance.capture_contact.passed = true, /additionalProperties/],
  ['unsupported acceptance method', (b) => app(b).acceptance.capture_contact.method = 'executed', /const/],
];
for (const [name, change, diagnostic] of invalidBlueprints) {
  test(`blueprint rejects ${name}`, () => {
    const b = copy(blueprint);
    change(b);
    assert.match(validateBlueprint(b).join('\n'), diagnostic);
  });
}

const invalidPlans = [
  ['version', (p) => p.schema_version = '99', /const/],
  ['approval claim', (p) => p.approved = true, /additionalProperties/],
  ['approved status', (p) => p.status = 'approved', /const/],
  ['executable status', (p) => p.status = 'executable', /const/],
  ['foreign blueprint ID', (p) => p.blueprint.blueprint_id = 'other', /identity mismatch/],
  ['digest mismatch', (p) => p.blueprint.sha256 = 'f'.repeat(64), /digest mismatch/],
  ['digest syntax', (p) => p.blueprint.sha256 = 'F'.repeat(64), /pattern/],
  ['existing App preservation change', (p) => p.target.existing_apps_policy = 'replace', /const/],
  ['unsupported Space location form', (p) => p.target.creation_location = { kind: 'space', space_id: '1' }, /const/],
  ['environment-root location', (p) => p.target.creation_location = { kind: 'environment' }, /const/],
  ['guest location', (p) => p.target.creation_location = { kind: 'guest-space', space_id: '1' }, /const/],
  ['target physical App ID', (p) => p.target.app_id = '123', /additionalProperties/],
  ['baseline coverage claim', (p) => p.baseline.coverage = 'complete', /const/],
  ['baseline absent with evidence', (p) => p.baseline.status = 'absent', /additionalProperties/],
  ['baseline verified absence', (p) => p.baseline = { status: 'verified-absent' }, /const/],
  ['baseline origin mismatch', (p) => p.baseline.environment_origin = 'https://other.example.invalid', /target origin mismatch/],
  ['baseline provenance mismatch', (p) => p.baseline.provenance = 'real', /provenance mismatch/],
  ['impossible calendar date', (p) => p.baseline.captured_at = '2026-02-30T00:00:00Z', /calendar timestamp/],
  ['invalid timestamp', (p) => p.baseline.captured_at = 'today', /pattern/],
  ['missing recovery', (p) => delete p.recovery, /required/],
  ['empty recovery', (p) => p.recovery.boundaries = [], /minItems/],
  ['automatic rollback', (p) => p.recovery.automatic_rollback = true, /const/],
  ['delete recovery', (p) => p.recovery.strategy = 'delete', /const/],
  ['missing future gate', (p) => p.future_execution_gates.pop(), /minItems/],
  ['repeated future gate', (p) => p.future_execution_gates[0] = p.future_execution_gates[1], /uniqueItems/],
  ['completed gate claim', (p) => p.future_execution_gates[0] = { gate: 'verified-operation-support', satisfied: true }, /enum/],
  ['unknown action', (p) => p.steps[1].action = 'update_app', /const/],
  ['duplicate step ID', (p) => p.steps[1].id = p.steps[0].id, /duplicate step/],
  ['unknown blueprint App', (p) => p.steps[0].blueprint_app = 'foreign', /unknown blueprint App/],
  ['same name used as logical App', (p) => p.steps[0].blueprint_app = 'synthetic_contacts', /unknown blueprint App/],
  ['numeric creation reference', (p) => p.steps[0].blueprint_app = '123', /pattern/],
  ['foreign create binding', (p) => p.steps[1].target.created_by = 'foreign_create', /preceding create_app/],
  ['noncreate binding', (p) => p.steps[2].target.created_by = p.steps[1].id, /preceding create_app/],
  ['missing creation dependency', (p) => p.steps[1].depends_on = [], /target creation/],
  ['skipped fields dependency', (p) => p.steps[2].depends_on = ['create_contacts'], /same App prior phase/],
  ['skipped layout dependency', (p) => p.steps[3].depends_on = ['fields_contacts'], /same App prior phase/],
  ['dangling dependency', (p) => p.steps[1].depends_on = ['missing'], /earlier step/],
  ['self dependency', (p) => p.steps[1].depends_on.push('fields_contacts'), /earlier step/],
  ['cycle', (p) => p.steps[0].depends_on = ['deploy_contacts'], /earlier step/],
  ['forward target', (p) => [p.steps[0], p.steps[1]] = [p.steps[1], p.steps[0]], /preceding create_app/],
  ['physical step target', (p) => p.steps[1].target = { app_id: '123' }, /additionalProperties/],
  ['target ID injection', (p) => p.steps[1].target.app_id = 123, /additionalProperties/],
  ['creation result injection', (p) => p.steps[0].result = { app_id: '123' }, /additionalProperties/],
  ['copied desired configuration', (p) => p.steps[1].fields = app(blueprint).fields, /additionalProperties/],
  ['missing acceptance', (p) => p.verification.acceptance = [], /minItems/],
  ['foreign acceptance App', (p) => p.verification.acceptance[0].blueprint_app = 'foreign', /acceptance reference/],
  ['foreign acceptance criterion', (p) => p.verification.acceptance[0].criterion = 'foreign', /acceptance reference/],
  ['repeated acceptance', (p) => p.verification.acceptance.push(p.verification.acceptance[0]), /uniqueItems/],
  ['submission treated as completion', (p) => p.verification.deployment = 'request-succeeded', /const/],
  ['configuration result claim', (p) => p.verification.configuration = 'passed', /const/],
];
for (const [name, change, diagnostic] of invalidPlans) {
  test(`plan rejects ${name}`, () => {
    const p = copy(plan);
    change(p);
    assert.match(check(p).join('\n'), diagnostic);
  });
}

for (const action of ['create_app', 'add_fields', 'apply_layout', 'deploy_app']) {
  test(`plan requires exactly one ${action} per App`, () => {
    const missing = copy(plan);
    missing.steps = missing.steps.filter((step) => step.action !== action);
    assert.match(check(missing).join('\n'), new RegExp(`exactly one ${action}`));
    const duplicate = copy(plan);
    const extra = copy(duplicate.steps.find((step) => step.action === action));
    extra.id = 'duplicate_phase';
    duplicate.steps.push(extra);
    assert.match(check(duplicate).join('\n'), new RegExp(`exactly one ${action}`));
  });
}

for (const origin of ['http://synthetic.example.invalid', 'https://synthetic.example.invalid/', 'https://synthetic.example.invalid/path', 'https://synthetic.example.invalid?x=1', 'https://synthetic.example.invalid#x', 'https://user:pass@synthetic.example.invalid', 'https://SYNTHETIC.example.invalid', 'https://synthetic.example.invalid:443', ' https://synthetic.example.invalid', 'file:///tmp/input']) {
  test(`plan rejects noncanonical or unsafe origin ${origin}`, () => {
    const p = copy(plan);
    p.target.environment_origin = origin;
    assert.match(check(p).join('\n'), /canonical HTTPS origin/);
  });
}

function multipleApps() {
  const b = copy(blueprint);
  b.apps.activities = copy(app(b));
  const p = copy(plan);
  const otherSteps = copy(p.steps).map((step) => {
    step.id = step.id.replace('contacts', 'activities');
    step.depends_on = step.depends_on.map((id) => id.replace('contacts', 'activities'));
    if (step.action === 'create_app') step.blueprint_app = 'activities';
    else step.target.created_by = 'create_activities';
    return step;
  });
  p.steps = p.steps.flatMap((step, i) => [step, otherSteps[i]]);
  p.verification.acceptance.push({ blueprint_app: 'activities', criterion: 'capture_contact' });
  p.system.apps.push({ blueprint_app: 'activities', created_by: 'create_activities' });
  return { b, p, source: bound(p, b) };
}

test('independent Apps may have identical names and interleaved phases', () => {
  const { b, p, source } = multipleApps();
  assert.deepEqual(check(p, b, source), []);
});

test('foreign App phases cannot satisfy the same-owner predecessor', () => {
  for (const [index, dependency] of [[4, 'fields_activities'], [6, 'layout_activities']]) {
    const { b, p, source } = multipleApps();
    p.steps[index].depends_on = ['create_contacts', dependency];
    assert.match(check(p, b, source).join('\n'), /same App prior phase/);
  }
});

test('foreign target binding cannot move a phase to another owner', () => {
  const { b, p, source } = multipleApps();
  p.steps[4].target.created_by = 'create_activities';
  assert.match(check(p, b, source).join('\n'), /exactly one apply_layout/);
});

test('all blueprint Apps and acceptance criteria must be planned', () => {
  const { b, p } = multipleApps();
  p.steps = copy(plan.steps);
  p.verification.acceptance = copy(plan.verification.acceptance);
  b.apps.contacts.acceptance.second = copy(app(b).acceptance.capture_contact);
  const source = bound(p, b);
  const errors = check(p, b, source).join('\n');
  assert.match(errors, /exactly one create_app/);
  assert.match(errors, /every blueprint acceptance/);
});

test('inherited object names resolve only when explicitly declared', () => {
  const missingApp = copy(plan);
  missingApp.steps[0].blueprint_app = 'constructor';
  assert.match(check(missingApp).join('\n'), /unknown blueprint App/);
  const missingField = copy(blueprint);
  app(missingField).layout[0].fields.push('constructor');
  assert.match(validateBlueprint(missingField).join('\n'), /unknown local field/);
  const b = copy(blueprint);
  b.apps.constructor = app(b);
  delete b.apps.contacts;
  b.apps.constructor.fields.constructor = b.apps.constructor.fields.amount;
  delete b.apps.constructor.fields.amount;
  b.apps.constructor.layout[0].fields[1] = 'constructor';
  const p = copy(plan);
  p.steps[0].blueprint_app = 'constructor';
  p.system.apps[0].blueprint_app = 'constructor';
  p.verification.acceptance[0].blueprint_app = 'constructor';
  assert.deepEqual(check(p, b, bound(p, b)), []);
});

test('drafts allow absent baseline, unknown dependencies and declared real provenance', () => {
  const p = copy(plan);
  p.baseline = { status: 'absent' };
  p.provenance = p.capacity.provenance = 'real';
  assert.deepEqual(check(p), []);
  const referenced = copy(plan);
  referenced.provenance = referenced.baseline.provenance = referenced.capacity.provenance = 'real';
  assert.deepEqual(check(referenced), []);
});

test('byte binding detects whitespace change and identity is checked independently', () => {
  assert.match(check(plan, blueprint, Buffer.concat([bytes, Buffer.from('\n')])).join('\n'), /digest mismatch/);
  const b = copy(blueprint);
  b.blueprint_id = 'different';
  const p = copy(plan);
  const source = Buffer.from(JSON.stringify(b));
  p.blueprint.sha256 = blueprintSha256(source);
  assert.match(check(p, b, source).join('\n'), /identity mismatch/);
});

test('semantic validation never resolves inert source references or calls fetch', () => {
  const oldFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('Network access is forbidden in this test.'); };
  try {
    for (const source_ref of ['https://nonexistent.example.invalid/private', '/definitely/nonexistent/baseline.json']) {
      const p = copy(plan);
      p.baseline.source_ref = source_ref;
      assert.deepEqual(check(p), []);
    }
  } finally {
    globalThis.fetch = oldFetch;
  }
});

const withFiles = (run) => {
  const directory = mkdtempSync(join(tmpdir(), 'blueprint-plan-'));
  try {
    const b = join(directory, 'blueprint.json');
    const p = join(directory, 'plan.json');
    writeFileSync(b, bytes);
    writeFileSync(p, JSON.stringify(plan));
    run({ b, p });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

test('real CLIs accept fixtures from another directory without changing inputs', () => withFiles(({ b, p }) => {
  const before = [readFileSync(b), readFileSync(p)];
  const bp = cli('blueprint', b);
  assert.equal(bp.status, 0, bp.stderr);
  assert.match(bp.stdout, /Valid blueprint; execution readiness not assessed/);
  const result = cli('plan', p, '--blueprint', b);
  assert.equal(result.status, 3, result.stderr);
  assert.equal(result.stdout.trim(), 'Draft valid; declared App capacity unknown (capacity-review-missing); execution readiness not assessed.\nCapacity counts: App additions=1; Space additions=0; projected Apps=unknown; App headroom=unknown.');
  assert.deepEqual([readFileSync(b), readFileSync(p)], before);
}));

test('real CLIs reject invalid usage and unreadable explicit inputs with exit 2', () => {
  for (const name of ['blueprint', 'plan']) {
    assert.equal(cli(name, '--help').status, 0);
    for (const args of [[], ['--unknown'], ['--help', 'extra'], ['a', '--wrong', 'b'], ['a', '--blueprint', 'b', '--blueprint', 'c']]) {
      const result = cli(name, ...args);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /Usage:/);
    }
  }
  for (const result of [cli('blueprint', '/definitely/missing'), cli('blueprint', root), cli('plan', fixturePath('plan'), '--blueprint', '/definitely/missing'), cli('plan', '/definitely/missing', '--blueprint', fixturePath('blueprint'))]) {
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Unable to read/);
  }
});

for (const [name, source, diagnostic] of [
  ['malformed', '{"token":"never-print-this-token"', /Invalid JSON/],
  ['empty', '', /Invalid JSON/],
  ['comments', '// never-print-this-token\n{}', /Invalid JSON/],
  ['trailing comma', '{"token":"never-print-this-token",}', /Invalid JSON/],
  ['decoded duplicate keys', '{"a":1,"\\u0061":2}', /Duplicate object key/],
  ['nested duplicate keys', '{"a":[{"b":1,"b":2}]}', /Duplicate object key/],
  ['multiple roots', '{} {}', /Invalid JSON/],
  ['invalid UTF-8', Buffer.from([0xff]), /Invalid JSON encoding/],
]) {
  for (const input of ['blueprint', 'plan']) {
    test(`real CLI rejects ${name} in ${input}, preserves input and omits values`, () => withFiles(({ b, p }) => {
      const path = input === 'blueprint' ? b : p;
      writeFileSync(path, source);
      const before = readFileSync(path);
      const result = input === 'blueprint' ? cli('blueprint', b) : cli('plan', p, '--blueprint', b);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, diagnostic);
      assert.doesNotMatch(result.stdout + result.stderr, /never-print-this-token/);
      assert.deepEqual(readFileSync(path), before);
      if (input === 'blueprint') {
        const planResult = cli('plan', p, '--blueprint', b);
        assert.equal(planResult.status, 1);
        assert.match(planResult.stderr, diagnostic);
      }
    }));
  }
}

test('real CLIs redact logical identifiers, input values and property names in diagnostics', () => withFiles(({ b, p }) => {
  const doc = copy(blueprint);
  doc.apps.never_print_this_token = app(doc);
  delete doc.apps.contacts;
  doc.apps.never_print_this_token.fields.amount.type = 'never-print-this-token';
  writeFileSync(b, JSON.stringify(doc));
  const blueprintResult = cli('blueprint', b);
  assert.equal(blueprintResult.status, 1);
  assert.match(blueprintResult.stderr, /enum constraint/);
  assert.doesNotMatch(blueprintResult.stderr, /never.print.this.token/);
  const numericKey = copy(blueprint);
  numericKey.apps['123'] = { ...app(numericKey), name: '' };
  writeFileSync(b, JSON.stringify(numericKey));
  const numericResult = cli('blueprint', b);
  assert.equal(numericResult.status, 1);
  assert.match(numericResult.stderr, /\/apps\/\[key\]\/name/);
  assert.doesNotMatch(numericResult.stderr, /\/apps\/123/);
  const draft = copy(plan);
  draft.steps[1].target.created_by = 'never_print_this_token';
  draft['never-print-this-token'] = true;
  writeFileSync(p, JSON.stringify(draft));
  writeFileSync(b, bytes);
  const schemaResult = cli('plan', p, '--blueprint', b);
  assert.equal(schemaResult.status, 1);
  assert.doesNotMatch(schemaResult.stderr, /never.print.this.token/);
  delete draft['never-print-this-token'];
  writeFileSync(p, JSON.stringify(draft));
  const semanticResult = cli('plan', p, '--blueprint', b);
  assert.equal(semanticResult.status, 1);
  assert.match(semanticResult.stderr, /preceding create_app/);
  assert.doesNotMatch(semanticResult.stderr, /never.print.this.token/);
}));

test('real plan CLI verifies byte binding and leaves inert baseline references unopened', () => withFiles(({ b, p }) => {
  const draft = copy(plan);
  draft.baseline.source_ref = '/definitely/missing/baseline.json';
  writeFileSync(p, JSON.stringify(draft));
  assert.equal(cli('plan', p, '--blueprint', b).status, 3);
  writeFileSync(b, Buffer.concat([bytes, Buffer.from('\n')]));
  const result = cli('plan', p, '--blueprint', b);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /byte digest mismatch/);
}));

const packingPath = fixturePath('packing-inspection');
const packing = JSON.parse(readFileSync(packingPath));
const packingApp = (b) => b.apps.packing;
const compile = (...args) => spawnSync(process.execPath, [join(root, 'tools/compile-blueprint-form.mjs'), ...args], { encoding: 'utf8', cwd: tmpdir() });

test('v0.2 compiles the packing form in order with no target IDs', () => {
  assert.deepEqual(validateBlueprint(packing), []);
  const result = compile(packingPath, 'packing');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    properties: {
      batch: { type: 'SINGLE_LINE_TEXT', code: 'batch', label: '包装批次', required: true, unique: true },
      zone: { type: 'SINGLE_LINE_TEXT', code: 'zone', label: '展区', required: true },
      details: {
        type: 'SUBTABLE', code: 'details', label: '检查明细', fields: {
          part: { type: 'SINGLE_LINE_TEXT', code: 'part', label: '检查部位', required: true },
          result: {
            type: 'DROP_DOWN', code: 'result', label: '结果', required: true,
            options: { 合格: { label: '合格', index: '0' }, 需跟进: { label: '需跟进', index: '1' } },
          },
        },
      },
      supplement: { type: 'GROUP', code: 'supplement', label: '补充信息', openGroup: false },
      memo: { type: 'MULTI_LINE_TEXT', code: 'memo', label: '交接备注', required: false },
    },
    layout: [
      { type: 'ROW', fields: [
        { type: 'SINGLE_LINE_TEXT', code: 'batch', size: { width: '220' } },
        { type: 'SINGLE_LINE_TEXT', code: 'zone', size: { width: '220' } },
      ] },
      { type: 'SUBTABLE', code: 'details', fields: [
        { type: 'SINGLE_LINE_TEXT', code: 'part', size: { width: '180' } },
        { type: 'DROP_DOWN', code: 'result', size: { width: '150' } },
      ] },
      { type: 'GROUP', code: 'supplement', layout: [{ type: 'ROW', fields: [
        { type: 'MULTI_LINE_TEXT', code: 'memo', size: { width: '360', innerHeight: '100' } },
      ] }] },
    ],
  });
});

test('compiler still accepts v0.1 flat rows and rejects an absent App', () => {
  const result = compile(fixturePath('blueprint'), 'contacts');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).layout, [{ type: 'ROW', fields: [
    { type: 'SINGLE_LINE_TEXT', code: 'ContactName' },
    { type: 'NUMBER', code: 'Amount' },
  ] }]);
  const missing = compile(packingPath, 'missing');
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout, '');
});

test('v0.2 rejects misbound, repeated and missing nested fields and invalid field settings', () => {
  const invalid = [
    [(a) => { a.fields.supplement.layout[0].fields.push('batch'); }, /repeated field reference/],
    [(a) => { a.fields.details.layout[0].fields.push('outside'); }, /unknown local field reference/],
    [(a) => { a.fields.details.layout[0].fields.pop(); }, /every declared field/],
    [(a) => { a.layout[1].fields[0] = { field: 'details', width: 300 }; }, /take no placement size/],
    [(a) => { a.layout.splice(1, 1); a.fields.supplement.layout[0].fields.push('details'); }, /groups may contain only leaf fields/],
    [(a) => { a.layout.splice(2, 1); }, /every declared field/],
    [(a) => { a.layout[0].fields[1].inner_height = 100; }, /inner height requires/],
    [(a) => { a.fields.details.fields.part.code = 'memo'; }, /duplicate field code/],
    [(a) => { const { options } = a.fields.details.fields.outcome; options.push({ ...options[0], label: '重复' }); }, /enum-values/],
    [(a) => { delete a.fields.details.fields.outcome.options; }, /required/],
    [(a) => { a.fields.details.fields.outcome.unique = true; }, /additionalProperties/],
    [(a) => { delete a.fields.supplement.open_by_default; }, /required/],
  ];
  for (const [alter, diagnostic] of invalid) {
    const blueprint = copy(packing);
    alter(packingApp(blueprint));
    assert.match(validateBlueprint(blueprint).join('\n'), diagnostic);
  }
});

test('a plan binds the packing form and each of its acceptance references', () => {
  const source = readFileSync(packingPath);
  const draft = copy(plan);
  draft.blueprint = { blueprint_id: packing.blueprint_id, sha256: blueprintSha256(source) };
  draft.steps[0].blueprint_app = 'packing';
  draft.system.apps[0].blueprint_app = 'packing';
  draft.verification.acceptance = Object.keys(packingApp(packing).acceptance).map((criterion) => ({
    blueprint_app: 'packing', criterion,
  }));
  assert.deepEqual(validateChangePlan(draft, packing, source), []);
});

const handoverPath = fixturePath('handover-views');
const handover = JSON.parse(readFileSync(handoverPath));
const handoverApp = (blueprint) => blueprint.apps.handover;

test('v0.2 compiles a native conversion and verifies its published display scale', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'number-conversion-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'blueprint.json');
  const b = copy(handover);
  const { fields, layout } = handoverApp(b);
  fields.priority.minimum = '25';
  fields.priority.code = 'actual_cm';
  fields.converted = {
    type: 'calculated', code: 'converted', label: '换算长度（米）', ownership: 'derived',
    calculation: { input: 'priority', divisor: 100, display_scale: 2 },
  };
  layout.push({ fields: ['converted'] });
  writeFileSync(path, JSON.stringify(b));
  const result = compile(path, 'handover');
  assert.equal(result.status, 0, result.stderr);
  const compiled = JSON.parse(result.stdout);
  assert.equal(compiled.properties.actual_cm.minValue, '25');
  assert.deepEqual(compiled.properties.converted, {
    type: 'CALC', code: 'converted', label: '换算长度（米）',
    expression: 'actual_cm/100', format: 'NUMBER', displayScale: '2',
  });
  assert.deepEqual(compiled.layout.at(-1).fields, [{ type: 'CALC', code: 'converted' }]);

  const appFields = copy(compiled.properties);
  const observed = {
    'app/form/fields': { properties: appFields, revision: '4' },
    'app/form/layout': { layout: compiled.layout, revision: '4' },
  };
  const form = { properties: compiled.properties, layout: compiled.layout };
  assert.equal(compareBlueprintReadback(form, observed).matches, true);
  appFields.converted.displayScale = '0';
  assert.deepEqual(compareBlueprintReadback(form, observed).differences, ['/properties/converted/displayScale']);
});

test('v0.2 binds conversion fields to a number in their own layout scope', () => {
  const b = copy(packing);
  const { fields, layout } = packingApp(b);
  const table = fields.details;
  table.fields.part.type = 'number';
  const calculation = { input: 'part', divisor: 1000, display_scale: 2 };
  const converted = { type: 'calculated', code: 'converted', label: '换算重量', ownership: 'derived', calculation };
  table.fields.converted = converted;
  table.layout[0].fields.push('converted');
  assert.deepEqual(validateBlueprint(b), []);

  for (const input of ['missing', 'converted', 'memo']) {
    calculation.input = input;
    assert.match(validateBlueprint(b).join('\n'), /calculation\/input: reference a number field at the same table level/);
  }
  calculation.input = 'part';
  calculation.divisor = 0;
  assert.match(validateBlueprint(b).join('\n'), /divisor: minimum/);
  calculation.divisor = 1000;
  delete table.fields.converted;
  table.layout[0].fields.pop();
  fields.converted = converted;
  layout.push({ fields: ['converted'] });
  assert.match(validateBlueprint(b).join('\n'), /calculation\/input: reference a number field at the same table level/);
});

test('v0.2 compiles native whole-unit limits and detects missing limits after publishing', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'number-limits-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'blueprint.json');
  const b = copy(handover);
  Object.assign(handoverApp(b).fields.priority, { minimum: '100', maximum: '9223372036854775807' });
  writeFileSync(path, JSON.stringify(b));
  const result = compile(path, 'handover');
  assert.equal(result.status, 0, result.stderr);
  const { properties, layout } = JSON.parse(result.stdout);
  assert.equal(properties.priority.minValue, '100');
  assert.equal(properties.priority.maxValue, '9223372036854775807');

  const observed = {
    'app/form/fields': { properties: copy(properties), revision: '4' },
    'app/form/layout': { layout, revision: '4' },
  };
  assert.equal(compareBlueprintReadback({ properties, layout }, observed).matches, true);
  delete observed['app/form/fields'].properties.priority.minValue;
  assert.deepEqual(compareBlueprintReadback({ properties, layout }, observed).differences, ['/properties/priority/minValue']);
});

test('v0.2 rejects unrepresentable native bounds before requests can be compiled', () => {
  const invalid = [
    [{ minimum: '0.1' }, /decimal-bounds constraint failed/],
    [{ minimum: '0.1235', scale: 3 }, /decimal-bounds constraint failed/],
    [{ minimum: 100 }, /type constraint failed/],
    [{ minimum: '-9223372036854775809' }, /signed 64-bit integer range/],
    [{ maximum: '9223372036854775808' }, /signed 64-bit integer range/],
    [{ minimum: '100', maximum: '99' }, /decimal-bounds constraint failed/],
  ];
  for (const [bounds, diagnostic] of invalid) {
    const b = copy(handover);
    Object.assign(handoverApp(b).fields.priority, bounds);
    assert.match(validateBlueprint(b).join('\n'), diagnostic);
  }
  const b = copy(handover);
  handoverApp(b).fields.item.minimum = '100';
  assert.match(validateBlueprint(b).join('\n'), /additionalProperties/);
});

test('decimal bounds widen to the nearest native whole units', () => {
  const b = copy(handover);
  Object.assign(handoverApp(b).fields.priority, { scale: 3, minimum: '-1.5', maximum: '2.25' });
  assert.deepEqual(validateBlueprint(b), []);
  const { priority } = compileBlueprintConfiguration(handoverApp(b)).properties;
  assert.deepEqual([priority.minValue, priority.maxValue, priority.displayScale], ['-2', '3', '3']);
});

test('compiler preserves the three native views, filter values and sort directions', () => {
  const result = compile(handoverPath, 'handover');
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.properties.due.type, 'DATE');
  assert.deepEqual(output.views, {
    '现场｜待分派': {
      type: 'LIST', name: '现场｜待分派', index: '0',
      fields: ['item_no', 'subject', 'priority', 'stage'],
      filterCond: 'stage in ("待分派")', sort: 'priority desc, item_no asc',
    },
    '库房｜待发放': {
      type: 'LIST', name: '库房｜待发放', index: '1',
      fields: ['item_no', 'subject', 'due', 'stage'],
      filterCond: 'stage in ("待发放")', sort: 'due asc, item_no asc',
    },
    '全部记录': {
      type: 'LIST', name: '全部记录', index: '2',
      fields: ['item_no', 'subject', 'stage', 'scope'],
      filterCond: '', sort: 'item_no asc',
    },
  });
});

test('compiler escapes literal Kintone query values without changing dropdown labels', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'view-filters-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'blueprint.json');
  const b = copy(handover);
  const special = '引号"及\\反斜线';
  handoverApp(b).fields.stage.options.push({ value: 'special', label: special });
  handoverApp(b).views[0].filter.values.push('special');
  writeFileSync(path, JSON.stringify(b));
  const result = compile(path, 'handover');
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.properties.stage.options[special].label, special);
  assert.equal(output.views['现场｜待分派'].filterCond, 'stage in ("待分派", "引号\\"及\\\\反斜线")');
});

test('blueprint validates view names, field references, dropdown values and sort rules', () => {
  const invalid = [
    [(app) => { app.views[1].name = app.views[0].name; }, /duplicate view name/],
    [(app) => { app.views[0].columns[0] = 'absent'; }, /view columns/],
    [(app) => { app.views[0].filter.field = 'priority'; }, /option values of an enum field/],
    [(app) => { app.views[0].filter.values.push('missing'); }, /option values of an enum field/],
    [(app) => { app.views[0].filter.values[0] = '待分派'; }, /pattern/],
    [(app) => { app.views[0].sort[0].field = 'stage'; }, /date or date-time field/],
    [(app) => { app.views[0].sort[0].field = 'number'; }, /repeated sort field/],
    [(app) => { app.views[0].sort[0].direction = 'other'; }, /enum/],
    [(app) => { app.views[0].filterCond = 'scope in ("共用")'; }, /additionalProperties/],
  ];
  for (const [change, diagnostic] of invalid) {
    const b = copy(handover);
    change(handoverApp(b));
    assert.match(validateBlueprint(b).join('\n'), diagnostic);
  }
  const nested = copy(packing);
  packingApp(nested).views = [{ name: '错误的明细列表', columns: ['part'], sort: [{ field: 'batch', direction: 'asc' }] }];
  assert.match(validateBlueprint(nested).join('\n'), /outside tables/);
});

const reportsPath = fixturePath('exhibition-reports');
const reportsBlueprint = JSON.parse(readFileSync(reportsPath));

test('a required user selection compiles into the form, layout and view columns', () => {
  const draft = copy(reportsBlueprint);
  const inspection = draft.apps.inspection;
  inspection.fields.owner = {
    type: 'user', code: 'review_owner', label: '负责人', required: true, ownership: 'draft', multiple: false,
  };
  inspection.layout[0].fields.push({ field: 'owner', width: 220 });
  inspection.views[0].columns.push('owner');

  assert.deepEqual(validateBlueprint(draft), []);
  const compiled = compileBlueprintConfiguration(inspection);
  assert.deepEqual(compiled.properties.review_owner, {
    type: 'USER_SELECT', code: 'review_owner', label: '负责人', required: true,
  });
  assert.deepEqual(compiled.layout[0].fields.at(-1), {
    type: 'USER_SELECT', code: 'review_owner', size: { width: '220' },
  });
  assert.equal(compiled.views['待跟进'].fields.at(-1), 'review_owner');
});

test('compiler emits the native sum and count reports alongside existing form and view output', () => {
  const materials = compile(reportsPath, 'materials');
  assert.equal(materials.status, 0, materials.stderr);
  assert.deepEqual(JSON.parse(materials.stdout).reports, {
    '有效物料按展区': {
      chartType: 'COLUMN', chartMode: 'NORMAL', name: '有效物料按展区', index: '0',
      groups: [{ code: 'zone' }], aggregations: [{ type: 'SUM', code: 'quantity' }],
      filterCond: 'item_status in ("有效")', sorts: [{ by: 'GROUP1', order: 'ASC' }],
      periodicReport: null,
    },
  });

  const inspection = compile(reportsPath, 'inspection');
  assert.equal(inspection.status, 0, inspection.stderr);
  const output = JSON.parse(inspection.stdout);
  assert.deepEqual(output.layout[2].fields[0].size, { width: '600', innerHeight: '125' });
  assert.equal(output.views['待跟进'].filterCond, 'result in ("待跟进")');
  assert.deepEqual(output.reports, {
    '展区待跟进数量': {
      chartType: 'COLUMN', chartMode: 'NORMAL', name: '展区待跟进数量', index: '0',
      groups: [{ code: 'zone' }], aggregations: [{ type: 'COUNT' }],
      filterCond: 'result in ("待跟进")', sorts: [{ by: 'GROUP1', order: 'ASC' }],
      periodicReport: null,
    },
  });
  assert.equal(Object.hasOwn(JSON.parse(compile(handoverPath, 'handover').stdout), 'reports'), false);
});

test('compiles a native table report by business date and zone in the declared order', () => {
  const input = fixturePath('patrol-table-report');
  const draft = JSON.parse(readFileSync(input));
  assert.deepEqual(validateBlueprint(draft), []);
  const result = spawnSync(process.execPath,
    [join(root, 'tools/compile-blueprint-form.mjs'), input, 'patrol'], { encoding: 'utf8', cwd: tmpdir() });
  assert.equal(result.status, 0, result.stderr);
  const compiled = JSON.parse(result.stdout);
  assert.deepEqual(compiled.reports['每日各展区巡查次数'], {
    chartType: 'TABLE', name: '每日各展区巡查次数', index: '0',
    groups: [{ code: 'day' }, { code: 'zone' }], aggregations: [{ type: 'COUNT' }],
    filterCond: '', sorts: [{ by: 'GROUP1', order: 'ASC' }, { by: 'GROUP2', order: 'ASC' }], periodicReport: null,
  });
  assert.equal(compiled.properties.day.expression, 'DATE_FORMAT(when, "YYYY-MM-dd", "Asia/Shanghai")');

  const report = draft.apps.patrol.reports[0];
  report.group_by[1].field = 'day';
  assert.match(validateBlueprint(draft).join('\n'), /repeated group field/);
  report.group_by[1].field = 'visit';
  assert.match(validateBlueprint(draft).join('\n'), /derived business-date fields outside tables/);
});

test('reports preserve declarations in order and allow sorting totals without a filter', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'blueprint-reports-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'blueprint.json');
  const blueprint = copy(reportsBlueprint);
  blueprint.apps.materials.reports.push({
    name: '总数', group_by: 'zone', aggregate: { type: 'count' },
    sort: { by: 'total', direction: 'desc' },
  });
  writeFileSync(path, JSON.stringify(blueprint));
  const result = compile(path, 'materials');
  assert.equal(result.status, 0, result.stderr);
  const { reports } = JSON.parse(result.stdout);
  assert.equal(reports['有效物料按展区'].index, '0');
  assert.equal(reports['总数'].index, '1');
  assert.equal(reports['总数'].filterCond, '');
  assert.deepEqual(reports['总数'].sorts, [{ by: 'TOTAL', order: 'DESC' }]);
});

test('blueprint rejects invalid report field references, chart names and arbitrary queries', () => {
  const invalid = [
    [(report) => { report.group_by = 'quantity'; }, /group_by/],
    [(report) => { report.aggregate.field = 'zone'; }, /sum requires a number field/],
    [(report) => { report.aggregate.field = 'missing'; }, /sum requires a number field/],
    [(report) => { report.aggregate = { type: 'count', field: 'quantity' }; }, /oneOf/],
    [(report) => { report.filter.values.push('unknown'); }, /option values of an enum field/],
    [(report) => { report.filterCond = 'user = "admin"'; }, /additionalProperties/],
    [(report) => { report.sort.by = 'group3'; }, /enum/],
    [(report) => { report.name = 'A'.repeat(65); }, /maxLength/],
  ];
  for (const [change, diagnostic] of invalid) {
    const blueprint = copy(reportsBlueprint);
    change(blueprint.apps.materials.reports[0]);
    assert.match(validateBlueprint(blueprint).join('\n'), diagnostic);
  }

  const blueprint = copy(reportsBlueprint);
  const app = blueprint.apps.materials;
  app.reports.push(copy(app.reports[0]));
  assert.match(validateBlueprint(blueprint).join('\n'), /duplicate report name/);

  const nested = copy(packing);
  packingApp(nested).reports = [{
    name: '无效的明细字段', group_by: 'part',
    aggregate: { type: 'sum', field: 'quantity' }, sort: { by: 'group', direction: 'asc' },
  }];
  const errors = validateBlueprint(nested).join('\n');
  assert.match(errors, /group_by: an enum field outside a table/);
  assert.match(errors, /aggregate: sum requires a number field outside a table/);
});

const exhibitionPlanPath = fixturePath('exhibition-plan');
const exhibitionPlan = JSON.parse(readFileSync(exhibitionPlanPath));
const reportsBytes = readFileSync(reportsPath);
const exhibitionCheck = (draft) => check(draft, reportsBlueprint, reportsBytes).join('\n');
const planStep = (draft, id) => draft.steps.find((step) => step.id === id);

test('v0.2 plan covers the mobile intake form, lists and count report in a Space', () => {
  const result = cli('plan', exhibitionPlanPath, '--blueprint', reportsPath);
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stdout, /Draft valid; declared App capacity unknown/);

  const alternative = copy(exhibitionPlan);
  const first = alternative.steps.findIndex(({ id }) => id === 'lists_inspection');
  const second = alternative.steps.findIndex(({ id }) => id === 'graphs_inspection');
  [alternative.steps[first], alternative.steps[second]] = [alternative.steps[second], alternative.steps[first]];
  assert.equal(exhibitionCheck(alternative), '');
});

test('v0.2 requires an existing ordinary Space and thread with positive decimal IDs', () => {
  const kind = 'existing-ordinary-space';
  for (const location of [
    { kind: 'environment' },
    { kind: 'guest-space', space_id: '12', thread_id: '21' },
    { kind, space_id: '12' },
    { kind, space_id: 12, thread_id: '21' },
    { kind, space_id: '012', thread_id: '21' },
    { kind, space_id: '12', thread_id: '0' },
  ]) {
    const draft = copy(exhibitionPlan);
    draft.target.creation_location = location;
    assert.match(exhibitionCheck(draft), /creation_location/);
  }
});

test('settings steps require a matching blueprint configuration', () => {
  for (const action of ['apply_views', 'apply_reports', 'apply_reminders']) {
    const draft = copy(plan);
    draft.steps.push({ id: 'settings', action, target: { created_by: 'create_contacts' }, depends_on: ['layout_contacts'] });
    assert.match(check(draft).join('\n'), new RegExp(`${action} requires a matching blueprint configuration`));
  }
});

test('v0.2 requires exactly one step for each declared list or report collection', () => {
  for (const [id, action] of [['lists_inspection', 'apply_views'], ['graphs_inspection', 'apply_reports']]) {
    const missing = copy(exhibitionPlan);
    missing.steps = missing.steps.filter((step) => step.id !== id);
    assert.match(exhibitionCheck(missing), new RegExp(`exactly one ${action}`));
    const duplicate = copy(exhibitionPlan);
    duplicate.steps.push({ ...planStep(duplicate, id), id: 'extra_configuration' });
    assert.match(exhibitionCheck(duplicate), new RegExp(`exactly one ${action}`));
  }
});

test('v0.2 binds each settings step to a matching App and that App’s layout', () => {
  const wrongOwner = copy(exhibitionPlan);
  Object.assign(planStep(wrongOwner, 'lists_inspection'), {
    target: { created_by: 'create_materials' },
    depends_on: ['layout_materials'],
  });
  assert.match(exhibitionCheck(wrongOwner), /apply_views requires a matching blueprint configuration/);

  const wrongLayout = copy(exhibitionPlan);
  planStep(wrongLayout, 'graphs_inspection').depends_on = ['layout_materials', 'fields_inspection'];
  assert.match(exhibitionCheck(wrongLayout), /same App prior phase/);
});

test('v0.2 deployment requires both settings steps when an App declares lists and reports', () => {
  for (const dependency of ['lists_inspection', 'graphs_inspection']) {
    const draft = copy(exhibitionPlan);
    planStep(draft, 'deploy_inspection').depends_on = [dependency];
    assert.match(exhibitionCheck(draft), /same App prior phase/);
  }
});
