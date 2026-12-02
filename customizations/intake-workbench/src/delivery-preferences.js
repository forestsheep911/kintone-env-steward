const auto = '按业务建议';
const customUiScopes = ['actions', 'page', 'full'];

export const deliveryOptions = [
  { key: 'workflow', label: '流程', options: {
    auto, status: '只跟踪状态', approval: '单级审批', multi: '多角色审批与退回',
  } },
  { key: 'permissions', label: '权限', options: {
    auto, app: '按 App 控制访问', role: '按角色分权与隔离记录',
  } },
  { key: 'code', label: '自定义代码', options: {
    auto, native: '不编写自定义代码', custom: '可使用自定义代码',
  } },
  { key: 'ui', label: '自定义界面范围', options: {
    auto, native: '保留原生界面', actions: '增加按钮或小组件', page: '定制部分页面', full: '完整定制业务界面',
  }, visible: ({ code }) => code !== 'native' },
  { key: 'library', label: '界面组件库', options: {
    auto, mui: 'MUI', antd: 'Ant Design',
  }, visible: ({ code, ui }) => code !== 'native' && customUiScopes.includes(ui) },
  { key: 'plugin', label: '插件', options: {
    auto, avoid: '优先避免引入插件', consider: '可评估使用插件',
  } },
  { key: 'testing', label: '测试深度', options: {
    auto, basic: '主流程与关键边界', roles: '增加角色和例外场景', regression: '增加回归测试',
  } },
  { key: 'concurrency', label: '并发与防重复', options: {
    auto, protect: '重点验证重复提交与并发更新',
  } },
  {
    key: 'forcePasswordChange',
    label: '下次登录强制改密',
    description: '新增用户或由管理员改密后，若需要用该账号做浏览器验收，可授权调整演示租户的此项设置。该设置作用于整个租户，执行前需再次确认。',
    options: {
      auto: '未授权调整',
      allowDisable: '允许关闭，执行前确认',
    },
  },
];

export function resolveDeliveryPreferences(input = {}) {
  const values = {};
  for (const { key, options, visible } of deliveryOptions) {
    const requested = input[key];
    values[key] = (!visible || visible(values)) && Object.hasOwn(options, requested) ? requested : 'auto';
  }
  return values;
}

export function formatDeliveryPreferences(input) {
  const values = resolveDeliveryPreferences(input);
  const choices = deliveryOptions
    .filter(({ key }) => values[key] !== 'auto')
    .map(({ key, label, options }) => `${label}：${options[values[key]]}`);
  return [
    '【交付偏好 v1】',
    '未指定的交付偏好由实施方按业务评估，优先使用原生配置，至少验证主流程。',
    ...choices,
  ].join('\n');
}

export function attachDeliveryPreferences(description, section, previousSection) {
  if (typeof description !== 'string' || !description.trim()) return description;
  const previousBlock = `\n\n${previousSection || section}`;
  const offset = description.lastIndexOf(previousBlock);
  const tail = offset === -1 ? '' : description.slice(offset + previousBlock.length);
  const replace = offset !== -1 && (!tail || (previousSection && tail.startsWith('\n')));
  const original = replace
    ? description.slice(0, offset) + tail
    : description;
  return original.trim() ? `${original}\n\n${section}` : original;
}
