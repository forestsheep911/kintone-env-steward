import test from 'node:test';
import assert from 'node:assert/strict';
import * as domain from '../tools/source-business/domains/controlled-document-release.mjs';
import { validateInput, catalogFor } from '../tools/source-business/model.mjs';
import { digest } from '../tools/source-business/pure.mjs';
import { command, harness, preparation } from './fixtures/source-domains-b.mjs';

function initial(count = 2) { const family_key = domain.familyKey('SYNTHETIC-D', '工程图'); return { families: [{ document_number: ' SYNTHETIC-D ', document_type: '工程图', title: 'SYNTHETIC document family' }], draft_versions: Array.from({ length: count }, (_, i) => ({ record_key: `SYNTHETIC-V${i}`, family_key, version_name: `SYNTHETIC version ${i}`, content_digest: digest(`SYNTHETIC content ${i}`) })) }; }
function release(h, version, predecessor = '') { const v = h.record('version', version), f = h.record('family', v.family_key); return command(domain, 'document.release', version, { family_key: v.family_key, version_key: version, document_number: f.document_number, document_type: f.document_type, version_name: v.version_name, content_digest: v.content_digest, expected_predecessor_key: predecessor }, `release-${version}`); }
function obsolete(h, version) { const v = h.record('version', version); return command(domain, 'document.obsolete', version, { family_key: v.family_key, version_key: version, content_digest: v.content_digest, release_index: Number(v.release_index), reason: 'SYNTHETIC superseded' }, `obsolete-${version}`); }

test('document actual decisions compile three apps and walk draft to release, obsolete and A without changing content', () => {
  const h = harness(domain), input = initial(); assert.equal(catalogFor(domain.definition).systems[0].apps.length, 3); h.prepare(input);
  const first = release(h, 'SYNTHETIC-V0'), identity = h.semantic(first); h.apply(first);
  assert.equal(h.record('version', 'SYNTHETIC-V0').version_label, '-'); h.assertRefused(release(h, 'SYNTHETIC-V1'), 'active-version-exists');
  h.apply(obsolete(h, 'SYNTHETIC-V0')); h.apply(release(h, 'SYNTHETIC-V1', 'SYNTHETIC-V0'));
  assert.equal(h.record('version', 'SYNTHETIC-V0').state, 'obsolete'); assert.equal(h.record('version', 'SYNTHETIC-V1').version_label, 'A'); assert.equal(h.record('family', input.draft_versions[0].family_key).active_version_key, 'SYNTHETIC-V1');
  assert.equal(h.record('version', 'SYNTHETIC-V0').content_digest, input.draft_versions[0].content_digest);
  assert.deepEqual(h.semantic(first), identity, 'historical input remains frozen after evolution'); h.assertRefused(first, 'version-not-draft');
  const conflict = structuredClone(first); conflict.payload.content_digest = digest('SYNTHETIC changed'); const changed = h.semantic(conflict); assert.equal(changed.operation_key, identity.operation_key); assert.notEqual(changed.semantic_sha, identity.semantic_sha);
});
test('Z is reached by 27 actual releases and obsoletes, then successor refuses without state changes', () => {
  const h = harness(domain), all = initial(28); h.prepare({ families: all.families, draft_versions: all.draft_versions.slice(0, 20) }); h.prepare({ families: [], draft_versions: all.draft_versions.slice(20) }, 'SYNTHETIC-rest');
  for (let index = 0; index <= 26; index++) { h.apply(release(h, `SYNTHETIC-V${index}`, index ? `SYNTHETIC-V${index - 1}` : '')); assert.equal(h.record('version', `SYNTHETIC-V${index}`).version_label, index ? String.fromCharCode(64 + index) : '-'); h.apply(obsolete(h, `SYNTHETIC-V${index}`)); }
  h.assertRefused(release(h, 'SYNTHETIC-V27', 'SYNTHETIC-V26'), 'version-exhausted'); assert.equal(h.record('version', 'SYNTHETIC-V27').state, 'draft');
});
test('document closed schema and current associations fail before effects', () => {
  const h = harness(domain); h.prepare(initial()); const good = release(h, 'SYNTHETIC-V0');
  const invalid = structuredClone(good); invalid.payload.content_digest = 'h1'; assert.throws(() => validateInput(invalid, domain.definition), { code: 'invalid-domain-payload' });
  const extra = initial(); extra.draft_versions[0].state = 'released'; assert.throws(() => validateInput(preparation(domain, extra), domain.definition), { code: 'invalid-domain-payload' });
  h.before.roles.family = []; h.assertRefused(good, 'missing-business-key');
  const h2 = harness(domain); h2.prepare(initial()); const drift = release(h2, 'SYNTHETIC-V0'); drift.payload.content_digest = digest('SYNTHETIC drift'); h2.assertRefused(drift, 'document-content-drift');
  const wrong = release(h2, 'SYNTHETIC-V0'); wrong.payload.expected_predecessor_key = 'missing'; h2.assertRefused(wrong, 'predecessor-mismatch');
  h2.apply(release(h2, 'SYNTHETIC-V0')); const tooEarly = obsolete(h2, 'SYNTHETIC-V0'); tooEarly.business_date = '2026-11-14'; h2.assertRefused(tooEarly, 'invalid-obsolete-date-or-reason');
});
