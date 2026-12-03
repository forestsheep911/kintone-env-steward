import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileBlueprintConfiguration } from '../tools/compile-blueprint-form.mjs';
import { compareBlueprintReadback } from '../tools/compare-blueprint-readback.mjs';
import { validateBlueprint } from '../tools/blueprint-plan-validation.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixture = (...parts) => join(root, 'tests', 'fixtures', 'blueprint-plan', ...parts);
const planPath = fixture('exhibition-plan.synthetic.json');
const blueprintPath = fixture('exhibition-reports.synthetic.json');
const blueprint = JSON.parse(readFileSync(blueprintPath));
const compiled = compileBlueprintConfiguration(blueprint.apps.inspection, blueprint.schema_version);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const draft = () => ({
  schema_version: '0.1', plan_sha256: digest(readFileSync(planPath)), captured_at: '2026-12-02T12:00:00Z',
  origin: 'https://synthetic.example.invalid', space: { id: '12', private: true, guest: false },
  creation: { step_id: 'create_inspection', app_id: '17' }, app: { id: '17', space_id: '12' },
  draft: {
    'app/form/fields': { revision: '4', properties: structuredClone(compiled.properties) },
    'app/form/layout': { revision: '4', layout: structuredClone(compiled.layout) },
    'app/views': { revision: '4', views: {} },
    'app/reports': { revision: '4', reports: {} },
  },
});

function invoke(t, readback, step = 'lists_inspection', scenario) {
  const directory = mkdtempSync(join(tmpdir(), 'kintone-blueprint-settings-'));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const file = join(directory, 'draft.json');
  const bytes = JSON.stringify(readback);
  writeFileSync(file, bytes);
  const inputs = scenario ? ['plan', 'blueprint'].map((kind) => {
    const path = join(directory, kind + '.json');
    writeFileSync(path, scenario[kind]);
    return path;
  }) : [planPath, blueprintPath];
  const result = spawnSync(process.execPath, [join(root, 'tools/prepare-blueprint-settings.mjs'),
    ...inputs, step, file], { cwd: directory, encoding: 'utf8' });
  return { ...result, fileDigest: digest(bytes) };
}

test('prepares the exact list and report API configuration at the verified revision', (t) => {
  for (const [step, section] of [['lists_inspection', 'views'], ['graphs_inspection', 'reports']]) {
    const readback = draft();
    const [name, settings] = Object.entries(compiled[section])[0];
    readback.draft['app/' + section][section][name] = { ...settings, id: '100' };
    const result = invoke(t, readback, step);
    assert.equal(result.status, 0, result.stderr);
    const preview = JSON.parse(result.stdout);
    assert.equal(preview.status, 'request_preview');
    assert.equal(preview.origin, 'https://synthetic.example.invalid');
    assert.equal(preview.space_id, '12');
    assert.equal(preview.app_id, '17');
    assert.equal(preview.readback_sha256, result.fileDigest);
    assert.deepEqual(preview.request, { method: 'PUT', path: '/k/v1/preview/app/' + section + '.json',
      body: { app: 17, revision: 4, [section]: compiled[section] } });
  }
});

for (const [name, change, message] of [
  ['different planning bytes', (value) => value.plan_sha256 = '0'.repeat(64), /plan or environment binding/],
  ['another origin', (value) => value.origin = 'https://other.example.invalid', /plan or environment binding/],
  ['another App', (value) => value.app.id = '18', /App, Space or creation step/],
  ['another App location', (value) => value.app.space_id = '13', /App, Space or creation step/],
  ['another target Space', (value) => { value.space.id = '13'; value.app.space_id = '13'; }, /App, Space or creation step/],
  ['a guest Space', (value) => value.space.guest = true, /const/],
  ['a public Space', (value) => value.space.private = false, /const/],
  ['a different creation step', (value) => value.creation.step_id = 'create_materials', /App, Space or creation step/],
  ['mixed draft revisions', (value) => value.draft['app/views'].revision = '5', /one common revision/],
  ['an unread list collection', (value) => delete value.draft['app/views'], /current draft collection is required/],
  ['a drifted form', (value) => value.draft['app/form/fields'].properties.brief_no.required = false, /draft form must match/],
  ['an existing unmapped list', (value) => value.draft['app/views'].views.Existing = {}, /remove an existing draft setting/],
  ['a same-name custom view', (value) => value.draft['app/views'].views['待跟进'] = { name: '待跟进', id: '100', type: 'CUSTOM' }, /outside the native list plan/],
]) {
  test(`refuses ${name} without emitting a request`, (t) => {
    const readback = draft();
    change(readback);
    const result = invoke(t, readback);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, message);
  });
}

