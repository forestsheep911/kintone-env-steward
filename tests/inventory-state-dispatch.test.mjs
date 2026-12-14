import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import {decodeInventoryRecord,encodeInventoryFields} from '../tools/run-inventory-state-action.mjs';
import {inventoryApps} from '../tools/inventory-profile.mjs';

const blueprint=()=>JSON.parse(readFileSync(new URL('./fixtures/inventory/blueprint.synthetic.json',import.meta.url)));
const identity='11111111-1111-1111-1111-111111111111';
function native(role,bp=blueprint()){
 const definition=inventoryApps[role],result={$id:{value:'17'},$revision:{value:'3'}};
 const field=(spec,name)=>({type:spec.type,value:spec.type==='user'?(name==='maker'?[{code:'maker-code',name:'Maker'}]:[]):spec.type==='number'?'0':spec.type==='enum'?spec.values[0]:spec.format==='uuid'?identity:''});
 for(const[name,spec]of Object.entries(definition.root))result[bp.apps[role].fields[name].code]=field(spec,name);
 for(const[table,spec]of Object.entries(definition.tables)){
  const mapping=bp.apps[role].fields[table];
  result[mapping.code]={type:'SUBTABLE',value:[{id:'31',value:Object.fromEntries(Object.entries(spec.fields).map(([name,leaf])=>[mapping.fields[name].code,field(leaf,name)]))}]};
 }
 return result;
}

test('decoder maps actual prefixed child fields and keeps native row identity',()=>{
 const bp=blueprint(),value=native('purchase_orders',bp),before=structuredClone(value);
 value.po_lines.value[0].value.po_lines_ordered_qty.value='10.125';
 const result=decodeInventoryRecord('purchase_orders',value,bp);
 assert.equal(result.id,'17');assert.equal(result.revision,'3');assert.equal(result.fields.maker,'maker-code');assert.equal(result.fields.approved_by,null);
 assert.equal(result.fields.po_lines[0].id,'31');assert.equal(result.fields.po_lines[0].value.line_id,identity);assert.equal(result.fields.po_lines[0].value.ordered_qty,'10.125');
 assert(!Object.hasOwn(result.fields.po_lines[0].value,'po_lines_line_id'));
 before.po_lines.value[0].value.po_lines_ordered_qty.value='10.125';assert.deepEqual(value,before);
});

test('codec follows blueprint native codes instead of deriving prefixes',()=>{
 const bp=blueprint();
 for(const field of Object.values(bp.apps.purchase_orders.fields)){
  field.code='custom_'+field.code;
  if(field.fields)for(const child of Object.values(field.fields))child.code='child_'+child.code;
 }
 const result=decodeInventoryRecord('purchase_orders',native('purchase_orders',bp),bp);
 assert.equal(result.fields.po_lines[0].value.line_id,identity);
 assert.deepEqual(encodeInventoryFields('purchase_orders',{po_state:'pending',approved_by:'confirmer'},bp),{custom_po_state:{value:'pending'},custom_approved_by:{value:[{code:'confirmer'}]}});
});

test('state-only encoder does not include draft content or unrelated field changes',()=>{
 assert.deepEqual(encodeInventoryFields('purchase_orders',{po_state:'pending'},blueprint()),{po_state:{value:'pending'}});
});

test('encoder preserves existing native row IDs without using business UUID as native row ID',()=>{
 const logical={po_lines:[{id:'31',value:{line_id:identity,ordered_qty:'10.125'}}]},before=structuredClone(logical);
 assert.deepEqual(encodeInventoryFields('purchase_orders',logical,blueprint()),{po_lines:{value:[{id:'31',value:{po_lines_line_id:{value:identity},po_lines_ordered_qty:{value:'10.125'}}}]}});
 assert.deepEqual(logical,before);
 assert.deepEqual(encodeInventoryFields('purchase_orders',{po_lines:[{value:{line_id:identity}}]},blueprint()),{po_lines:{value:[{value:{po_lines_line_id:{value:identity}}}]}});
});

test('user codec refuses multiple users and preserves nullable single-user writes',()=>{
 const bp=blueprint(),value=native('purchase_orders',bp);value.maker.value.push({code:'other'});
 assert.throws(()=>decodeInventoryRecord('purchase_orders',value,bp),/native-user-multiple/);
 assert.deepEqual(encodeInventoryFields('purchase_orders',{approved_by:null},bp),{approved_by:{value:[]}});
});

test('decoder refuses missing root fields, missing tables and invalid scalar types',()=>{
 for(const change of [r=>{delete r.po_id;},r=>{delete r.po_lines;},r=>{r.po_no.value=123;}]){
  const bp=blueprint(),value=native('purchase_orders',bp);change(value);assert.throws(()=>decodeInventoryRecord('purchase_orders',value,bp),/native-field-missing|native-table-missing|native-field-type/);
 }
 const bp=blueprint(),value=native('purchase_orders',bp);delete value.po_lines.value[0].value.po_lines_line_id;assert.throws(()=>decodeInventoryRecord('purchase_orders',value,bp),/native-field-missing/);
});

test('encoder refuses unknown logical root or child fields',()=>{
 assert.throws(()=>encodeInventoryFields('purchase_orders',{actor:'forged'},blueprint()),/unknown-logical-field/);
 assert.throws(()=>encodeInventoryFields('purchase_orders',{po_lines:[{id:'31',value:{forged:'value'}}]},blueprint()),/unknown-logical-child/);
});

const schema=JSON.parse(readFileSync(new URL('../plugins/kintone-env-steward/skills/kintone-env-steward/references/inventory-state-execution.schema.json',import.meta.url)));
const ajv=new Ajv2020({strict:true}).addSchema(schema);
const validate=ajv.compile({$ref:schema.$id+'#/$defs/command'});
const command=()=>({schema_version:'0.1',action:'po.submit',source_record_id:'17',source_revision:'3'});

test('command accepts only explicit local submit and cancel actions',()=>{
 assert(validate(command()));assert(validate({...command(),action:'po.cancel',reason:'Operator cancelled'}));
 for(const action of ['po.publish','po.return','po.close','receipt.post','issue.reverse'])assert.equal(validate({...command(),action}),false);
});

test('command refuses actor, role, target, time and arbitrary write injection',()=>{
 for(const extra of [{actor:'other'},{roles:['purchase_confirmer']},{principal:{code:'other'}},{app:'1'},{origin:'https://other.cybozu.com'},{confirmedAt:'2026-11-15T00:00:00Z'},{fields:{po_state:'open'}}])assert.equal(validate({...command(),...extra}),false);
});

test('command refuses malformed record and revision identifiers',()=>{
 for(const field of ['source_record_id','source_revision'])for(const value of ['0','-1','1.1','1e2','01','',1,null])assert.equal(validate({...command(),[field]:value}),false);
});
