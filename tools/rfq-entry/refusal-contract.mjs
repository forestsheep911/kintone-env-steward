import { decimal, requireBusiness } from '../source-business/pure.mjs';
import { lineFields, operationKey } from './contract.mjs';

const text = (v) => typeof v === 'string' && /\S/.test(v) && v.length <= 255 && !/[\r\n]/.test(v);
const lineLabels = { product_name: '产品名称', product_model: '产品型号', product_line: '产品线', requested_brand: '期望品牌', unit: '单位' };
export function assessCreate(command) {
  requireBusiness(command.payload.action === 'rfq.create', 'refusal-action-unsupported');
  const clone = structuredClone(command), p = clone.payload, issues = [];
  if (!text(p.title)) { issues.push({ code: 'title', row: 0 }); p.title = '待更正标题'; }
  if (p.requested_date === '') { issues.push({ code: 'requested_date', row: 0 }); p.requested_date = '2000-01-01'; }
  if (!p.lines.length) {
    issues.push({ code: 'lines', row: 0 });
    p.lines.push({ product_name: '待更正', product_model: '待更正', product_line: '待更正', requested_brand: '待更正', unit: '待更正', quantity: '1' });
  } else p.lines.forEach((line, index) => {
    for (const field of lineFields.filter((f) => f !== 'quantity')) if (!text(line[field])) {
      issues.push({ code: field, row: index + 1 }); line[field] = '待更正';
    }
    let valid = text(line.quantity);
    if (valid) { try { const n = decimal(line.quantity, 3); valid = n > 0n && n <= 999999999999n; } catch { valid = false; } }
    if (!valid) { issues.push({ code: 'quantity', row: index + 1 }); line.quantity = '1'; }
  });
  requireBusiness(issues.length > 0, 'no-supported-input-issue');
  return { issues, clone };
}
export function refusalResult(scope, command, issue) {
  const prefix = issue.row ? `第${issue.row}行` : '';
  const reason = issue.code === 'title' ? '申请标题不能为空或超过长度限制' : issue.code === 'requested_date' ? '请选择需求日期' : issue.code === 'lines' ? '至少需要一条询价明细' : issue.code === 'quantity' ? `${prefix}数量须大于零，最多三位小数且不超过999999999.999` : `${prefix}${lineLabels[issue.code]}不能为空或超过长度限制`;
  requireBusiness(issue.code === 'title' || issue.code === 'requested_date' || issue.code === 'lines' || issue.code === 'quantity' || Object.hasOwn(lineLabels, issue.code), 'invalid-refusal-issue');
  const result = { result_status: `已拒绝：${reason}。请复制并更正后新建申请；可能仍有其他问题。`, result_operation_key: operationKey(scope, command.app_id, command.record_id), result_rfq_key: '', result_quote_key: '', result_link: `rfq-entry-refusal/0.1:${issue.code}:${issue.row}` };
  requireBusiness(Object.values(result).every((v) => v.length <= 255), 'refusal-result-too-long');
  return result;
}
