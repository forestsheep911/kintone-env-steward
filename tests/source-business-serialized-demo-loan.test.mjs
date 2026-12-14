import test from 'node:test';
import assert from 'node:assert/strict';
import * as domain from '../tools/source-business/domains/serialized-demo-loan.mjs';
import { validateInput } from '../tools/source-business/model.mjs';
import { decisionFor } from '../tools/source-business/transaction.mjs';
import { Simulation, preparation, command, loanPayload, loanScenario, sharedBoundaryChecks } from './fixtures/source-domains-a.mjs';

test('loan closed input, native catalog, unique keys, append protection and ownership', () => { sharedBoundaryChecks('serialized_demo_loan'); });
test('loan plans prove external issue, entire return, deployment reborrow, historical replay and stale competition', () => {
  const sim = loanScenario(); assert.equal(sim.row('equipment', 'SYNTHETIC-E-A').state, 'deployed'); assert.equal(sim.row('equipment', 'SYNTHETIC-E-A').available_quantity, '0'); assert.equal(sim.row('loan', 'SYNTHETIC-L1').state, 'returned'); assert.equal(sim.row('loan', 'SYNTHETIC-L4').state, 'draft');
});
test('loan closed preparation cannot seed outcomes and duplicate serials fail before native write', () => {
  const payload = loanPayload(); payload.equipment[0].available_quantity = '0'; assert.throws(() => validateInput(preparation(domain, payload), domain.definition), { code: 'invalid-domain-payload' }); delete payload.equipment[0].available_quantity;
  payload.equipment[1].serial_number = payload.equipment[0].serial_number; validateInput(preparation(domain, payload), domain.definition); assert.throws(() => decisionFor(domain, preparation(domain, payload), new Simulation(domain).state), { code: 'duplicate-equipment-serial' });
  payload.equipment[1].serial_number = 'SYNTHETIC-SN-B'; payload.loans[0].items = Array.from({ length: 6 }, (_, i) => ({ line_key: `L${i}`, serial_number: 'SYNTHETIC-SN-A' })); assert.throws(() => validateInput(preparation(domain, payload), domain.definition), { code: 'invalid-domain-payload' });
});
test('loan exact case-sensitive serial resolution refuses unknown case and duplicate command devices', () => {
  const payload = loanPayload(); payload.loans[0].items[0].serial_number = 'synthetic-sn-a'; const sim = new Simulation(domain); sim.run('case-sensitive draft', preparation(domain, payload)); const row = sim.row('loan', 'SYNTHETIC-L1'), original = structuredClone(loanScenario().steps.find((s) => s.label === 'external-loan-binds-exact-equipment').input); original.payload.loan_input_digest = row.input_digest; original.payload.devices[0].serial_number = 'synthetic-sn-a'; sim.run('case mismatch', original, 'refused', 'unknown-equipment-serial');
  original.payload.devices.push(structuredClone(original.payload.devices[0])); sim.run('duplicate device lines', original, 'refused', 'duplicate-business-identity');
});
test('loan full bidirectional invariants reject independently altered custody or quantity', () => {
  const sim = loanScenario(), input = sim.steps.find((s) => s.label === 'competing-stale-second-preview').input; sim.state.roles.equipment[0].record.active_loan_key = 'SYNTHETIC-L1'; assert.equal(decisionFor(domain, input, sim.state).code, 'loan-active-binding-inconsistent');
});
test('loan refuses an active equipment return date after its current issue without overwriting history', () => {
  const program = loanScenario(), sim = new Simulation(domain);
  sim.run('drafts', program.steps[0].input);
  const issue = program.steps.find((step) => step.label === 'external-loan-binds-exact-equipment').input;
  const returned = program.steps.find((step) => step.label === 'return-restores-exactly-one').input;
  sim.run('issue', issue);
  const equipment = sim.state.roles.equipment.find((entry) => entry.record.record_key === 'SYNTHETIC-E-A');
  const app = domain.definition.apps.find((entry) => entry.id === 'equipment');
  for (const lastReturn of ['', '2026-11-14', '2026-11-15']) {
    const context = structuredClone(sim.state);
    context.roles.equipment[context.roles.equipment.findIndex((entry) => entry.id === equipment.id)] = sim.native(app, { ...equipment.record, last_return_date: lastReturn }, equipment);
    assert.equal(decisionFor(domain, returned, context).kind, 'planned');
  }
  const context = structuredClone(sim.state);
  context.roles.equipment[context.roles.equipment.findIndex((entry) => entry.id === equipment.id)] = sim.native(app, { ...equipment.record, last_return_date: '2026-11-16' }, equipment);
  const before = structuredClone(context), result = decisionFor(domain, returned, context);
  assert.equal(result.kind, 'refused'); assert.equal(result.code, 'equipment-active-inconsistent'); assert.deepEqual(result.changes, []); assert.deepEqual(context, before);
});
test('multi-device loan resolves exact serials independently of input and observed row order', () => {
  const payload = loanPayload(); payload.equipment.reverse(); payload.loans[0].items = [{ line_key: 'a', serial_number: 'SYNTHETIC-SN-A' }, { line_key: 'b', serial_number: 'SYNTHETIC-SN-B' }];
  const sim = new Simulation(domain); sim.run('two device drafts', preparation(domain, payload)); const row = sim.row('loan', 'SYNTHETIC-L1');
  const issue = command(domain, 'loan.issue', row.record_key, { loan_input_version: row.input_version, loan_input_digest: row.input_digest, lending_type: row.lending_type, issue_location: row.issue_location, issued_date: '2026-11-15', devices: [...payload.loans[0].items].reverse() }, 'SYNTHETIC-multi-issue'); sim.run('two-device issue', issue);
  const issued = sim.row('loan', row.record_key); assert.deepEqual(issued.items.map((r) => r.equipment_key), ['SYNTHETIC-E-A', 'SYNTHETIC-E-B']);
  const returned = command(domain, 'loan.return', row.record_key, { loan_input_version: row.input_version, loan_input_digest: row.input_digest, issued_date: issued.issued_date, returned_date: '2026-11-15', devices: [...issued.items].reverse() }, 'SYNTHETIC-multi-return'); sim.run('entire two-device return', returned);
  assert.ok(sim.state.roles.equipment.every((r) => r.record.state === 'available' && r.record.available_quantity === '1'));
});
