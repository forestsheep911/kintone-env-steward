import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { assessPlanCapacity, blueprintSha256, validateChangePlan } from '../tools/blueprint-plan-validation.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const bytes = readFileSync(join(root, 'tests/fixtures/blueprint-plan/blueprint.synthetic.json'));
const blueprint = JSON.parse(bytes);
const plan = JSON.parse(readFileSync(join(root, 'tests/fixtures/blueprint-plan/plan.synthetic.json')));
const review = { as_of: '2026-11-11T01:00:00Z', max_age_seconds: 1800 };
const copy = (value) => structuredClone(value);
const assess = (p = plan, context = review) => assessPlanCapacity(p, blueprint, bytes, context);

const invalid = [
  ['missing manifest', (p) => delete p.system, /required/],
  ['empty manifest', (p) => p.system.apps = [], /minItems/],
  ['duplicate manifest App', (p) => p.system.apps.push(copy(p.system.apps[0])), /duplicate manifest App/],
  ['foreign manifest App', (p) => p.system.apps[0].blueprint_app = 'foreign', /unknown blueprint App/],
  ['inherited manifest App', (p) => p.system.apps[0].blueprint_app = 'constructor', /unknown blueprint App/],
  ['missing producer', (p) => p.system.apps[0].created_by = 'foreign', /producer must create/],
  ['inherited producer', (p) => p.system.apps[0].created_by = 'constructor', /producer must create/],
  ['noncreation producer', (p) => p.system.apps[0].created_by = 'fields_contacts', /producer must create/],
  ['physical manifest identity', (p) => p.system.apps[0].app_id = '1', /additionalProperties/],
  ['copied manifest config', (p) => p.system.apps[0].fields = {}, /additionalProperties/],
  ['preserved manifest list', (p) => p.system.preserved_apps = ['1'], /additionalProperties/],
  ['exclusivity claim', (p) => p.system.space_policy = 'verified-exclusive', /const/],
  ['Space creation', (p) => p.target.creation_location.kind = 'new-space', /const/],
  ['missing thread', (p) => delete p.target.creation_location.thread_id, /required/],
  ['guest ID', (p) => p.target.creation_location.guest_space_id = '1', /additionalProperties/],
  ['step location override', (p) => p.steps[0].creation_location = p.target.creation_location, /additionalProperties/],
  ['step move', (p) => p.steps[1].action = 'move_app', /const/],
  ['missing capacity', (p) => delete p.capacity, /required/],
  ['absent with quota', (p) => p.capacity.status = 'absent', /additionalProperties/],
  ['foreign count origin', (p) => p.capacity.environment_origin = 'https://other.example.invalid', /target origin mismatch/],
  ['count provenance mismatch', (p) => p.capacity.provenance = 'real', /provenance mismatch/],
  ['App scope', (p) => p.capacity.scope = 'space', /const/],
  ['invented coverage', (p) => p.capacity.coverage = 'principal-visible', /enum/],
  ['invalid calendar count time', (p) => p.capacity.captured_at = '2026-02-30T00:00:00Z', /calendar timestamp/],
  ['invalid count time syntax', (p) => p.capacity.captured_at = '2026-11-11T00:30:00.000Z', /pattern/],
  ['blank quota source', (p) => p.capacity.quota.source_ref = ' \n', /pattern/],
  ['blank usage source', (p) => p.capacity.usage.source_ref = '', /pattern/],
  ['supplied additions', (p) => p.capacity.required_app_additions = 0, /additionalProperties/],
  ['deletion credits', (p) => p.capacity.deleted_app_count = 100, /additionalProperties/],
  ['permission claim', (p) => p.capacity.permissions_verified = true, /additionalProperties/],
  ['readiness claim', (p) => p.capacity.execution_readiness = 'ready', /additionalProperties/],
  ['unsafe projection', (p) => p.capacity.usage.app_count = Number.MAX_SAFE_INTEGER, /projected App count/],
];
for (const name of ['space_id', 'thread_id']) {
  for (const value of ['0', '-1', '01', '1.0', '1e2', ' 1', 1, '9007199254740992']) {
    invalid.push([`${name} ${JSON.stringify(value)}`, (p) => p.target.creation_location[name] = value, /constraint|safe positive integer/]);
  }
}
for (const [key, field] of [['quota', 'app_limit'], ['usage', 'app_count']]) {
  for (const value of [-1, 0.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    invalid.push([`${field} ${JSON.stringify(value)}`, (p) => p.capacity[key][field] = value, /constraint/]);
  }
}
for (const [name, change, diagnostic] of invalid) {
  test(`capacity boundary rejects ${name} before assessment`, () => {
    const p = copy(plan);
    change(p);
    const result = assess(p);
    assert.equal(result.capacity, null);
    assert.match(result.errors.join('\n'), diagnostic);
  });
}

test('v0.1 plan has a fixed manual migration diagnostic', () => {
  const p = copy(plan);
  p.schema_version = '0.1';
  assert.deepEqual(validateChangePlan(p, blueprint, bytes), ['/schema_version: plan v0.1 requires manual migration to v0.2 with Space/thread binding, system manifest, and capacity evidence or absent status.']);
});

test('Space and thread accept maximum safe physical IDs', () => {
  const p = copy(plan);
  p.target.creation_location.space_id = p.target.creation_location.thread_id = String(Number.MAX_SAFE_INTEGER);
  assert.deepEqual(assess(p).errors, []);
});

for (const context of [false, 1, 'today', [], {}, { as_of: review.as_of }, { ...review, max_age_seconds: -1 }, { ...review, max_age_seconds: 0.5 }, { ...review, max_age_seconds: Number.MAX_SAFE_INTEGER + 1 }, { ...review, as_of: '2026-02-30T00:00:00Z' }, { ...review, extra: true }]) {
  test(`malformed direct review is rejected predictably: ${JSON.stringify(context)}`, () => {
    const result = assess(plan, context);
    assert.equal(result.capacity, null);
    assert.match(result.errors.join('\n'), /\/review:/);
  });
}

const unknown = [
  ['absent evidence', (p) => p.capacity = { status: 'absent' }, review, 'capacity-evidence-absent'],
  ['partial evidence', (p) => p.capacity.coverage = 'partial', review, 'capacity-coverage-partial'],
  ['missing review', () => {}, null, 'capacity-review-missing'],
  ['expired evidence', () => {}, { ...review, max_age_seconds: 1799 }, 'capacity-observation-expired'],
  ['future evidence', () => {}, { ...review, as_of: '2026-11-11T00:29:59Z' }, 'capacity-observation-future'],
];
for (const [name, change, context, reason] of unknown) {
  test(`${name} produces an honest unknown result`, () => {
    const p = copy(plan);
    change(p);
    const { errors, capacity } = assess(p, context);
    assert.deepEqual(errors, []);
    assert.deepEqual(capacity, {
      status: 'unknown', required_app_additions: 1, required_space_additions: 0,
      projected_app_count: null, remaining_app_headroom: null, reason,
      as_of: context?.as_of ?? null, max_age_seconds: context?.max_age_seconds ?? null,
      execution_readiness: 'not-assessed',
    });
  });
}

for (const [usage, limit, status, headroom] of [[20, 21, 'sufficient', 0], [20, 20, 'insufficient', -1], [22, 20, 'insufficient', -3], [0, 0, 'insufficient', -1], [0, Number.MAX_SAFE_INTEGER, 'sufficient', Number.MAX_SAFE_INTEGER - 1], [Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER, 'sufficient', 0]]) {
  test(`declared usage ${usage} and quota ${limit} produce ${status}`, () => {
    const p = copy(plan);
    p.capacity.usage.app_count = usage;
    p.capacity.quota.app_limit = limit;
    const { errors, capacity } = assess(p);
    assert.deepEqual(errors, []);
    assert.equal(capacity.status, status);
    assert.equal(capacity.projected_app_count, usage + 1);
    assert.equal(capacity.remaining_app_headroom, headroom);
    assert.equal(capacity.reason, status === 'sufficient' ? 'within-declared-app-count-quota' : 'exceeds-declared-app-count-quota');
  });
}

test('review accepts exact age and zero-age boundaries without a hidden clock', () => {
  const before = copy({ plan, blueprint, review });
  const first = assess();
  assert.equal(first.capacity.status, 'sufficient');
  assert.deepEqual(assess(), first);
  assert.deepEqual({ plan, blueprint, review }, before);
  assert.equal(assess(plan, { as_of: plan.capacity.captured_at, max_age_seconds: 0 }).capacity.status, 'sufficient');
});

test('all Apps contribute exactly one addition; manifest producers must match their App', () => {
  const b = copy(blueprint);
  b.apps.activities = copy(b.apps.contacts);
  const p = copy(plan);
  p.steps.push(...copy(plan.steps).map((step) => {
    step.id = step.id.replace('contacts', 'activities');
    step.depends_on = step.depends_on.map((id) => id.replace('contacts', 'activities'));
    if (step.action === 'create_app') step.blueprint_app = 'activities';
    else step.target.created_by = 'create_activities';
    return step;
  }));
  p.system.apps.push({ blueprint_app: 'activities', created_by: 'create_activities' });
  p.verification.acceptance.push({ blueprint_app: 'activities', criterion: 'capture_contact' });
  const source = Buffer.from(JSON.stringify(b));
  p.blueprint.sha256 = blueprintSha256(source);
  const result = assessPlanCapacity(p, b, source, review);
  assert.deepEqual(result.errors, []);
  assert.equal(result.capacity.required_app_additions, 2);
  assert.equal(result.capacity.required_space_additions, 0);
  assert.equal(result.capacity.projected_app_count, 22);
  const missing = copy(p);
  missing.system.apps.pop();
  assert.match(assessPlanCapacity(missing, b, source, review).errors.join('\n'), /every blueprint App|every create_app/);
  p.system.apps[1].created_by = 'create_contacts';
  const invalid = assessPlanCapacity(p, b, source, review);
  assert.equal(invalid.capacity, null);
  assert.match(invalid.errors.join('\n'), /duplicate manifest producer/);
  assert.match(invalid.errors.join('\n'), /producer must create this exact/);
});

test('inert capacity references cannot trigger network or file resolution', () => {
  const previous = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('Unexpected network access.'); };
  try {
    const p = copy(plan);
    p.capacity.quota.source_ref = '/definitely/nonexistent/quota.json';
    p.capacity.usage.source_ref = 'https://nonexistent.example.invalid/private';
    assert.equal(assess(p).capacity.status, 'sufficient');
  } finally {
    globalThis.fetch = previous;
  }
});

