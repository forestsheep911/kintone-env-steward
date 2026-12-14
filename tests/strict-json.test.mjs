import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseStrictJson } from '../tools/strict-json.mjs';

test('strict JSON preserves ordinary fractional parsing and exact large integers', () => {
  const result = parseStrictJson('{"values":[0.1,-0.1,1.25,1e-10,1e20,9007199254740992]}');
  assert.deepEqual(result, { value: { values: [0.1, -0.1, 1.25, 1e-10, 1e20, 9007199254740992] }, errors: [] });
});

test('strict JSON rejects integer rounding at nested numeric token offsets', () => {
  const source = '{"private-key":["private-value",20.0000000000000001]}';
  assert.deepEqual(parseStrictJson(Buffer.from(source)), {
    errors: [`Inexact integer JSON number at offset ${source.indexOf('20.000')}.`],
  });
});

test('strict JSON handles huge exponents without expanding decimal powers', () => {
  const exponent = '9'.repeat(10000);
  assert.deepEqual(parseStrictJson(`0e${exponent}`), { value: 0, errors: [] });
  assert.deepEqual(parseStrictJson(`1e-${exponent}`), { errors: ['Inexact integer JSON number at offset 0.'] });
  assert.deepEqual(parseStrictJson('1000000000000000100'), { errors: ['Inexact integer JSON number at offset 0.'] });
});
