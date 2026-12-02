export const appId = 617;
export const workbenchMountId = 'steward-intake-workbench';
export const statuses = ['待交接', '制作中', '待验收', '已交付'];
export const parkedStatus = '已挂起';
export const feedbackKinds = ['缺陷', '新增需求'];

const fields = [
  '$id', '状态', '执行者', '更新时间', '创建时间', 'request_title',
  'customer_name', 'request_owner', 'acceptance_owner', 'business_request',
  'acceptance_criteria', 'access_handoff', 'acceptance_status', 'acceptance_feedback',
  'target_url', 'delivery_url', 'delivery_notes', 'root_order_id', 'order_kind', 'queue_wait_reason',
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
    title: text(record, 'request_title'),
    customer: text(record, 'customer_name'),
    status: text(record, '状态'),
    waitReason: text(record, 'queue_wait_reason'),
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

export function displayedStatus(request) {
  const waitingInProduction = request.status === '制作中';
  const waitingWithoutDelivery = request.status === '待验收' && !request.deliveryUrl;
  return request.waitReason && (waitingInProduction || waitingWithoutDelivery) ? parkedStatus : request.status;
}

function notesAfterMarker(text, marker) {
  return {
    notes: text.slice(marker.index + marker[0].length).trim(),
    history: text.slice(0, marker.index).trim(),
  };
}

export function currentDelivery(request) {
  if (request.status === '待验收' && request.deliveryUrl) {
    return { kind: 'review', url: request.deliveryUrl };
  }
  if (request.status !== '制作中' || !request.targetUrl || request.isSimulation) return null;

  const marker = /^(制作空间（配置中）|试用入口（制作中）)[ \t]+(\S+)[ \t]*\r?$/gm;
  const latest = [...request.deliveryNotes.matchAll(marker)].at(-1);
  const href = latest && safeLink(latest[2]);
  if (!href) return null;

  const url = new URL(href);
  if (url.protocol !== 'https:' || url.origin !== new URL(request.targetUrl).origin ||
      !/^\/k\/?$/.test(url.pathname) || url.search ||
      !/^#\/?space\/[1-9][0-9]*(?:\/thread\/[1-9][0-9]*)?\/?$/.test(url.hash)) return null;

  return {
    kind: latest[1] === '制作空间（配置中）' ? 'workspace' : 'trial',
    url: href,
    ...notesAfterMarker(request.deliveryNotes, latest),
  };
}

export function formalDeliveryNotes(request) {
  const text = request.deliveryNotes;
  const original = { notes: text, history: '' };
  if (!request.deliveryUrl || !['待验收', '已交付'].includes(request.status)) return original;

  const marker = [...text.matchAll(/^正式交付(?:说明)?(?:[：:]|[ \t]*\r?$)/gm)].at(-1);
  const marked = marker && notesAfterMarker(text, marker);
  const sections = marked?.notes ? marked : original;
  const reviewMarker = /(?:^|\r?\n[ \t]*\r?\n)(?=独立复验(?:通过|未通过|部分通过)[：:][ \t]*\S)/.exec(sections.notes);
  if (!reviewMarker) return sections;

  const reviewStart = reviewMarker.index + reviewMarker[0].length;
  return {
    notes: sections.notes.slice(0, reviewStart).trimEnd(),
    history: sections.history,
    review: sections.notes.slice(reviewStart),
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

export async function nativeListUrl(kintone, mobile) {
  try {
    const lists = (await kintone.app.getViews()).filter(({ type }) => type === 'LIST');
    const view = lists.find(({ builtinType }) => builtinType === 'ALL') ?? lists[0];
    return view ? await listViewUrl(kintone, mobile, view.id) : '';
  } catch {
    return '';
  }
}

async function listViewUrl(kintone, mobile, viewId) {
  const page = await kintone.buildPageUrl(mobile ? 'APP_INDEX_MOBILE' : 'APP_INDEX', {
    appId: String(appId),
    viewId,
  });
  const url = new URL(page, window.location.origin);
  return url.origin === window.location.origin && !url.username && !url.password ? url.href : '';
}

export async function workbenchUrl(kintone, mobile) {
  try {
    const endpoint = kintone.api.url('/k/v1/app/views.json', true);
    const { views } = await kintone.api(endpoint, 'GET', { app: appId });
    const template = document.createElement('template');
    const view = Object.values(views).find(({ type, device, html }) => {
      if (type !== 'CUSTOM' || (mobile && device === 'DESKTOP') || typeof html !== 'string') return false;
      template.innerHTML = html;
      return template.content.getElementById(workbenchMountId) !== null;
    });
    return view ? await listViewUrl(kintone, mobile, view.id) : '';
  } catch {
    return '';
  }
}

export function feedbackReady(root) {
  return Boolean(root?.rootVisible && root.customer && root.requestOwners.length && root.acceptanceOwners.length);
}

export function feedbackTarget(root) {
  return root.status === '已交付' && root.deliveryUrl ? root.deliveryUrl : root.targetUrl;
}

export async function submitFeedback(kintone, root, draft) {
  const title = draft.title.trim();
  const description = draft.description.trim();
  const criteria = draft.criteria?.trim();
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
  const target = feedbackTarget(root);
  if (target) record.target_url = { value: target };
  if (criteria) record.acceptance_criteria = { value: criteria };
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
  if (displayedStatus(request) === parkedStatus) {
    return { title: '等待补充后恢复', people: [], role: '', hints: [request.waitReason] };
  }
  switch (request.status) {
    case '待交接': {
      const hints = [
        !request.description && '补充业务需求',
        !request.targetUrl && '补充客户环境地址',
        request.handoff !== '已核验' && '完成凭证交接与核验',
        !request.criteria && '明确本单验收标准',
        !request.requestOwners.length && '指定制作负责人',
        !request.acceptanceOwners.length && '指定验收跟进人',
      ].filter(Boolean);
      return {
        title: hints.length ? '确认范围，完成交接' : '交接资料齐备，等待领单',
        people: hints.length ? request.assignees : request.requestOwners,
        role: hints.length ? '建单执行者' : '制作负责人',
        hints,
      };
    }
    case '制作中':
      return { title: '补齐交付信息并提交验收', people: request.requestOwners, role: '制作负责人', hints: [] };
    case '待验收': {
      const hints = request.waitReason ? [request.waitReason] : [];
      return request.acceptance === '需补充'
        ? { title: '记录需补做内容并退回', people: request.acceptanceOwners, role: '验收跟进人', hints }
        : { title: '登记客户答复并处理验收', people: request.acceptanceOwners, role: '验收跟进人', hints };
    }
    case '已交付':
      return { title: '本单流程已结束', people: [], role: '', hints: [] };
    default:
      return { title: '查看原生记录中的流程信息', people: [], role: '', hints: [] };
  }
}
