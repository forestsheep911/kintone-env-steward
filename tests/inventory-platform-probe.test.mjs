import test from 'node:test';
import assert from 'node:assert/strict';
import {syntheticProbeRecords,validateProbeRecords,failingBulk,runPrimitiveChecks} from '../tools/probe-inventory-platform.mjs';

const ids = ['00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000004'];
const records = () => syntheticProbeRecords('a123456789ab','synthetic.maker',ids);
const bindings = () => [{app:'3',id:'101'},{app:'3',id:'102'},{app:'4',id:'201'}];
function fixture(options={}) {
  const initial = records();
  const state = new Map(bindings().map((b,i)=>[b.app+':'+b.id,{id:b.id,revision:options.initialRevision || '1',record:structuredClone(initial[i].record)}]));
  if(options.identityDrift) state.get('3:101').record.product_code.value='unexpected-code';
  const requests=[];
  let active=0,maximum=0,failedBulks=0;
  const failure=status=>{ const error=Error('synthetic failure'); if(status) error.status=status; return error; };
  const apply=(store,payload)=>{
    const record=store.get(payload.app+':'+payload.id);
    assert(record,'Only newly created bindings may be mutated.');
    if(record.revision!==payload.revision) throw failure(409);
    record.record={...record.record,...structuredClone(payload.record)};
    record.revision=String(Number(record.revision)+1);
  };
  const request=async(method,path,body)=>{
    active++;maximum=Math.max(maximum,active);
    requests.push({method,path,body:structuredClone(body)});
    await Promise.resolve();
    try {
      if(method==='GET'&&path==='/k/v1/record.json') {
        const r=state.get(body.app+':'+body.id);assert(r);
        return {record:{...structuredClone(r.record),$id:{value:r.id},$revision:{value:r.revision}}};
      }
      if(method==='GET'&&path==='/k/v1/records.json') {
        const r=state.get('3:101');
        return {records:Array.from({length:options.duplicateQueryCount??1},()=>({...structuredClone(r.record),$id:{value:r.id},$revision:{value:r.revision}}))};
      }
      if(method==='POST'&&path==='/k/v1/bulkRequest.json') {
        const bad=body.requests.some(r=>r.method==='POST');
        if(bad) {
          failedBulks++;
          if(options.acceptFailedBulk) return {results:[]};
          if(options.partialCommit) {
            const first=body.requests.find(r=>r.method==='PUT');
            apply(state,first.payload);
          }
          throw failure(Object.hasOwn(options,'failedBulkStatus')?options.failedBulkStatus:400);
        }
        if(!options.noSuccessfulPersistence) {
          const copy=structuredClone(state);
          for(const r of body.requests) apply(copy,r.payload);
          state.clear();for(const [key,value] of copy)state.set(key,value);
        }
        return {results:body.requests.map(r=>({revision:state.get(r.payload.app+':'+r.payload.id).revision}))};
      }
      if(method==='POST'&&path==='/k/v1/record.json') throw failure(options.uniqueStatus??400);
      if(method==='PUT'&&path==='/k/v1/record.json') {
        if(options.acceptStale&&body.record.note.value==='same-revision-second') {
          const r=state.get(body.app+':'+body.id);r.record.note=structuredClone(body.record.note);r.revision=String(Number(r.revision)+1);return {revision:r.revision};
        }
        apply(state,body);return {revision:state.get(body.app+':'+body.id).revision};
      }
      assert.fail('Unexpected endpoint '+method+' '+path);
    } finally { active--; }
  };
  return {request,requests,state,get maximum(){return maximum;},get failedBulks(){return failedBulks;}};
}