test('rejects any current report the replacement would remove', (t) => {
  const readback = draft();
  readback.draft['app/reports'].reports.Existing = { name: 'Existing', id: '200' };
  const result = invoke(t, readback, 'graphs_inspection');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /remove an existing draft setting/);
});

function reminderBlueprint() {
  const source = structuredClone(blueprint);
  const app = source.apps.inspection;
  app.fields.deadline = { type: 'date', code: 'due_on', label: '复查日期', required: true };
  app.fields.owner = { type: 'user_select', code: 'review_owner', label: '负责人', required: true };
  app.layout.push({ type: 'row', fields: [{ field: 'deadline' }, { field: 'owner' }] });
  app.reminders = { time_zone: 'Asia/Shanghai', rules: [{
    title: '到期复查', date_field: 'deadline', days_later: 0, time: '14:10', recipient_field: 'owner',
    filter: { field: 'result', values: ['待跟进'] },
  }] };
  return source;
}

function reminderScenario() {
  const source = reminderBlueprint();
  const sourceBytes = JSON.stringify(source);
  const plan = JSON.parse(readFileSync(planPath));
  plan.blueprint.sha256 = digest(sourceBytes);
  const deployIndex = plan.steps.findIndex((step) => step.id === 'deploy_inspection');
  plan.steps[deployIndex].depends_on.push('remind_inspection');
  plan.steps.splice(deployIndex, 0, {
    id: 'remind_inspection', action: 'apply_reminders', target: { created_by: 'create_inspection' },
    depends_on: ['layout_inspection'],
  });
  const planBytes = JSON.stringify(plan);
  const compiled = compileBlueprintConfiguration(source.apps.inspection, source.schema_version);
  const readback = draft();
  readback.plan_sha256 = digest(planBytes);
  readback.draft['app/form/fields'].properties = compiled.properties;
  readback.draft['app/form/layout'].layout = compiled.layout;
  readback.draft['app/notifications/reminder'] = { revision: '4', timezone: null, notifications: [] };
  return { inputs: { plan: planBytes, blueprint: sourceBytes }, compiled, readback };
}

test('previews a reminder using the current app revision and compares its published settings', (t) => {
  const { inputs, readback, compiled } = reminderScenario();
  const result = invoke(t, readback, 'remind_inspection', inputs);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).request, {
    method: 'PUT', path: '/k/v1/preview/app/notifications/reminder.json', body: {
      app: 17, revision: 4, timezone: 'Asia/Shanghai', notifications: [{
        title: '到期复查', timing: { code: 'due_on', daysLater: '0', time: '14:10' },
        filterCond: 'result in ("待跟进")',
        targets: [{ entity: { type: 'FIELD_ENTITY', code: 'review_owner' }, includeSubs: false }],
      }],
    },
  });
  const reminderReadback = readback.draft['app/notifications/reminder'];
  Object.assign(reminderReadback, structuredClone(compiled.reminders));
  const { properties, layout, reminders } = compiled;
  const expected = { properties, layout, reminders };
  assert.equal(compareBlueprintReadback(expected, readback.draft).matches, true);
  reminderReadback.notifications[0].targets[0].entity.code = 'another_user_field';
  assert.deepEqual(compareBlueprintReadback(expected, readback.draft).differences, [
    '/reminders/notifications/0/targets/0/entity/code',
  ]);
  const changed = invoke(t, readback, 'remind_inspection', inputs);
  assert.equal(changed.status, 1);
  assert.equal(changed.stdout, '');
  assert.match(changed.stderr, /change existing draft rules/);
});

test('rejects reminders with mismatched field types or an invalid schedule', () => {
  const wrongFields = reminderBlueprint();
  const rule = wrongFields.apps.inspection.reminders.rules[0];
  rule.date_field = 'owner';
  rule.recipient_field = 'result';
  assert.match(validateBlueprint(wrongFields).join('\n'), /date_field: a date or date-time field/);
  assert.match(validateBlueprint(wrongFields).join('\n'), /recipient_field: a user selection field/);

  const wrongSchedule = reminderBlueprint();
  wrongSchedule.apps.inspection.reminders.time_zone = 'Asia/Unknown';
  assert.match(validateBlueprint(wrongSchedule).join('\n'), /recognized regional time zone/);
  wrongSchedule.apps.inspection.reminders.rules[0].time = '14:15';
  assert.match(validateBlueprint(wrongSchedule).join('\n'), /pattern/);
});
