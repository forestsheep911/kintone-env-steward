import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const tool = fileURLToPath(new URL('../tools/compare-blueprint-readback.mjs', import.meta.url));

const compiled = {
  properties: {
    zone: {
      type: 'DROP_DOWN', code: 'zone', label: 'Zone', required: true,
      options: { A: { label: 'A', index: '0' } },
    },
    memo: { type: 'MULTI_LINE_TEXT', code: 'memo', label: 'Memo', required: false },
  },
  layout: [{ type: 'ROW', fields: [
    { type: 'DROP_DOWN', code: 'zone', size: { width: '150' } },
    { type: 'MULTI_LINE_TEXT', code: 'memo', size: { innerHeight: '100' } },
  ] }],
  views: {
    All: { type: 'LIST', name: 'All', index: '0', fields: ['zone', 'memo'], filterCond: '', sort: 'zone asc' },
  },
  reports: {
    Totals: {
      chartType: 'COLUMN', chartMode: 'NORMAL', name: 'Totals', index: '0',
      groups: [{ code: 'zone' }], aggregations: [{ type: 'COUNT' }],
      filterCond: 'zone in ("A")', sorts: [{ by: 'GROUP1', order: 'ASC' }], periodicReport: null,
    },
  },
};

function readback() {
  const { properties, layout, views, reports } = structuredClone(compiled);
  properties.zone.noLabel = false;
  properties.Record_number = { type: 'RECORD_NUMBER', code: 'Record_number', label: 'Record number' };
  layout[0].fields[1].size.width = '193';
  views.All.id = '40';
  reports.Totals.id = '42';
  return {
    'app/form/fields': { revision: '12', properties },
    'app/form/layout': { revision: '12', layout },
    'app/views': { revision: '12', views },
    'app/reports': { revision: '12', reports },
  };
}

function run(t, expected, actual) {
  const dir = mkdtempSync(join(tmpdir(), 'blueprint-readback-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const before = join(dir, 'compiled.json');
  const after = join(dir, 'published.json');
  writeFileSync(before, JSON.stringify(expected));
  writeFileSync(after, JSON.stringify(actual));
  const result = spawnSync(process.execPath, [tool, before, after], { encoding: 'utf8', cwd: tmpdir() });
  assert.equal(result.signal, null);
  return { status: result.status, evidence: result.stdout ? JSON.parse(result.stdout) : null };
}

test('records an unspecified width while accepting declared settings and official IDs', (t) => {
  const result = run(t, compiled, readback());
  assert.deepEqual(result, {
    status: 0,
    evidence: {
      matches: true, revision: '12', checked: ['properties', 'layout', 'views', 'reports'],
      differences: [], unspecified_widths: [{ path: '/layout/0/fields/1/size/width', width: '193' }],
    },
  });
});

test('reports edits to declared widths, height, option lists, sort, and filter', (t) => {
  const actual = readback();
  actual['app/form/layout'].layout[0].fields[0].size.width = '222';
  actual['app/form/layout'].layout[0].fields[1].size.innerHeight = '333';
  actual['app/form/fields'].properties.zone.options.B = { label: 'B', index: '1' };
  actual['app/views'].views.All.sort = 'zone desc';
  actual['app/reports'].reports.Totals.filterCond = '';
  const { status, evidence } = run(t, compiled, actual);
  assert.equal(status, 1);
  assert.equal(evidence.matches, false);
  assert.deepEqual(evidence.differences, [
    '/properties/zone/options/B', '/layout/0/fields/0/size/width', '/layout/0/fields/1/size/innerHeight',
    '/views/All/sort', '/reports/Totals/filterCond',
  ]);
});

test('rejects missing published responses, app additions and mixed revisions', (t) => {
  const actual = readback();
  actual['app/form/fields'].properties.extra = { type: 'SINGLE_LINE_TEXT' };
  actual['app/views'].revision = '13';
  actual['app/views'].views.Second = { ...actual['app/views'].views.All, name: 'Second', id: '41' };
  delete actual['app/reports'];
  const { status, evidence } = run(t, compiled, actual);
  assert.equal(status, 1);
  assert.equal(evidence.revision, null);
  assert.deepEqual(evidence.differences, [
    '/properties/extra', '/views/Second', '/readback/app/reports', '/readback/revision',
  ]);
});