test('synthetic probe scope is two marked products and one native-field draft PO',()=>{
  const r=records();assert.deepEqual(r.map(x=>x.app),['3','3','4']);
  assert.match(r[0].record.product_code.value,/^ST-PRIMITIVE-/);
  assert.equal(r[2].record.po_state.value,'draft');
  assert.equal(r[2].record.po_lines.value[0].value.po_lines_line_id.value,ids[3]);
  assert.equal(r[2].record.maker.value[0].code,'synthetic.maker');
});
test('bad marker, missing maker, duplicate identities and incomplete identities are refused',()=>{
  for(const args of [['bad','maker',ids],['a123456789ab','',ids],['a123456789ab','maker',[ids[0],ids[0],ids[2],ids[3]]],['a123456789ab','maker',ids.slice(0,3)]]) assert.throws(()=>syntheticProbeRecords(...args),/probe-input-invalid/);
});
test('failure positions preserve both fresh IDs and revision conditions',()=>{
  const b=[{app:'3',id:'101',revision:'2'},{app:'4',id:'201',revision:'2'}];
  for(const position of [0,1,2]) {
    const body=failingBulk(position,b,records()[0]);
    assert.equal(body.requests[position].method,'POST');
    assert.deepEqual(body.requests.filter(x=>x.method==='PUT').map(x=>[x.payload.app,x.payload.id,x.payload.revision]),[['3','101','2'],['4','201','2']]);
  }
  assert.throws(()=>failingBulk(3,b,records()[0]),/probe-binding-invalid/);
  assert.throws(()=>failingBulk(0,[b[1],b[0]],records()[0]),/probe-binding-invalid/);
});
test('complete experiment observes all six checks and never overlaps requests or writes existing IDs',async()=>{
  const f=fixture(),evidence=[];
  await runPrimitiveChecks(f.request,records(),bindings(),evidence);
  assert.deepEqual(evidence.map(x=>x.test),['cross-app-success','rollback-first','rollback-middle','rollback-last','unique-text-reject','same-read-revision-conflict']);
  assert.equal(f.maximum,1);assert.equal(f.failedBulks,3);
  assert.equal(f.state.get('3:101').revision,'3');assert.equal(f.state.get('4:201').revision,'2');
  for(const r of f.requests) {
    if(r.method==='PUT')assert.equal(r.body.id,'101');
    for(const child of r.body.requests||[])if(child.method==='PUT')assert(['101','201'].includes(child.payload.id));
  }
});
for(const status of [429,500,502,undefined])test('uncertain or limited failed bulk stops without retry for '+String(status),async()=>{
  const f=fixture({failedBulkStatus:status}),evidence=[];
  await assert.rejects(runPrimitiveChecks(f.request,records(),bindings(),evidence),/probe-unexpected-failure/);
  assert.equal(f.failedBulks,1);assert.deepEqual(evidence.map(x=>x.test),['cross-app-success']);
  assert.equal(f.requests.filter(x=>x.method==='POST'&&x.path==='/k/v1/bulkRequest.json').length,2);
  assert.equal(f.requests.filter(x=>x.method==='PUT').length,0);
});
test('a partially committed failing bulk is detected rather than called rollback success',async()=>{
  const f=fixture({partialCommit:true}),evidence=[];
  await assert.rejects(runPrimitiveChecks(f.request,records(),bindings(),evidence),/probe-partial-write-detected/);
  assert.equal(evidence.length,1);
});
test('accepting a supposed failing bulk is not counted as a pass',async()=>{
  const f=fixture({acceptFailedBulk:true});await assert.rejects(runPrimitiveChecks(f.request,records(),bindings(),[]),/probe-expected-rejection-not-observed/);
});
test('a successful response without persistent changes is rejected',async()=>{
  const f=fixture({noSuccessfulPersistence:true});await assert.rejects(runPrimitiveChecks(f.request,records(),bindings(),[]),/probe-success-not-persisted/);
});
test('wrong initial revisions prevent the first write',async()=>{
  const f=fixture({initialRevision:'2'});await assert.rejects(runPrimitiveChecks(f.request,records(),bindings(),[]),/probe-initial-revision-mismatch/);
  assert(f.requests.every(x=>x.method==='GET'));
});
test('unique lookup must prove one matching newly created record',async()=>{
  const f=fixture({duplicateQueryCount:2});await assert.rejects(runPrimitiveChecks(f.request,records(),bindings(),[]),/probe-duplicate-persisted/);
});
test('allowing stale revision overwrite fails the experiment',async()=>{
  const f=fixture({acceptStale:true});await assert.rejects(runPrimitiveChecks(f.request,records(),bindings(),[]),/probe-stale-revision-accepted/);
});


test('record gate accepts only the exact generated marker fields and App ordering',()=>{
  assert.equal(validateProbeRecords(records()),true);
  for(const mutate of [r=>r.reverse(),r=>{r[2].record.po_state.value='open';},r=>{r[0].app='4';},r=>{r[0].record.extra={value:'unexpected'};},r=>{r[2].record.po_lines.value.push(structuredClone(r[2].record.po_lines.value[0]));},r=>{r[0].record.product_id.value='not-a-uuid';},r=>{r[1].record.product_code.value='unmarked';}]) {
    const r=records();mutate(r);assert.equal(validateProbeRecords(r),false);
  }
  assert.equal(validateProbeRecords(null),false);
});
test('malformed UUIDs are refused before a preview can be constructed',()=>{
  for(const id of ['not-a-uuid','00000000-0000-0000-0000-00000000000Z','00000000-0000-0000-0000-00000000000A'])assert.throws(()=>syntheticProbeRecords('a123456789ab','maker',[id,...ids.slice(1)]),/probe-input-invalid/);
});
test('old sample IDs, swapped App bindings and duplicate bindings refuse before any request',async()=>{
  for(const mutate of [b=>{b[0].id='1';},b=>{b[2].app='3';},b=>{b[1].id=b[0].id;},b=>{b[0].id='0';}]) {
    const f=fixture(),b=bindings();mutate(b);
    await assert.rejects(runPrimitiveChecks(f.request,records(),b,[]),/probe-binding-invalid/);
    assert.equal(f.requests.length,0);
  }
});
test('returned bindings must read back the new records identities before any mutation',async()=>{
  const f=fixture({identityDrift:true});
  await assert.rejects(runPrimitiveChecks(f.request,records(),bindings(),[]),/probe-record-identity-mismatch/);
  assert(f.requests.every(r=>r.method==='GET'));
});
