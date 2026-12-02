import assert from 'node:assert/strict';
import test from 'node:test';
import { checkLocalizedApp } from '../tools/check-localized-app.mjs';

const names = (zh, ja, en) => ({ default: zh, zh, ja, en });

function fixture() {
  const appName = names('设备台账', '設備台帳', 'Equipment Log');
  const status = names('处理状态', '対応状況', 'Status');
  const open = names('待处理', '未対応', 'Open');
  const closed = names('已完成', '完了', 'Completed');
  const viewName = names('待处理清单', '未対応一覧', 'Open Items');
  const glossary = {
    app_name: appName,
    fields: { status },
    dropdowns: { status: { 0: open, 1: closed } },
    views: [{ names: viewName, columns: ['status'], sort: '$id asc', filter: { field: 'status', option_indices: ['0'] } }],
  };
  const readbacks = Object.fromEntries(Object.keys(appName).map((locale) => [locale, {
    settings: { name: appName[locale], revision: '7' },
    fields: { revision: '7', properties: { status: {
      type: 'DROP_DOWN', code: 'status', label: status[locale],
      options: {
        [closed[locale]]: { index: '1', label: closed[locale] },
        [open[locale]]: { index: '0', label: open[locale] },
      },
    } } },
    lists: { revision: '7', views: { [viewName.default]: {
      type: 'LIST', name: viewName[locale], id: '24', index: '0', fields: ['status'], sort: '$id asc',
      filterCond: 'status in (' + JSON.stringify(open[locale]) + ')',
    } } },
  }]));
  return { schema_version: '1.0', glossary, readbacks };
}

test('accepts localized option keys using stable indices and shared published view IDs', () => {
  const input = fixture();
  assert.deepEqual(checkLocalizedApp(input), {
    result: 'passed', revision: '7', checks: { locales: ['default', 'zh', 'ja', 'en'], fields: 1, dropdowns: 1, lists: 1 },
    differences: [],
  });
});

test('catches missing translations, the wrong localized filter, and mixed published revisions', () => {
  const input = fixture();
  input.readbacks.en.fields.properties.status.label = '处理状态';
  input.readbacks.en.lists.views['待处理清单'].filterCond = 'status in ("Completed")';
  input.readbacks.ja.lists.views['待处理清单'].id = '25';
  input.readbacks.ja.lists.revision = '8';
  assert.deepEqual(checkLocalizedApp(input).differences, [
    { locale: 'ja', item: 'revision' },
    { locale: 'ja', item: 'list identity or layout', name: '未対応一覧' },
    { locale: 'en', item: 'field', code: 'status' },
    { locale: 'en', item: 'list filter', name: 'Open Items' },
  ]);
  delete input.readbacks.default.lists.views['待处理清单'];
  assert.equal(checkLocalizedApp(input).result, 'failed');
});
