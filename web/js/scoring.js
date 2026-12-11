// Estimathon pontozás – referencia-implementáció (a hiteles számítás a szerveren,
// az adatbázisban fut; ezt a kliens előnézethez és a tesztek kereszt-ellenőrzéséhez használjuk).
//
// Szabály (estimathon.com): pontszám = (10 + Σ max/min, 4 tizedesjegyre lefelé vágva, a helyes intervallumokra) × 2^(N − helyesek)
// ahol N a kérdések száma; a megválaszolatlan kérdés hibásnak számít; kérdésenként az
// utolsó beadás érvényes. Kisebb pontszám a jobb.

import { compare, floorRatio, fromCanonical, ratio4, ratio4Scaled, scaled4ToCanonical } from './numbers.js';

/** Helyes-e az [lo, hi] intervallum (határokat beleértve). */
export function isCorrect(lo, hi, answer) {
  return compare(lo, answer) <= 0 && compare(answer, hi) <= 0;
}

/** Egy beadás érvényességének ellenőrzése; hibakódot ad vissza, vagy null-t. */
export function validateInterval(lo, hi) {
  for (const v of [lo, hi]) {
    let d;
    try {
      d = fromCanonical(v);
    } catch {
      return 'E_BAD_NUMBER';
    }
    if (d.neg || d.digits === '') return 'E_NOT_POSITIVE';
  }
  if (compare(lo, hi) > 0) return 'E_MIN_GT_MAX';
  return null;
}

export { floorRatio, ratio4 };

/**
 * submissions: [{ idx, lo, hi }] időrendben; answers: { [idx]: answer }; n: kérdések száma.
 * Visszaad: { score (szöveg), correct, answered, used }
 */
export function teamScore(submissions, answers, n) {
  const latest = new Map();
  for (const s of submissions) latest.set(s.idx, s);
  let sum = 0n;
  let correct = 0;
  for (const s of latest.values()) {
    if (isCorrect(s.lo, s.hi, answers[s.idx])) {
      correct += 1;
      sum += ratio4Scaled(s.hi, s.lo); // ×10^4-nel skálázva, így az összeg pontos
    }
  }
  const score = (10n * 10000n + sum) * (1n << BigInt(Math.max(n - correct, 0)));
  return { score: scaled4ToCanonical(score), correct, answered: latest.size, used: submissions.length };
}
