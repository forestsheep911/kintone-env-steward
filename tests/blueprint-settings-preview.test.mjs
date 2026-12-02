import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileBlueprintConfiguration } from '../tools/compile-blueprint-form.mjs';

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

function invoke(t, readback, step = 'lists_inspection') {
  const directory = mkdtempSync(join(tmpdir(), 'kintone-blueprint-settings-'));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const file = join(directory, 'draft.json');
  const bytes = JSON.stringify(readback);
  writeFileSync(file, bytes);
  const result = spawnSync(process.execPath, [join(root, 'tools/prepare-blueprint-settings.mjs'),
    planPath, blueprintPath, step, file], { cwd: directory, encoding: 'utf8' });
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
