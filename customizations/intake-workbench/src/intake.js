export const appId = 617;
export const statuses = ['待交接', '制作中', '待验收', '已交付'];
export const feedbackKinds = ['缺陷', '新增需求'];

const fields = [
  '$id', '状态', '执行者', '更新时间', '创建时间', 'request_title',
  'customer_name', 'request_owner', 'acceptance_owner', 'business_request',
  'acceptance_criteria', 'access_handoff', 'acceptance_status', 'acceptance_feedback',
  'target_url', 'delivery_url', 'delivery_notes', 'root_order_id', 'order_kind',
];

function text(record, code) {
  const value = record?.[code]?.value;
  return typeof value === 'string' ? value.trim() : '';
}

function people(record, code) {
  const users = record?.[code]?.value;
  if (!Array.isArray(users)) return [];
  return users.flatMap((user) =>
    typeof user?.code === 'string' && user.code
      ? [{ code: user.code, name: typeof user.name === 'string' && user.name || user.code }]
      : [],
  );
}

export function safeLink(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : '';
  } catch {
    return '';
  }
}

export function normalize(record) {
  const id = text(record, '$id');
  if (!/^[1-9][0-9]*$/.test(id)) throw new Error('Invalid record identifier');

  const rootId = text(record, 'root_order_id');
  const rootVisible = Object.hasOwn(record, 'root_order_id');
  const kind = text(record, 'order_kind');
  const deliveryUrl = safeLink(text(record, 'delivery_url'));
  const isSimulation = Boolean(deliveryUrl && /(?:^|\.)invalid\.?$/i.test(new URL(deliveryUrl).hostname));

  return {
    id,
    rootId: rootId || id,
    rootVisible,
    kind: kind || (rootId ? '反馈' : '原始需求'),
    title: text(record, 'request_title') || '未显示标题',
    customer: text(record, 'customer_name'),
    status: text(record, '状态'),
    assignees: people(record, '执行者'),
    requestOwners: people(record, 'request_owner'),
    acceptanceOwners: people(record, 'acceptance_owner'),
    updatedAt: text(record, '更新时间'),
    createdAt: text(record, '创建时间'),
    description: text(record, 'business_request'),
    criteria: text(record, 'acceptance_criteria'),
    handoff: text(record, 'access_handoff'),
    acceptance: text(record, 'acceptance_status'),
    acceptanceFeedback: text(record, 'acceptance_feedback'),
    targetUrl: safeLink(text(record, 'target_url')),
    deliveryUrl: isSimulation ? '' : deliveryUrl,
    isSimulation,
    deliveryNotes: text(record, 'delivery_notes'),
  };
}

function recordsUrl(kintone) {
  const url = new URL(kintone.api.url('/k/v1/records.json', true), window.location.origin);
  if (url.origin !== window.location.origin) throw new Error('Invalid API origin');
  return url.href;
}

export async function loadRequests(kintone, signal) {
  const results = [];
  const url = recordsUrl(kintone);
  const limit = 500;
  let before = '';

  do {
    signal.throwIfAborted();
    const query = `${before ? `$id < ${before} ` : ''}order by $id desc limit ${limit}`;
    const { records } = await kintone.api(url, 'GET', { app: appId, query, fields });
    signal.throwIfAborted();
    const page = records.map(normalize);
    results.push(...page);
    if (page.length < limit) return results;
    const lastId = page.at(-1).id;
    if (before && BigInt(lastId) >= BigInt(before)) throw new Error('Invalid pagination');
    before = lastId;
  } while (before);
}

export async function mayAddRecords(kintone, mobile) {
  const app = mobile ? kintone.mobile?.app : kintone.app;
  try {
    return await app?.getAddRecordButtonDisplayState() === 'VISIBLE';
  } catch {
    return false;
  }
}

export function feedbackReady(root) {
  return Boolean(root?.rootVisible && root.customer && root.requestOwners.length && root.acceptanceOwners.length);
}

export async function submitFeedback(kintone, root, draft) {
  const title = draft.title.trim();
  const description = draft.description.trim();
  if (!feedbackReady(root) || !feedbackKinds.includes(draft.kind) || !title || !description) {
    throw new Error('Incomplete feedback');
  }

  const record = {
    root_order_id: { value: root.id },
    order_kind: { value: draft.kind },
    request_title: { value: title },
    customer_name: { value: root.customer },
    request_owner: { value: root.requestOwners.map(({ code }) => ({ code })) },
    acceptance_owner: { value: root.acceptanceOwners.map(({ code }) => ({ code })) },
    business_request: { value: description },
    access_handoff: { value: '待交接' },
  };
  if (root.targetUrl) record.target_url = { value: root.targetUrl };
  const { ids } = await kintone.api(recordsUrl(kintone), 'POST', { app: appId, records: [record] });
  return typeof ids?.[0] === 'string' && /^[1-9][0-9]*$/.test(ids[0]) ? ids[0] : null;
}

export function requestFamily(requests, selected) {
  if (!selected.rootVisible) return [selected];
  return requests.filter((request) => request.rootVisible && request.rootId === selected.rootId);
}

export function byRecentUpdate(a, b) {
  return (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0)
    || (BigInt(a.id) < BigInt(b.id) ? 1 : BigInt(a.id) > BigInt(b.id) ? -1 : 0);
}

export function latestDelivery(family) {
  return family.filter((request) => request.status === '已交付' && request.deliveryUrl)
    .sort(byRecentUpdate)[0];
}

export function nextStep(request) {
  switch (request.status) {
    case '待交接':
      return {
        title: '确认范围，完成交接',
        people: request.assignees,
        role: '建单执行者',
        hints: [
          !request.targetUrl && '补充客户环境地址',
          request.handoff !== '已核验' && '完成凭证交接与核验',
          !request.criteria && '明确本单验收标准',
        ].filter(Boolean),
      };
    case '制作中':
      return { title: '补齐交付信息并提交验收', people: request.requestOwners, role: '制作负责人', hints: [] };
    case '待验收':
      return request.acceptance === '需补充'
        ? { title: '记录需补做内容并退回', people: request.acceptanceOwners, role: '验收跟进人', hints: [] }
        : { title: '登记客户答复并处理验收', people: request.acceptanceOwners, role: '验收跟进人', hints: [] };
    case '已交付':
      return { title: '本单流程已结束', people: [], role: '', hints: [] };
    default:
      return { title: '查看原生记录中的流程信息', people: [], role: '', hints: [] };
  }
}
