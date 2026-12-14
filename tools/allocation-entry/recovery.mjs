import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { canonical, digest, requireBusiness } from '../source-business/pure.mjs';
import { checkedFile, existingRun, readJson } from '../source-business/store.mjs';
import { normalizeSubsystemLayout } from '../subsystem-configuration.mjs';
import { target } from './configuration.mjs';

const same = (a, b) => canonical(a) === canonical(b);
const evidenceError = 'allocation-stage-recovery-evidence';
const inbox = '105';
const withoutTime = ({ captured_at, snapshot: { captured_at: recorded, ...snapshot }, ...rest }) => ({ ...rest, snapshot });

export function readRecovery({ workspace, resume, plan, baseline, claim, script }) {
  const run = existingRun(workspace, resume);
  const read = name => readJson(checkedFile(workspace, join(run, name)));
  const original = name => readJson(checkedFile(workspace, join(dirname(run), 'baseline-03', name)));
  const oldPlan = original('plan.json'), oldBaseline = original('baseline.json');
  const stopped = read('stopped.json');
  requireBusiness(claim?.schema_version === '0.1' && claim.kind === 'allocation-entry-staging-claim' &&
    claim.run === run && /^[a-f0-9]{32}$/.test(claim.nonce) && same(read('claim.json'), claim) &&
    claim.scope_sha === digest(target) && claim.plan_sha256 === digest(oldPlan) &&
    oldPlan.baseline_sha256 === digest(oldBaseline) &&
    stopped.kind === 'allocation-entry-stage-stopped' && stopped.reason === 'unexpected-field-property' &&
    stopped.plan_sha256 === claim.plan_sha256 && stopped.claim_retained === true && stopped.effects_possible === true &&
    stopped.inbox_app_id === inbox && same(withoutTime(oldBaseline), withoutTime(baseline)), evidenceError);
  const oldRows = oldPlan.new_inbox.properties.rows_json;
  requireBusiness(oldRows.type === 'MULTI_LINE_TEXT' && !Object.hasOwn(oldRows, 'required') &&
    plan.customization_sha256 === digest(script) && same(plan, {
      ...oldPlan, baseline_sha256: digest(baseline),
      new_inbox: { ...oldPlan.new_inbox, properties: { ...oldPlan.new_inbox.properties, rows_json: { ...oldRows, required: false } } },
    }), evidenceError);
  const number = value => String(value).padStart(3, '0');
  const expected = ['001-intent.json', '002-response.json', '003-initial.json', 'claim.json', 'stopped.json'];
  for (let n = 4; n <= 16; n += 2) expected.push(number(n) + '-intent.json', number(n + 1) + '-response.json');
  requireBusiness(same(readdirSync(run).sort(), expected.sort()), evidenceError);

  const first = read('001-intent.json'), created = read('002-response.json'), initial = read('003-initial.json');
  const createdRevision = created.response?.revision;
  requireBusiness(first.kind === 'intent' && first.operation === 'create' && same(first.request, {
    name: oldPlan.new_inbox.name, space: Number(target.space_id), thread: Number(target.thread_id),
  }) && created.kind === 'response' && created.operation === 'create' && /^[1-9][0-9]*$/.test(createdRevision) &&
    same(created.response, { app: inbox, revision: createdRevision }) && initial.kind === 'initial' &&
    initial.app === inbox && Object.values(initial.settings).every(({ revision }) => revision === createdRevision),
  evidenceError);
  const grants = oldPlan.permission_targets.inbox;
  const upload = read('015-response.json');
  const fileKey = upload.response?.fileKey;
  requireBusiness(typeof fileKey === 'string' && fileKey.length > 0 && fileKey.length <= 1024, evidenceError);
  const patches = [
    ['fields', { properties: oldPlan.new_inbox.properties }],
    ['layout', { layout: [...oldPlan.new_inbox.layout, ...normalizeSubsystemLayout(initial.settings.layout.layout)] }],
    ['appAcl', { rights: grants.app }], ['recordAcl', { rights: grants.record }], ['fieldAcl', { rights: grants.field }],
    ['upload', { app: inbox, filename: 'entry.js', sha256: digest(script), size: script.length }],
    ['customize', { scope: 'ALL', desktop: { js: [{ type: 'FILE', file: { fileKey } }], css: [] }, mobile: { js: [], css: [] } }],
  ];
  let revision = BigInt(createdRevision);
  for (const [index, [operation, patch]] of patches.entries()) {
    const intent = read(number(4 + index * 2) + '-intent.json');
    const result = read(number(5 + index * 2) + '-response.json');
    const upload = operation === 'upload';
    const request = upload ? patch : { app: inbox, revision: String(revision++), ...patch };
    requireBusiness(intent.kind === 'intent' && result.kind === 'response' && intent.operation === operation &&
      result.operation === operation && same(intent.request, request) &&
      same(result.response, upload ? { fileKey } : { revision: String(revision) }), evidenceError);
  }
  return { claim, app: inbox, initial: initial.settings, revision: String(revision) };
}
