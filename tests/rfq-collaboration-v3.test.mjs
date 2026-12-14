import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync,writeFileSync,unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { harness,creation,dispatch,feedback } from './fixtures/rfq-collaboration-v3.mjs';
import { digest } from '../tools/source-business/pure.mjs';
const amend=(q,reason='纠正采购与销售报价')=>({...feedback(q),action:'quote.amend',purchase_price:'10.01',sales_price:'12.02',amendment_reason:reason});
async function initial(t){const h=harness(t);await h.apply(h.server.submit(creation()));await h.apply(h.server.submit(dispatch(h.server.records('61')[0])));h.feedbackId=h.server.submit(feedback(h.server.records('62')[0]),'operator');h.feedbackProof=await h.apply(h.feedbackId);await h.activate();return h;}
test('legacy first feedback then versions 2 to 3 to 4 preserve full lineage and mixed ordinary lifecycle',async t=>{
 const h=await initial(t),original=h.server.records('62')[0],originalRf=h.server.records('61')[0],oldOther=h.server.records('62')[1];
 const id=h.server.submit(amend(original),'operator'),p=await h.apply(id);assert.equal(JSON.parse(readFileSync(join(p.run,'preview.json'))).data.request.requests.length,5);
 const first=h.server.records('62')[0];assert.equal(first.quote_version.value,'3');assert.equal(h.server.records('61')[0].items.value[0].value.feedback_version.value,'2');assert.deepEqual(h.server.records('62')[1],oldOther);assert.deepEqual(h.server.records('61')[0].items.value.map(r=>r.id),originalRf.items.value.map(r=>r.id));
 const second=amend(first,'修正联系人和交期');Object.assign(second,{contact_name:'Other contact',lead_days:'5',purchase_price:'11.00'});await h.apply(h.server.submit(second,'operator'));
 assert.equal(h.server.records('62')[0].quote_version.value,'4');
 const receipts=h.server.records('63').filter(r=>r.entry_kind.value==='operation').map(r=>({record:r,s:JSON.parse(r.semantic_json.value)})).filter(x=>x.s.input.action_id==='quote.amend');
 assert.equal(receipts.length,2);for(const [i,r]of receipts.entries()){const a=r.s.authority.amendment;assert.equal(a.from_quote_version,String(i+2));assert.equal(a.to_quote_version,String(i+3));assert.equal(a.original_feedback_operation_key,h.feedbackProof.operationKey);assert.equal(a.previous_quote.contact_name,i?'Contact':'Contact');assert.equal(a.previous_source_line.feedback_version,String(i+1));}
 assert.equal(receipts[0].s.authority.amendment.reason,'纠正采购与销售报价');assert.equal(receipts[1].s.authority.amendment.reason,'修正联系人和交期');assert.equal(receipts[0].s.authority.amendment.previous_quote.purchase_price,'0.00');assert.equal(receipts[1].s.authority.amendment.previous_quote.purchase_price,'10.01');assert.equal(receipts[1].s.authority.amendment.previous_operation_key,p.operationKey);
 const count=h.server.bulkCount;assert.equal((await h.preview(id)).kind,'already-applied');assert.equal(h.server.bulkCount,count);const history=await h.history(h.feedbackId);assert.equal(history.operationStatus,'committed');assert.equal(history.currentStateStatus,'changed');
 await h.apply(h.server.submit(feedback(h.server.records('62')[1]),'operator'));
 const c=h.server.submit(creation());await h.apply(c);const rf=h.server.records('61').at(-1);await h.apply(h.server.submit(dispatch(rf)));for(const q of h.server.records('62').filter(q=>q.rfq_key.value===rf.record_key.value))await h.apply(h.server.submit(feedback(q),'operator'));
 const bad=creation();bad.lines[0].quantity='0';const rejected=h.server.submit(bad);const refusal=await h.apply(rejected);assert.equal(refusal.purpose,'create-input-refusal');assert.equal((await h.preview(rejected)).kind,'already-published');
});
test('lower-version amendment publishes a typed result without business changes and future versions stop',async t=>{
 const h=await initial(t),old=h.server.records('62')[0],stale=h.server.submit(amend(old),'operator');await h.apply(h.server.submit(amend(old),'operator'));
 const before=[h.server.records('61'),h.server.records('62'),h.server.records('63')],p=await h.apply(stale);assert.equal(p.purpose,'stale-amendment-refusal');assert.deepEqual([h.server.records('61'),h.server.records('62'),h.server.records('63')],before);assert.equal(h.server.records('64').find(r=>r.$id.value===stale).result_status.value,'报价已更新，请重新选择当前版本后提交更正');assert.equal((await h.preview(stale)).kind,'already-published');
 const future=amend(h.server.records('62')[0]);future.quote_version='9';const count=h.server.bulkCount;assert.equal((await h.preview(h.server.submit(future,'operator'))).kind,'refused');assert.equal(h.server.bulkCount,count);
});
test('no-op, wrong owner, inactive identity and invalid replacements make no writes',async t=>{
 const h=await initial(t),q=h.server.records('62')[0],count=h.server.bulkCount;
 const no={...feedback(q),action:'quote.amend',amendment_reason:'无变化'};assert.equal((await h.preview(h.server.submit(no,'operator'))).reason,'amendment-no-change');
 assert.equal((await h.preview(h.server.submit(amend(q),'requester'))).reason,'assigned-operator-required');
 for(const patch of [{amendment_reason:''},{purchase_price:'-1'},{moq:'0'},{feedback_date:'2026-02-30'},{feedback_date:'2026-11-14'},{lead_days:'3651'}])assert.equal((await h.preview(h.server.submit({...amend(q),...patch},'operator'))).kind,'refused');
 h.server.inactive.add('operator');assert.equal((await h.preview(h.server.submit(amend(q),'operator'))).reason,'native-actor-inactive');assert.equal(h.server.bulkCount,count);
});
test('coordinated quote and source tampering cannot authorize a new amendment',async t=>{
 const h=await initial(t),q=h.server.records('62')[0],rf=h.server.records('61')[0],count=h.server.bulkCount;
 h.server.mutate('62',q.$id.value,r=>{r.purchase_price.value='8.00';});h.server.mutate('61',rf.$id.value,r=>{r.items.value[0].value.purchase_price.value='8.00';});
 const result=await h.preview(h.server.submit(amend(h.server.records('62')[0]),'operator'));assert.equal(result.reason,'lineage-current-state-drift');assert.equal(h.server.bulkCount,count);
});
test('atomic rollback and lost response retain shared claims and reconcile without resend',async t=>{
 const h=await initial(t),id=h.server.submit(amend(h.server.records('62')[0]),'operator'),p=await h.preview(id),before=h.server.snapshot();
 h.server.fault='reject-inbox';assert.equal((await h.execute(p)).kind,'refused-no-write');assert.deepEqual(h.server.snapshot(),before);
 const retry=await h.preview(id);h.server.fault='postcommit-loss';assert.equal((await h.execute(retry)).kind,'outcome-unknown');const count=h.server.bulkCount;
 assert.equal((await h.preview(h.server.submit(creation()))).reason,'aggregate-outcome-unresolved');
 assert.equal((await h.runner.reconcile(h.target,retry.run,h.output())).kind,'reconciled-committed');assert.equal((await h.preview(id)).kind,'already-applied');assert.equal(h.server.bulkCount,count);
});
test('missing proof, audit fork, cross-protocol duplicate and incomplete audit pages stop admission',async t=>{
 for(const attack of ['missing-proof','fork','duplicate','page'])await t.test(attack,async st=>{
  const h=await initial(st),p=await h.apply(h.server.submit(amend(h.server.records('62')[0]),'operator')),count=h.server.bulkCount;
  let result;
  if(attack==='missing-proof'){unlinkSync(join(h.stateRoot,'native-history',`${p.operationKey}.json`));result=await h.preview(h.server.submit(creation()));assert.equal(result.reason,'lineage-local-proof-missing');}
  if(attack==='fork'){const receipts=h.server.records('63').filter(r=>r.entry_kind.value==='operation');h.server.mutate('63',receipts.at(-1).$id.value,r=>{r.generation.value=receipts[0].generation.value;});result=await h.preview(h.server.submit(creation()));assert.equal(result.reason,'audit-generation-fork');}
  if(attack==='duplicate'){const {operationKey}=await import('../tools/rfq-collaboration-v3/contract.mjs'),receipt=h.server.records('63').find(r=>r.entry_kind.value==='operation'&&r.record_key.value!==h.feedbackProof.operationKey);h.server.mutate('63',receipt.$id.value,r=>{r.record_key.value=operationKey(h.scope,'64',h.feedbackId);});result=await h.preview(h.feedbackId);assert.equal(result.reason,'cross-protocol-duplicate');}
  if(attack==='page'){const {createCollaborationRunner}=await import('../tools/rfq-collaboration-v3/runtime.mjs');const fetcher=async(u,o)=>{const res=await h.server.fetch(u,o),url=new URL(u);if(url.pathname==='/k/v1/records.json'&&url.searchParams.get('app')==='63'&&url.searchParams.get('query').startsWith('order by')){const body=await res.json();body.totalCount='101';return new Response(JSON.stringify(body));}return res;};h.runner=createCollaborationRunner({...h.newDependencies,fetch:fetcher});result=await h.preview(h.server.submit(creation()));assert.equal(result.reason,'incomplete-query-page');}
  assert.equal(result.kind,'refused');assert.equal(h.server.bulkCount,count);
 });
});
test('historical refusal still verifies after amendment and stale invalid authors cannot publish',async t=>{
 const h=harness(t),{createRfqRefusalRunner,refusalImplementationDigest}=await import('../tools/rfq-entry/refusal.mjs');await h.apply(h.server.submit(creation()));await h.apply(h.server.submit(dispatch(h.server.records('61')[0])));await h.apply(h.server.submit(feedback(h.server.records('62')[0]),'operator'));
 const invalid=creation();invalid.lines[0].quantity='0';const oldId=h.server.submit(invalid),oldRunner=createRfqRefusalRunner({...h.dependencies,implementationDigest:refusalImplementationDigest}),p=await oldRunner.preview(h.target,{...h.files,commandRecordId:oldId},h.output());assert.equal(p.kind,'previewed',JSON.stringify(p));assert.equal((await oldRunner.execute(h.target,p.run,p.previewSha256)).kind,'refusal-published');
 await h.activate();h.evolution.activation.legacy_refusals.push({run:p.run,preview_sha:digest(JSON.parse(readFileSync(join(p.run,'preview.json')))),verification_sha:digest(JSON.parse(readFileSync(join(p.run,'verification.json'))))});
 const old=h.server.records('62')[0];await h.apply(h.server.submit(amend(old),'operator'));const count=h.server.bulkCount;
 const history=await h.history(oldId);assert.equal(history.kind,'already-published',JSON.stringify(history));assert.equal(history.currentStateStatus,'changed');
 assert.equal((await h.preview(h.server.submit(amend(old),'requester'))).reason,'assigned-operator-required');assert.equal((await h.preview(h.server.submit({...amend(old),moq:'0'},'operator'))).reason,'quote-positive-moq-required');assert.equal(h.server.bulkCount,count);
});
test('amendment may correct an erroneous later feedback date back to dispatch date',async t=>{
 const h=harness(t);await h.apply(h.server.submit(creation()));await h.apply(h.server.submit(dispatch(h.server.records('61')[0])));await h.apply(h.server.submit({...feedback(h.server.records('62')[0]),feedback_date:'2026-11-20'},'operator'));await h.activate();await h.apply(h.server.submit(amend(h.server.records('62')[0]),'operator'));assert.equal(h.server.records('62')[0].feedback_date.value,'2026-11-15');
});
