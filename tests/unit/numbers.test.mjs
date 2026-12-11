import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInput, format, compare, floorRatio, ratio4, toCanonical, fromCanonical } from '../../web/js/numbers.js';

const ok = (input, expected) => {
  const r = parseInput(input);
  assert.equal(r.ok, true, `${JSON.stringify(input)} → ${JSON.stringify(r)}`);
  assert.equal(r.value, expected, `${JSON.stringify(input)}`);
};
const bad = (input, error) => {
  const r = parseInput(input);
  assert.equal(r.ok, false, `${JSON.stringify(input)} should fail, got ${JSON.stringify(r)}`);
  if (error) assert.equal(r.error, error, JSON.stringify(input));
};

test('egész számok, ezres tagolással', () => {
  ok('828', '828');
  ok('  828 ', '828');
  ok('9 539 502', '9539502');
  ok('9 539 502', '9539502');
  ok('9.539.502', '9539502');
  ok('9,539,502', '9539502');
  ok("9'539'502", '9539502');
  ok('0828', '828');
  ok('1000', '1000');
});

test('tizedes törtek: vessző és pont', () => {
  ok('8848,86', '8848.86');
  ok('8848.86', '8848.86');
  ok('1.234,5', '1234.5');
  ok('1,234.5', '1234.5');
  ok('40 075,017', '40075.017');
  ok('0,5', '0.5');
  ok(',5', '0.5');
  ok('0.000001', '0.000001');
  ok('2,50', '2.5');
});

test('tudományos alak', () => {
  ok('4,3e19', '43000000000000000000');
  ok('4.3E19', '43000000000000000000');
  ok('5,9722e24', '5.9722e24');
  ok('1e-5', '0.00001');
  ok('1e-9', '1e-9');
  ok('4,3*10^19', '43000000000000000000');
  ok('4,3 x 10^19', '43000000000000000000');
  ok('4,3·10^19', '43000000000000000000');
  ok('4,3×10¹⁹', '43000000000000000000');
  ok('10^6', '1000000');
  ok('10^(6)', '1000000');
  ok('2,5·10⁻³', '0.0025');
});

test('pontosság: nagy egész számok nem kerekednek', () => {
  ok('43252003274489856000', '43252003274489856000');
  ok('43 252 003 274 489 856 000', '43252003274489856000');
  ok('9460730472580,8', '9460730472580.8');
  ok('123456789012345678901234567890', '1.2345678901234567890123456789e29');
});

test('magyar szavas szorzók', () => {
  ok('9,5 millió', '9500000');
  ok('2 milliárd', '2000000000');
  ok('3 mrd', '3000000000');
  ok('1 billió', '1000000000000');
  ok('4 ezer', '4000');
  ok('millió', '1000000');
  ok('5,9722 kvadrillió', '5.9722e24');
});

test('hibás bevitel', () => {
  bad('', 'E_EMPTY');
  bad('   ', 'E_EMPTY');
  bad(null, 'E_EMPTY');
  bad('abc', 'E_BAD_NUMBER');
  bad('828 m', 'E_BAD_NUMBER'); // mértékegység nem lehet szorzó!
  bad('5 km', 'E_BAD_NUMBER');
  bad('1,2,3', 'E_BAD_NUMBER');
  bad('1.23.4', 'E_BAD_NUMBER');
  bad('1.2,3.4', 'E_BAD_NUMBER');
  bad('0', 'E_NOT_POSITIVE');
  bad('-5', 'E_NOT_POSITIVE');
  bad('−5', 'E_NOT_POSITIVE');
  bad('0,000', 'E_NOT_POSITIVE');
  bad('1e200', 'E_OUT_OF_RANGE');
  bad('1e-200', 'E_OUT_OF_RANGE');
  bad('1e5000', 'E_OUT_OF_RANGE');
  bad('5e', 'E_BAD_NUMBER');
  bad('e5', 'E_BAD_NUMBER');
  bad('NaN', 'E_BAD_NUMBER');
  bad('Infinity', 'E_BAD_NUMBER');
  bad('1'.repeat(61), 'E_BAD_NUMBER');
});

test('határ: 1e100 még elfogadott, 1e-100 is', () => {
  assert.equal(parseInput('1e100').ok, true);
  assert.equal(parseInput('9,99e100').ok, true);
  assert.equal(parseInput('1e101').ok, false);
  assert.equal(parseInput('1e-100').ok, true);
  assert.equal(parseInput('1e-101').ok, false);
});

test('kanonikus alak oda-vissza', () => {
  for (const s of ['1', '0.5', '123.456', '1e-9', '5.9722e24', '43252003274489856000', '0.00001']) {
    assert.equal(toCanonical(fromCanonical(s)), s);
  }
  // A PostgreSQL numeric is ilyen alakban adja vissza:
  assert.equal(toCanonical(fromCanonical('5972200000000000000000000')), '5.9722e24');
});

test('összehasonlítás pontosan', () => {
  assert.equal(compare('43252003274489856000', '43252003274489856001'), -1);
  assert.equal(compare('43252003274489856000', '4.3252003274489856e19'), 0);
  assert.equal(compare('8848.86', '8848.860'), 0);
  assert.equal(compare('0.1', '0.09999999999999999999'), 1);
  assert.equal(compare('1e-9', '0.000000001'), 0);
});

test('floor(max/min) pontosan', () => {
  assert.equal(floorRatio('10', '5'), '2');
  assert.equal(floorRatio('10', '3'), '3');
  assert.equal(floorRatio('3', '1.0000000000000000000001'), '2');
  assert.equal(floorRatio('3', '3'), '1');
  assert.equal(floorRatio('0.3', '0.1'), '3'); // lebegőpontosan 2 lenne!
  assert.equal(floorRatio('1e30', '1'), '1000000000000000000000000000000');
});

test('megjelenítés magyar formátumban', () => {
  assert.equal(format('828'), '828');
  assert.equal(format('1538'), '1538');
  assert.equal(format('9539502'), '9 539 502');
  assert.equal(format('8848.86'), '8848,86');
  assert.equal(format('40075.017'), '40 075,017');
  assert.equal(format('43252003274489856000'), '4,3252003274489856·10¹⁹');
  assert.equal(format('5.9722e24'), '5,9722·10²⁴');
  assert.equal(format('0.0000001'), '1·10⁻⁷');
  assert.equal(format('0.5'), '0,5');
  assert.equal(format('43252003274489856000', { maxSig: 4 }), '4,325·10¹⁹');
  assert.equal(format('53248', { maxSig: 4 }), '53\u202f248', 'pontszám nem kerekedhet');
  assert.equal(format('99999999999999999999', { maxSig: 4 }), '1·10²⁰');
  assert.equal(format('999999999999999'), '999 999 999 999 999');
  assert.equal(format('1000000000000000'), '1·10¹⁵');
  assert.equal(format(''), '');
  assert.equal(format(null), '');
});

test('ratio4: max/min 4 tizedesjegyre lefelé vágva, pontosan', () => {
  assert.equal(ratio4('3', '1.0000000000000000000001'), '2.9999');
  assert.equal(ratio4('0.3', '0.1'), '3');
  assert.equal(ratio4('10', '3'), '3.3333');
  assert.equal(ratio4('1e30', '1'), '1000000000000000000000000000000');
  assert.equal(ratio4('1', '1'), '1');
  assert.equal(ratio4('4300', '1500'), '2.8666');
  assert.equal(ratio4('2', '3'), '0.6666');
  assert.equal(ratio4('1', '30000'), '0');
  assert.equal(ratio4('10', '4'), '2.5');
});
