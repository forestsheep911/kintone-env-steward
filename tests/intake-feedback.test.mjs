import assert from 'node:assert/strict';
import test from 'node:test';
import { currentDelivery, displayedStatus, feedbackTarget, formalDeliveryNotes, nativeListUrl, nextStep, normalize, submitFeedback, workbenchUrl } from '../customizations/intake-workbench/src/intake.js';

const source = Object.fromEntries(Object.entries({
  $id: '5',
  状态: '已交付',
  root_order_id: '',
  customer_name: '虚构客户',
  request_owner: [{ code: 'maker' }],
  acceptance_owner: [{ code: 'reviewer' }],
  business_request: '前台登记失物。',
  target_url: 'https://delivery.example.com/',
  delivery_url: 'https://delivery.example.com/k/120/',
}).map(([field, value]) => [field, { value }]));

test('feedback preserves the original link, records acceptance criteria and inherits the delivered App', async () => {
  const originalWindow = globalThis.window;
  globalThis.window = { location: { origin: 'https://2water.example.com' } };
  let submitted;
  const api = async (url, method, body) => {
    assert.equal(url, 'https://2water.example.com/k/v1/records.json');
    assert.equal(method, 'POST');
    submitted = body.records[0];
    return { ids: ['6'] };
  };
  api.url = (path) => path;
  try {
    assert.equal(await submitFeedback({ api }, normalize(source), {
      kind: '新增需求', title: ' 轮班认领 ', description: ' 让晚班处理同一条记录。 ',
      criteria: ' 晚班可以完成认领。 ',
    }), '6');
  } finally {
    globalThis.window = originalWindow;
  }
  assert.equal(submitted.root_order_id.value, '5');
  assert.equal(submitted.target_url.value, 'https://delivery.example.com/k/120/');
  assert.equal(submitted.acceptance_criteria.value, '晚班可以完成认领。');
  assert.equal(submitted.access_handoff.value, '待交接');
});

test('feedback falls back to the declared target before delivery or with a simulated link', () => {
  assert.equal(feedbackTarget(normalize({ ...source, 状态: { value: '制作中' } })), 'https://delivery.example.com/');
  assert.equal(feedbackTarget(normalize({ ...source, delivery_url: { value: 'https://test.invalid/k/120/' } })), 'https://delivery.example.com/');
});

test('the handoff message distinguishes missing material from waiting to be claimed', () => {
  const waiting = normalize({
    ...source, 状态: { value: '待交接' }, access_handoff: { value: '已核验' },
    acceptance_criteria: { value: '晚班可以完成认领。' },
  });
  assert.equal(nextStep(waiting).title, '交接资料齐备，等待领单');
  assert.equal(nextStep(waiting).role, '制作负责人');
  assert.deepEqual(nextStep(waiting).hints, []);
  const incomplete = nextStep({ ...waiting, handoff: '待交接', criteria: '' });
  assert.equal(incomplete.title, '确认范围，完成交接');
  assert.deepEqual(incomplete.hints, ['完成凭证交接与核验', '明确本单验收标准']);
});

test('native list routing selects a real list view and preserves the platform', async () => {
  const originalWindow = globalThis.window;
  globalThis.window = { location: { origin: 'https://2water.example.com' } };
  const kintone = {
    app: { getViews: async () => [
      { id: '8', type: 'CUSTOM' },
      { id: '9', type: 'LIST' },
      { id: '20', type: 'LIST', builtinType: 'ALL' },
    ] },
    buildPageUrl: async (page, options) => {
      assert.equal(options.appId, '617');
      return `/k/${page === 'APP_INDEX_MOBILE' ? 'm/' : ''}617/?view=${options.viewId}`;
    },
  };
  try {
    assert.equal(await nativeListUrl(kintone, false), 'https://2water.example.com/k/617/?view=20');
    assert.equal(await nativeListUrl(kintone, true), 'https://2water.example.com/k/m/617/?view=20');
    kintone.app.getViews = async () => [{ id: '9', type: 'LIST' }];
    assert.equal(await nativeListUrl(kintone, false), 'https://2water.example.com/k/617/?view=9');
    kintone.app.getViews = async () => [{ id: '8', type: 'CUSTOM' }];
    assert.equal(await nativeListUrl(kintone, false), '');
  } finally {
    globalThis.window = originalWindow;
  }
});

