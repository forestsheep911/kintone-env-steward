import assert from 'node:assert/strict';
import test from 'node:test';
import {
  attachDeliveryPreferences, formatDeliveryPreferences, resolveDeliveryPreferences,
} from '../customizations/intake-workbench/src/delivery-preferences.js';

test('automatically assesses unspecified choices and commits to a basic workflow check', () => {
  const section = formatDeliveryPreferences();
  assert.match(section, /^【交付偏好 v1】\n/);
  assert.match(section, /优先使用原生配置，至少验证主流程/);
  assert.equal(formatDeliveryPreferences({ testing: 'none', workflow: 'toString' }), section);
});

test('summarizes explicit preferences in delivery language', () => {
  const section = formatDeliveryPreferences({
    workflow: 'multi', permissions: 'role', code: 'custom', ui: 'full',
    library: 'antd', plugin: 'avoid', testing: 'roles', concurrency: 'protect',
  });
  assert.match(section, /流程：多角色审批与退回/);
  assert.match(section, /权限：按角色分权与隔离记录/);
  assert.match(section, /自定义代码：可使用自定义代码/);
  assert.match(section, /自定义界面范围：完整定制业务界面/);
  assert.match(section, /界面组件库：Ant Design/);
  assert.match(section, /插件：优先避免引入插件/);
  assert.match(section, /测试深度：增加角色和例外场景/);
  assert.match(section, /并发与防重复：重点验证重复提交与并发更新/);
});

test('clears hidden preferences when the UI scope or custom-code choice changes', () => {
  const customized = resolveDeliveryPreferences({ ui: 'page', library: 'mui' });
  assert.equal(customized.library, 'mui');
  const resetLibrary = resolveDeliveryPreferences({ ...customized, ui: 'native' });
  assert.equal(resetLibrary.library, 'auto');
  const noCode = resolveDeliveryPreferences({ ...customized, code: 'native' });
  assert.equal(noCode.ui, 'auto');
  assert.equal(noCode.library, 'auto');
  assert.doesNotMatch(formatDeliveryPreferences(noCode), /组件库|界面范围/);
  assert.equal(resolveDeliveryPreferences({ ...noCode, code: 'custom', ui: 'page' }).library, 'auto');
});

test('records authorization to close the force-password-change setting only when explicitly selected', () => {
  const baseline = formatDeliveryPreferences();
  assert.doesNotMatch(baseline, /下次登录强制改密/);
  assert.equal(formatDeliveryPreferences({ forcePasswordChange: true }), baseline);
  const authorized = formatDeliveryPreferences({ forcePasswordChange: 'allowDisable' });
  assert.match(authorized, /下次登录强制改密：允许关闭，执行前确认/);
  const original = '新增普通账号并做浏览器验收';
  const withAuthorization = attachDeliveryPreferences(original, authorized);
  assert.equal(attachDeliveryPreferences(withAuthorization, baseline, authorized), `${original}\n\n${baseline}`);
});

test('keeps the original description and replaces an already appended section on retry', () => {
  const original = '审批采购申请\n\n说明正文\n';
  const first = formatDeliveryPreferences();
  const second = formatDeliveryPreferences({ testing: 'regression' });
  const once = attachDeliveryPreferences(original, first);
  assert.equal(once, `${original}\n\n${first}`);
  assert.equal(attachDeliveryPreferences(once, first), once);
  assert.equal(attachDeliveryPreferences(once, second, first), `${original}\n\n${second}`);
  const edit = '\n\n补充：需要区分紧急采购';
  assert.equal(attachDeliveryPreferences(once + edit, second, first), `${original}${edit}\n\n${second}`);
  assert.equal(attachDeliveryPreferences('已重写需求', second, first), `已重写需求\n\n${second}`);
});

test('leaves an empty description empty for native validation', () => {
  const section = formatDeliveryPreferences();
  assert.equal(attachDeliveryPreferences(undefined, section), undefined);
  assert.equal(attachDeliveryPreferences('   ', section), '   ');
  assert.equal(attachDeliveryPreferences(`\n\n${section}`, section), '');
});
