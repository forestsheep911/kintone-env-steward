import { requireBusiness } from './pure.mjs';

const modules = Object.freeze({
  formula_balance: 'formula-balance.mjs',
  nonstandard_rfq: 'nonstandard-rfq.mjs',
  payable_cheque: 'payable-cheque.mjs',
  po_commission_release: 'po-commission-release.mjs',
  stability_followup: 'stability-followup.mjs',
  controlled_document_release: 'controlled-document-release.mjs',
  project_month_allocation: 'project-month-allocation.mjs',
  serialized_demo_loan: 'serialized-demo-loan.mjs',
  repair_warranty_parts: 'repair-warranty-parts.mjs',
  machine_component_configuration: 'machine-component-configuration.mjs',
  contract_installment_billing: 'contract-installment-billing.mjs',
  licensed_quantity_decision: 'licensed-quantity-decision.mjs',
});
export const registeredSystems = () => Object.keys(modules);
export function domainPath(id) { requireBusiness(Object.hasOwn(modules, id), 'unsupported-source-system'); return new URL(`./domains/${modules[id]}`, import.meta.url); }
export async function loadDomain(id) {
  const path = domainPath(id);
  let domain;
  try { domain = await import(path.href); } catch { requireBusiness(false, 'source-domain-not-installed'); }
  requireBusiness(domain.definition?.id === id && typeof domain.prepare === 'function' && typeof domain.plan === 'function', 'invalid-installed-domain');
  return domain;
}