test('native list return resolves the app workbench mount and keeps navigation same-origin', async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  globalThis.window = { location: { origin: 'https://2water.example.com' } };
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'template');
      const element = { innerHTML: '' };
      element.content = { getElementById: (id) => element.innerHTML.includes(`id="${id}"`) ? {} : null };
      return element;
    },
  };
  const views = {
    native: { id: '20', type: 'LIST' },
    other: { id: '21', type: 'CUSTOM', device: 'ANY', html: '<div id="unrelated"></div>' },
    desktop: { id: '22', type: 'CUSTOM', device: 'DESKTOP', html: '<div id="steward-intake-workbench"></div>' },
    workbench: { id: '23', type: 'CUSTOM', device: 'ANY', html: '<div id="steward-intake-workbench"></div>' },
  };
  const api = async (url, method, params) => {
    assert.equal(url, '/k/v1/app/views.json');
    assert.equal(method, 'GET');
    assert.deepEqual(params, { app: 617 });
    return { views };
  };
  api.url = (url) => url;
  const kintone = { api, buildPageUrl: async (page, { appId, viewId }) =>
    `/k/${page === 'APP_INDEX_MOBILE' ? 'm/' : ''}${appId}/?view=${viewId}` };
  try {
    assert.equal(await workbenchUrl(kintone, false), 'https://2water.example.com/k/617/?view=22');
    assert.equal(await workbenchUrl(kintone, true), 'https://2water.example.com/k/m/617/?view=23');
    kintone.buildPageUrl = async () => 'https://other.example.com/k/617/?view=22';
    assert.equal(await workbenchUrl(kintone, false), '');
  } finally {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  }
});

test('a parked badge describes a waiting order and leaves the native workflow status intact', () => {
  const parked = normalize({
    ...source, 状态: { value: '制作中' }, queue_wait_reason: { value: ' 等待普通测试身份 ' },
  });
  assert.equal(displayedStatus(parked), '已挂起');
  assert.equal(parked.status, '制作中');
  assert.deepEqual(nextStep(parked).hints, ['等待普通测试身份']);
  assert.equal(displayedStatus({ ...parked, waitReason: '' }), '制作中');
  assert.equal(displayedStatus({ ...parked, status: '已交付' }), '已交付');
});

test('current delivery uses the latest progress entry and preserves earlier notes', () => {
  const url = 'https://delivery.example.com/k/#/space/36';
  const trial = '已验证登记流程。\n正在核对验收账号。';
  const history = '已领单，目前不可试用。\r\n\r\n' +
    `制作空间（配置中） ${url}\r\n已创建 App 草稿。`;
  const making = normalize({
    ...source, 状态: { value: '制作中' }, delivery_url: { value: '' },
    delivery_notes: { value: `${history}\r\n\r\n试用入口（制作中） ${url}\r\n${trial}` },
  });
  assert.deepEqual(currentDelivery(making), { kind: 'trial', url, notes: trial, history });
  assert.equal(currentDelivery({ ...making, deliveryNotes: history }).kind, 'workspace');
  assert.equal(currentDelivery({ ...making, deliveryNotes: '目前不可试用。' }), null);
  assert.equal(currentDelivery({
    ...making, deliveryNotes: `${making.deliveryNotes}\n\n试用入口（制作中） https://other.example.com/k/#/space/36`,
  }), null);
});

test('submitted delivery exposes the formal review link before approval', () => {
  const reviewing = normalize({ ...source, 状态: { value: '待验收' } });
  assert.deepEqual(currentDelivery(reviewing), { kind: 'review', url: 'https://delivery.example.com/k/120/' });
  assert.equal(currentDelivery({ ...reviewing, deliveryUrl: '' }), null);
  assert.equal(currentDelivery({ ...reviewing, status: '已交付' }), null);
});

