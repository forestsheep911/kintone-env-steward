import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import Ajv from 'ajv';
import { definition, plan, prepare } from './source-business/domains/formula-balance.mjs';
import { validateInput } from './source-business/model.mjs';
import { BusinessRefusal } from './source-business/pure.mjs';

const host = '127.0.0.1';
const port = Number(process.argv[2] ?? 4316);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port must be between 1 and 65535');
const origin = `http://${host}:${port}`;
const root = new URL('../customizations/formula-workbench/', import.meta.url);
const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/workbench.js', ['workbench.js', 'text/javascript']],
  ['/workbench.css', ['workbench.css', 'text/css']],
]);
const validate = new Ajv({ strict: true, allErrors: true }).compile(definition.actions[0].payload_schema);
const messages = {
  'invalid-balancing-component': '请在 A 阶段指定且仅指定一个平衡组分。',
  'invalid-component-dosage': '普通组分不能为负数，单个普通组分也不能占满 100%。',
  'formula-total-exceeded': '普通组分合计超过 100%。请降低比例后重新试算。',
  'duplicate-business-identity': '有重复的组分编号，请删除重复行后重新添加。',
};

function refusal(message, issues) {
  return { kind: 'refused', message, ...(issues?.length ? { issues } : {}) };
}

function preview(payload) {
  if (!validate(payload)) {
    const issue = validate.errors.find(({ instancePath }) => /^\/components\/\d+$/.test(instancePath))
      ?? validate.errors[0];
    const path = issue.instancePath || (issue.params.missingProperty ? `/${issue.params.missingProperty}` : '');
    const row = /^\/components\/(\d+)/.exec(path);
    const message = row
      ? `第 ${Number(row[1]) + 1} 行输入无效。请核对材料、阶段和比例（最多三位小数）。`
      : '请核对配方族、版本号、产品名称和组分。配方族需以字母或数字开头，版本号为 1 至 999999。';
    return refusal(message, [{ path, message }]);
  }
  const key = `${payload.family}#${payload.version}`;
  const business_date = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  const fields = { schema_version: '0.1', contract_version: '0.1', system_id: definition.id, business_date };
  const preparation = { ...fields, kind: 'source-business-preparation', fixture_id: `formula-${key}`, payload: { formulas: [payload] } };
  const command = { ...fields, kind: 'source-business-command', action_id: 'formula.balance', source_key: key, occurrence_key: 'balance', payload };
  try {
    validateInput(preparation, definition);
    validateInput(command, definition);
    const [{ record }] = prepare(preparation.payload);
    const result = plan(command, { formulas: [{ id: '1', revision: '1', record }] });
    if (result.kind !== 'planned') return refusal(messages[result.code] ?? '无法试算，请检查组分。');
    const [change] = result.changes;
    return { kind: 'previewed', balance: change.record.composition.find(({ role }) => role === '平衡').dosage, total: record.total_percent, preparation, command };
  } catch (error) {
    if (error instanceof BusinessRefusal) return refusal(messages[error.code] ?? '输入未通过业务校验。请检查是否有重复行或无效值。');
    throw error;
  }
}

function send(response, status, body, type = 'application/json') {
  response.writeHead(status, {
    'Content-Type': `${type}; charset=utf-8`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  });
  response.end(type === 'application/json' ? JSON.stringify(body) : body);
}

createServer(async (request, response) => {
  if (request.headers.host !== `${host}:${port}`) return send(response, 403, refusal('请使用启动时显示的本地地址。'));
  try {
    const asset = files.get(request.url);
    if (request.method === 'GET' && asset) {
      const [filename, type] = asset;
      return send(response, 200, await readFile(new URL(filename, root)), type);
    }
    if (request.method !== 'POST' || request.url !== '/api/preview') return send(response, 404, refusal('页面不存在。'));
    if (request.headers.origin !== origin || request.headers['content-type'] !== 'application/json') {
      return send(response, 403, refusal('请从配方工作台发起试算。'));
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > 32_768) {
        response.setHeader('Connection', 'close');
        return send(response, 413, refusal('输入过大。请将组分减少至 30 行以内。'));
      }
      chunks.push(chunk);
    }
    let payload;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return send(response, 400, refusal('无法读取输入，请重新试算。'));
    }
    const result = preview(payload);
    return send(response, result.kind === 'previewed' ? 200 : 422, result);
  } catch (error) {
    console.error(error);
    if (!response.headersSent) send(response, 500, refusal('试算服务出错，请重试。'));
  }
}).listen(port, host, () => console.log(`配方工作台 ${origin}`));
