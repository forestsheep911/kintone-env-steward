import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../tools/prepare-app-action.mjs', import.meta.url));
const origin = 'https://demo.example.test';
const released = '可执行 "A" \\';
const fixture = () => ({
  schema_version: '0.1',
  target: { origin, space_id: '45', source_app_id: '140', destination_app_id: '139' },
  readback: {
    origin,
    space: { id: '45', isPrivate: true, isGuest: false, attachedApps: [{ appId: '140' }, { appId: '139' }] },
    source: {
      app: { appId: '140', spaceId: '45' },
      draft_form: { revision: '5', properties: {
        request_id: { code: 'request_id', type: 'SINGLE_LINE_TEXT' },
        放行状态: { code: '放行状态', type: 'DROP_DOWN', options: { [released]: {} } },
      } },
      draft_actions: { revision: '5', actions: {
        Existing: { name: 'Existing', index: '0', destApp: { app: '82' }, filterCond: 'other settings' },
      } },
    },
    destination: {
      app: { appId: '139', spaceId: '45' },
      published_form: { revision: '4', properties: {
        source_id: { code: 'source_id', type: 'SINGLE_LINE_TEXT' },
        url: { code: 'url', type: 'LINK', protocol: 'WEB' },
      } },
    },
  },
  action: {
    name: '转执行记录',
    mappings: [
      { srcType: 'FIELD', srcField: 'request_id', destField: 'source_id' },
      { srcType: 'RECORD_URL', destField: 'url' },
    ],
    entities: [{ type: 'GROUP', code: 'everyone' }],
    condition: { field: '放行状态', options: [released] },
  },
});

function run(t, value) {
  const folder = mkdtempSync(join(tmpdir(), 'app-action-preview-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, 'input.json');
  writeFileSync(path, JSON.stringify(value));
  return spawnSync(process.execPath, [cli, path], { encoding: 'utf8' });
}

test('retains unrelated actions and makes a revision-bound cross-App preview', (t) => {
  const input = fixture();
  const result = run(t, input);
  assert.equal(result.status, 0, result.stderr);
  const preview = JSON.parse(result.stdout);
  assert.equal(preview.status, 'request_preview');
  assert.equal(preview.destination_form_revision, '4');
  assert.equal(preview.request.path, '/k/v1/preview/app/actions.json');
  const { app, revision, actions } = preview.request.body;
  assert.equal(app, '140');
  assert.equal(revision, '5');
  assert.deepEqual(actions.Existing, { name: 'Existing', index: '0' });
  assert.deepEqual(actions['转执行记录'], {
    name: '转执行记录', index: '1', destApp: { app: '139' },
    mappings: input.action.mappings, entities: input.action.entities,
    filterCond: `放行状态 in (${JSON.stringify(released)})`,
  });
});

test('reuses the existing action index and recognizes an exact match', (t) => {
  const input = fixture();
  input.readback.source.draft_actions.actions['转执行记录'] = {
    name: '转执行记录', index: '2', destApp: { app: '139', code: '' },
    mappings: input.action.mappings, entities: input.action.entities,
    filterCond: `放行状态 in (${JSON.stringify(released)})`,
  };
  const result = run(t, input);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).request, null);
  assert.equal(JSON.parse(result.stdout).status, 'already_matches');
  input.action.condition = null;
  const updated = run(t, input);
  assert.equal(updated.status, 0, updated.stderr);
  assert.equal(JSON.parse(updated.stdout).request.body.actions['转执行记录'].index, '2');
});

test('rejects mismatched membership, mixed revisions, undeclared filter values and invalid mappings', (t) => {
  const changes = [
    [(input) => { input.readback.space.attachedApps.pop(); }, /both distinct Apps/i],
    [(input) => { input.readback.source.draft_form.revision = '6'; }, /share one revision/],
    [(input) => { input.action.condition.options = ['unknown']; }, /declared options/],
    [(input) => { input.action.mappings[0].destField = 'unknown'; }, /absent from its bound form/],
    [(input) => { input.action.mappings.push(input.action.mappings[0]); }, /mapped more than once/],
    [(input) => { input.readback.destination.published_form.properties.url.protocol = 'MAIL'; }, /URL link field/],
  ];
  for (const [change, expectation] of changes) {
    const input = fixture();
    change(input);
    const result = run(t, input);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, expectation);
  }
});