const runCli = (args) => spawnSync(process.execPath, [join(root, 'tools/validate-plan.mjs'), ...args], { encoding: 'utf8', cwd: tmpdir() });
const reviewArgs = ['--as-of', review.as_of, '--max-age-seconds', String(review.max_age_seconds)];

test('actual CLI rejects raw capacity numbers that round into different integers', () => {
  const directory = mkdtempSync(join(tmpdir(), 'plan-capacity-numbers-'));
  try {
    const pp = join(directory, 'plan.json');
    const bp = join(root, 'tests/fixtures/blueprint-plan/blueprint.synthetic.json');
    for (const field of ['app_count', 'app_limit']) {
      for (const token of ['20.0000000000000001', '-1e-1000', '1e-1000', '20.9999999999999999', '9007199254740990.1', '9007199254740989.9', '9007199254740991.1', '9.0071992547409911e15', '9007199254740993']) {
        const source = JSON.stringify(plan).replace(new RegExp(`("${field}":)\\d+`), `$1${token}`);
        writeFileSync(pp, source);
        const result = runCli([pp, '--blueprint', bp, ...reviewArgs]);
        assert.equal(result.status, 1, `${field}=${token}\n${result.stdout}${result.stderr}`);
        assert.match(result.stderr, /^Plan Inexact integer JSON number at offset \d+\.\n$/);
        assert.equal(result.stdout, '');
        assert.doesNotMatch(result.stderr, new RegExp(field));
        assert.ok(!result.stderr.includes(token));
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('actual CLI preserves exact decimal and exponent capacity integers', () => {
  const directory = mkdtempSync(join(tmpdir(), 'plan-capacity-exact-numbers-'));
  try {
    const pp = join(directory, 'plan.json');
    const bp = join(root, 'tests/fixtures/blueprint-plan/blueprint.synthetic.json');
    const cases = [
      ['20.0', 20], ['2e1', 20], ['200e-1', 20], ['0', 0], ['-0', 0], ['0.0', 0],
      ['0e999999999999999999999', 0], ['-0e-999999999999999999999', 0],
      ['9007199254740990.0', 9007199254740990], ['900719925474099e1', 9007199254740990],
    ];
    for (const field of ['app_count', 'app_limit']) {
      for (const [token, value] of cases) {
        const p = copy(plan);
        p.capacity.usage.app_count = 0;
        p.capacity.quota.app_limit = Number.MAX_SAFE_INTEGER;
        const source = JSON.stringify(p).replace(new RegExp(`("${field}":)\\d+`), `$1${token}`);
        writeFileSync(pp, source);
        const result = runCli([pp, '--blueprint', bp, ...reviewArgs]);
        const expected = field === 'app_limit' && value === 0 ? 4 : 0;
        assert.equal(result.status, expected, `${field}=${token}\n${result.stdout}${result.stderr}`);
        assert.equal(result.stderr, '');
        assert.match(result.stdout, new RegExp(`projected Apps=${field === 'app_count' ? value + 1 : 1};`));
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('actual CLI distinguishes all valid capacity outcomes and invalid semantics', () => {
  const directory = mkdtempSync(join(tmpdir(), 'plan-capacity-'));
  try {
    const bp = join(directory, 'blueprint.json');
    const pp = join(directory, 'plan.json');
    writeFileSync(bp, bytes);
    for (const [change, extra, expected, phrase] of [
      [() => {}, reviewArgs, 0, 'sufficient'],
      [() => {}, [], 3, 'unknown'],
      [(p) => p.capacity = { status: 'absent' }, reviewArgs, 3, 'unknown'],
      [(p) => p.capacity.quota.app_limit = 20, reviewArgs, 4, 'insufficient'],
      [(p) => p.system.apps[0].created_by = 'foreign', reviewArgs, 1, null],
      [(p) => p.schema_version = '0.1', reviewArgs, 1, null],
    ]) {
      const p = copy(plan);
      change(p);
      writeFileSync(pp, JSON.stringify(p));
      const before = [readFileSync(pp), readFileSync(bp)];
      const args = [pp, '--blueprint', bp, ...extra];
      const result = runCli(args);
      assert.equal(result.status, expected, result.stderr);
      if (phrase) {
        assert.match(result.stdout, new RegExp(`declared App capacity ${phrase}`));
        assert.match(result.stdout, /execution readiness not assessed/);
        assert.match(result.stdout, /Capacity counts: App additions=1; Space additions=0;/);
        if (phrase === 'sufficient') assert.match(result.stdout, /projected Apps=21; App headroom=79/);
        if (phrase === 'insufficient') assert.match(result.stdout, /projected Apps=21; App headroom=-1/);
        if (phrase === 'unknown') assert.match(result.stdout, /projected Apps=unknown; App headroom=unknown/);
        if (extra.length) assert.match(result.stdout, /Review: as-of=2026-11-11T01:00:00Z; max-age-seconds=1800/);
        else assert.doesNotMatch(result.stdout, /Review:/);
      }
      const repeated = runCli(args);
      assert.deepEqual([repeated.status, repeated.stdout, repeated.stderr], [result.status, result.stdout, result.stderr]);
      assert.deepEqual([readFileSync(pp), readFileSync(bp)], before);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('actual CLI rejects malformed, unpaired, duplicate, and unknown review arguments as usage', () => {
  const pair = ['plan.json', '--blueprint', 'blueprint.json'];
  for (const extra of [
    ['--as-of', review.as_of], ['--max-age-seconds', '1'], ['--unknown', '1'],
    [...reviewArgs, '--as-of', review.as_of], [...reviewArgs, '--max-age-seconds', '1'],
    ['--as-of', '2026-02-30T00:00:00Z', '--max-age-seconds', '1'],
    ['--as-of', '2026-11-11T01:00:00.000Z', '--max-age-seconds', '1'],
    ...['-1', '1.5', '01', '1e3', '9007199254740992', ''].map((age) => ['--as-of', review.as_of, '--max-age-seconds', age]),
  ]) {
    const result = runCli([...pair, ...extra]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage:/);
    assert.doesNotMatch(result.stderr, /Unable to read/);
  }
  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /3 valid draft with unknown capacity/);
  assert.match(help.stdout, /4 valid draft with insufficient capacity/);
});
