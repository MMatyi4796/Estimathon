import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCorrect, teamScore, validateInterval } from '../../web/js/scoring.js';

const N = 13;
const answers = { 1: '828', 2: '43252003274489856000', 3: '3', 8: '8848.86' };

test('üres lap: 10 × 2^13', () => {
  assert.deepEqual(teamScore([], answers, N), { score: String(10 * 2 ** 13), correct: 0, answered: 0, used: 0 });
});

test('helyesség határokat beleértve', () => {
  assert.equal(isCorrect('828', '828', '828'), true);
  assert.equal(isCorrect('827.999', '828', '828'), true);
  assert.equal(isCorrect('828.0001', '900', '828'), false);
  assert.equal(isCorrect('43252003274489856000', '43252003274489856000', '43252003274489856000'), true);
  assert.equal(isCorrect('43252003274489856001', '5e19', '43252003274489856000'), false);
});

test('példa: egy helyes [800, 1000] → (10+1,25)·2^12', () => {
  const r = teamScore([{ idx: 1, lo: '800', hi: '1000' }], answers, N);
  assert.equal(r.score, '46080');
  assert.equal(r.correct, 1);
});

test('több helyes, hányadosok összege', () => {
  const subs = [
    { idx: 1, lo: '500', hi: '1600' }, // 3.2
    { idx: 3, lo: '1', hi: '5' }, // 5
    { idx: 8, lo: '8000', hi: '9000' }, // 1.125
  ];
  const r = teamScore(subs, answers, N);
  assert.equal(r.score, '19788.8'); // (10 + 3.2 + 5 + 1.125) · 2^10
  assert.equal(r.correct, 3);
  assert.equal(r.answered, 3);
  assert.equal(r.used, 3);
});

test('tizedes hányados: [1500;4300] → 2,8666, a pontszám pontos decimális', () => {
  const r = teamScore([{ idx: 3, lo: '1', hi: '3.3333333' }, { idx: 1, lo: '700', hi: '1500' }], answers, N);
  // 3.3333 + 2.1428 (2.14285..) → (10 + 5.4761) · 2^11
  assert.equal(r.score, '31695.0528');
  assert.equal(teamScore([{ idx: 1, lo: '1500', hi: '4300' }], { 1: '2000' }, 1).score, '12.8666');
});

test('hibás tipp nem ad hányadost, de lapot fogyaszt', () => {
  const r = teamScore([{ idx: 3, lo: '4', hi: '400' }], answers, N);
  assert.equal(r.score, String(10 * 2 ** 13));
  assert.equal(r.correct, 0);
  assert.equal(r.answered, 1);
  assert.equal(r.used, 1);
});

test('újraleadás felülírja az előzőt (rosszabbra is)', () => {
  const better = teamScore(
    [
      { idx: 3, lo: '1', hi: '100' },
      { idx: 3, lo: '3', hi: '3' },
    ],
    answers,
    N,
  );
  assert.equal(better.score, String(11 * 2 ** 12));
  assert.equal(better.used, 2);
  const worse = teamScore(
    [
      { idx: 3, lo: '3', hi: '3' },
      { idx: 3, lo: '4', hi: '5' },
    ],
    answers,
    N,
  );
  assert.equal(worse.score, String(10 * 2 ** 13));
});

test('mind a 13 helyes, pontos tipp → 10 + 13', () => {
  const ans = {};
  const subs = [];
  for (let i = 1; i <= 13; i++) {
    ans[i] = String(i * 7);
    subs.push({ idx: i, lo: ans[i], hi: ans[i] });
  }
  assert.equal(teamScore(subs, ans, 13).score, '23');
});

test('óriási hányados is pontos (BigInt)', () => {
  const r = teamScore([{ idx: 2, lo: '1', hi: '1e30' }], answers, N);
  assert.equal(r.score, ((10n + 10n ** 30n) * 2n ** 12n).toString());
  assert.equal(teamScore([{ idx: 3, lo: '1.0000000000000000000001', hi: '3' }], { 3: '2' }, 1).score, '12.9999');
});

test('intervallum-ellenőrzés', () => {
  assert.equal(validateInterval('1', '2'), null);
  assert.equal(validateInterval('2', '2'), null);
  assert.equal(validateInterval('3', '2'), 'E_MIN_GT_MAX');
  assert.equal(validateInterval('0', '2'), 'E_NOT_POSITIVE');
  assert.equal(validateInterval('-1', '2'), 'E_NOT_POSITIVE');
  assert.equal(validateInterval('x', '2'), 'E_BAD_NUMBER');
});