test('parking a submitted delivery keeps it visible under awaiting acceptance', () => {
  const reviewing = normalize({
    ...source, 状态: { value: '待验收' }, queue_wait_reason: { value: '等待正式确认' },
  });
  assert.equal(displayedStatus(reviewing), '待验收');
  assert.deepEqual(nextStep(reviewing).hints, ['等待正式确认']);
  assert.equal(currentDelivery(reviewing).kind, 'review');
  assert.equal(displayedStatus({ ...reviewing, deliveryUrl: '' }), '已挂起');
});

test('formal delivery notes distinguish the current summary from retained trial history', () => {
  const history = '试用入口（制作中） https://delivery.example.com/k/#/space/35\n到货台账尚未建成，等待复验。\n\n独立复验已通过。';
  const notes = '首页含操作说明，App 127 用于导入批次。';
  const reviewing = normalize({
    ...source, 状态: { value: '待验收' }, delivery_notes: { value: `${history}\n\n正式交付：${notes}` },
  });
  assert.deepEqual(formalDeliveryNotes(reviewing), { notes, history });
  assert.deepEqual(formalDeliveryNotes({ ...reviewing, status: '已交付' }), { notes, history });
  assert.deepEqual(formalDeliveryNotes({ ...reviewing, deliveryNotes: notes }), { notes, history: '' });
  assert.deepEqual(formalDeliveryNotes({ ...reviewing, deliveryUrl: '' }), { notes: reviewing.deliveryNotes, history: '' });
});

test('independent review is displayed apart from delivery and leaves formal acceptance pending', () => {
  const history = '制作中等待普通角色账号。\r\n\r\n独立复验通过：这是上次发布。';
  const notes = '私有 Space 首页包含各角色的入口。';
  const review = '独立复验通过：普通账号读到样本。\r\n\r\n独立复验通过：复查同一记录。';
  const reviewing = normalize({
    ...source, 状态: { value: '待验收' }, acceptance_status: { value: '待确认' },
    delivery_notes: { value: `${history}\r\n\r\n正式交付：${notes}\r\n\r\n${review}` },
  });
  assert.deepEqual(formalDeliveryNotes(reviewing), { notes, history, review });
  assert.deepEqual(formalDeliveryNotes({ ...reviewing, deliveryNotes: `${notes}\n\n${review}` }), { notes, history: '', review });
  assert.equal(displayedStatus(reviewing), '待验收');
  assert.equal(reviewing.acceptance, '待确认');
  assert.equal(nextStep(reviewing).title, '登记客户答复并处理验收');
});

test('an incidental mention of independent review stays in the original delivery notes', () => {
  const notes = '本单用「独立复验通过：」作为示例。\n独立复验通过：这一行属于同一段记录。';
  const reviewing = normalize({ ...source, 状态: { value: '待验收' }, delivery_notes: { value: notes } });
  assert.deepEqual(formalDeliveryNotes(reviewing), { notes, history: '' });
  const draft = `${notes}\n\n独立复验通过：先在试用环境测试。`;
  assert.deepEqual(formalDeliveryNotes({ ...reviewing, status: '制作中', deliveryNotes: draft }), { notes: draft, history: '' });
});

test('shows failed and partial independent reviews before a later pass without confirming acceptance', () => {
  const notes = '交付 Space 提供普通登记员入口。';
  const history = '早期试用记录。';
  const partial = '独立复验部分通过：普通登记员已保存，报表下钻待验。';
  const failed = '独立复验未通过：报表遗漏已保存的记录。';
  const passed = '独立复验通过：修正筛选后可从报表打开记录。';
  const reviewing = normalize({
    ...source, 状态: { value: '待验收' }, acceptance_status: { value: '待确认' },
  });
  for (const review of [partial, failed, [partial, failed, passed].join('\n\n')]) {
    const order = { ...reviewing, deliveryNotes: `${history}\n\n正式交付：${notes}\n\n${review}` };
    assert.deepEqual(formalDeliveryNotes(order), { notes, history, review });
    assert.equal(order.acceptance, '待确认');
    assert.equal(displayedStatus(order), '待验收');
  }
});
