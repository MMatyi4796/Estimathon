// Pontos (lebegőpont nélküli) decimális számkezelés.
// A tippek és a helyes válaszok szövegként utaznak, így pl. a
// 43252003274489856000 sem kerekedik el. Ez a modul böngészőben és Node-ban is fut.

/**
 * Decimális szám belső alakja: value = (neg ? -1 : 1) * BigInt(digits) * 10^exp
 * digits: számjegyek vezető nullák nélkül ('' = nulla), a végéről a nullák az exp-be kerülnek.
 */
export function normalize(neg, digits, exp) {
  digits = digits.replace(/^0+/, '');
  if (digits === '') return { neg: false, digits: '', exp: 0 };
  const m = digits.match(/0+$/);
  if (m) {
    exp += m[0].length;
    digits = digits.slice(0, -m[0].length);
  }
  return { neg, digits, exp };
}

/** Kanonikus alak ("123.45e6" stílusú szöveg, ahogy a szerver is visszaadja) → belső alak. */
export function fromCanonical(str) {
  const s = String(str).trim();
  const m = s.match(/^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/);
  if (!m || (m[2] === '' && (m[3] === undefined || m[3] === ''))) {
    throw new Error('E_BAD_NUMBER');
  }
  const intPart = m[2] || '';
  const frac = m[3] || '';
  const e = m[4] ? parseInt(m[4], 10) : 0;
  return normalize(m[1] === '-', intPart + frac, e - frac.length);
}

/** Belső alak → kanonikus szöveg (a szerver számára). */
export function toCanonical(d) {
  if (d.digits === '') return '0';
  const sign = d.neg ? '-' : '';
  if (d.exp >= 0 && d.exp + d.digits.length <= 21) {
    return sign + d.digits + '0'.repeat(d.exp);
  }
  if (d.exp < 0 && -d.exp <= d.digits.length + 6) {
    const pointPos = d.digits.length + d.exp;
    if (pointPos > 0) return sign + d.digits.slice(0, pointPos) + '.' + d.digits.slice(pointPos);
    return sign + '0.' + '0'.repeat(-pointPos) + d.digits;
  }
  const mant = d.digits.length > 1 ? d.digits[0] + '.' + d.digits.slice(1) : d.digits;
  return sign + mant + 'e' + (d.exp + d.digits.length - 1);
}

const WORD_EXP = [
  // hosszú (magyar) skála
  [/^ezer$/, 3],
  [/^(millió|millio)$/, 6],
  [/^(milliárd|milliard|mrd)$/, 9],
  [/^(billió|billio)$/, 12],
  [/^(billiárd|billiard)$/, 15],
  [/^(trillió|trillio)$/, 18],
  [/^(trilliárd|trilliard)$/, 21],
  [/^(kvadrillió|kvadrillio)$/, 24],
];

const SUPERSCRIPT = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-', '⁺': '+' };

/** A mantissza részt (ezres tagolás, tizedesjel) értelmezi. */
function parseMantissa(raw) {
  let s = raw.replace(/[\s   _']/g, '');
  if (s === '') return null;
  let neg = false;
  if (s[0] === '-' || s[0] === '+' || s[0] === '−') {
    neg = s[0] !== '+';
    s = s.slice(1);
  }
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
  const dots = (s.match(/\./g) || []).length;
  const commas = (s.match(/,/g) || []).length;
  let intPart;
  let frac = '';
  if (dots && commas) {
    // A később előforduló jel a tizedesjel, a másik ezres elválasztó.
    const dec = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ',';
    const thou = dec === '.' ? ',' : '.';
    if ((s.match(dec === '.' ? /\./g : /,/g) || []).length > 1) return null;
    const [a, b] = s.split(dec);
    if (!validGrouping(a, thou)) return null;
    intPart = a.split(thou).join('');
    frac = b;
  } else if (dots + commas === 1) {
    const sep = dots ? '.' : ',';
    [intPart, frac] = s.split(sep);
  } else if (dots + commas > 1) {
    const sep = dots ? '.' : ',';
    if (!validGrouping(s, sep)) return null;
    intPart = s.split(sep).join('');
  } else {
    intPart = s;
  }
  if (!/^\d*$/.test(intPart) || !/^\d*$/.test(frac) || intPart + frac === '') return null;
  return normalize(neg, intPart + frac, -frac.length);
}

function validGrouping(s, sep) {
  const parts = s.split(sep);
  if (parts.length === 1) return true;
  if (!/^\d{1,3}$/.test(parts[0])) return false;
  return parts.slice(1).every((p) => /^\d{3}$/.test(p));
}

/**
 * Felhasználói bevitel értelmezése. Elfogadott alakok (példák):
 *   1234   1 234   1.234,5   1,5   1.5   4,3e19   4,3·10^19   4,3×10¹⁹   10^6   9,5 millió   2 milliárd
 * Visszaad: { ok: true, value: kanonikus szöveg } vagy { ok: false, error: 'E_...' }
 */
export function parseInput(input) {
  if (input === null || input === undefined) return { ok: false, error: 'E_EMPTY' };
  let s = String(input).trim().toLowerCase();
  if (s === '') return { ok: false, error: 'E_EMPTY' };
  if (s.length > 60) return { ok: false, error: 'E_BAD_NUMBER' };
  s = s.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+/g, (m) => '^' + [...m].map((c) => SUPERSCRIPT[c]).join(''));
  s = s.replace(/−/g, '-');

  let extraExp = 0;
  // szavas szorzó a végén (pl. "9,5 millió")
  const wordMatch = s.match(/^(.*?)[\s ]*([a-záéíóöőúüű]+)\.?$/);
  if (wordMatch && !/e$/.test(wordMatch[1]) && wordMatch[2] !== 'e') {
    const w = WORD_EXP.find(([re]) => re.test(wordMatch[2]));
    if (!w) return { ok: false, error: 'E_BAD_NUMBER' };
    extraExp += w[1];
    s = wordMatch[1].trim();
    if (s === '') s = '1';
  }

  let mantissa = s;
  let exp = 0;
  // 4,3e19 / 4,3E-5
  let m = s.match(/^(.*?)e([+-]?\d+)$/);
  if (m) {
    mantissa = m[1];
    exp = parseInt(m[2], 10);
  } else {
    // 4,3*10^19, 4,3x10^19, 4,3·10^19, 4,3×10^19, 10^19
    m = s.match(/^(?:(.*?)\s*[*x×·⋅]\s*)?10\s*\^\s*\(?\s*([+-]?\d+)\s*\)?$/);
    if (m) {
      mantissa = m[1] === undefined || m[1].trim() === '' ? '1' : m[1];
      exp = parseInt(m[2], 10);
    }
  }
  if (Math.abs(exp) > 1000) return { ok: false, error: 'E_OUT_OF_RANGE' };
  const d = parseMantissa(mantissa);
  if (!d) return { ok: false, error: 'E_BAD_NUMBER' };
  if (d.digits === '') return { ok: false, error: 'E_NOT_POSITIVE' };
  const v = normalize(d.neg, d.digits, d.exp + exp + extraExp);
  if (v.neg) return { ok: false, error: 'E_NOT_POSITIVE' };
  const mag = v.exp + v.digits.length; // 10^(mag-1) <= v < 10^mag
  if (mag > 101 || mag < -99) return { ok: false, error: 'E_OUT_OF_RANGE' };
  return { ok: true, value: toCanonical(v) };
}

/** a <=> b összehasonlítás (-1, 0, 1), kanonikus szövegekre. */
export function compare(a, b) {
  const x = typeof a === 'string' ? fromCanonical(a) : a;
  const y = typeof b === 'string' ? fromCanonical(b) : b;
  const e = Math.min(x.exp, y.exp);
  const bx = toBigInt(x, e);
  const by = toBigInt(y, e);
  return bx < by ? -1 : bx > by ? 1 : 0;
}

function toBigInt(d, e) {
  if (d.digits === '') return 0n;
  const v = BigInt(d.digits) * 10n ** BigInt(d.exp - e);
  return d.neg ? -v : v;
}

/** floor(hi / lo) pontosan, pozitív számokra; eredmény decimális szöveg. */
export function floorRatio(hi, lo) {
  const h = fromCanonical(hi);
  const l = fromCanonical(lo);
  if (l.digits === '') throw new Error('E_NOT_POSITIVE');
  const e = Math.min(h.exp, l.exp);
  return (toBigInt(h, e) / toBigInt(l, e)).toString();
}

/**
 * max/min 4 tizedesjegyre LEFELÉ vágva, pontosan, ×10^4-nel skálázott egészként:
 * floor(hi · 10^4 / lo). Ugyanezt számolja a szerver: div(hi * 10000, lo) / 10000.
 */
export function ratio4Scaled(hi, lo) {
  const h = fromCanonical(hi);
  const l = fromCanonical(lo);
  if (l.digits === '') throw new Error('E_NOT_POSITIVE');
  const e = Math.min(h.exp, l.exp);
  return (toBigInt(h, e) * 10000n) / toBigInt(l, e);
}

/** ×10^4-nel skálázott (nemnegatív) BigInt → kanonikus decimális szöveg, felesleges nullák nélkül. */
export function scaled4ToCanonical(v) {
  const s = v.toString().padStart(5, '0');
  const int = s.slice(0, -4);
  const frac = s.slice(-4).replace(/0+$/, '');
  return frac ? `${int}.${frac}` : int;
}

/** max/min 4 tizedesjegyre lefelé vágva, kanonikus decimális szövegként (pl. '2', '2.8666'). */
export function ratio4(hi, lo) {
  return scaled4ToCanonical(ratio4Scaled(hi, lo));
}

const SUP_DIGITS = '⁰¹²³⁴⁵⁶⁷⁸⁹';
function superscript(n) {
  return String(n).replace(/-/g, '⁻').replace(/\d/g, (c) => SUP_DIGITS[+c]);
}

/**
 * Megjelenítés (magyar alapértelmezés): 1 234 567,89 ; nagy/kicsi számnál 4,3·10¹⁹.
 * opts: { decimal: ',', group: ' ', sciAbove: 1e15 nagyságrend (kitevő), sciBelow: -6, maxSig }
 */
export function format(value, opts = {}) {
  const decimal = opts.decimal ?? ',';
  const group = opts.group ?? ' ';
  const sciAbove = opts.sciAbove ?? 15;
  const sciBelow = opts.sciBelow ?? -6;
  if (value === null || value === undefined || value === '') return '';
  let d;
  try {
    d = typeof value === 'string' ? fromCanonical(value) : fromCanonical(String(value));
  } catch {
    return String(value);
  }
  if (d.digits === '') return '0';
  const sign = d.neg ? '-' : '';
  let order = d.exp + d.digits.length - 1; // tudományos kitevő
  if (order >= sciAbove || order < sciBelow) {
    // maxSig csak tudományos alakban kerekít; a sima alak mindig pontos (pl. pontszám).
    if (opts.maxSig && d.digits.length > opts.maxSig) {
      d = roundSig(d, opts.maxSig);
      order = d.exp + d.digits.length - 1;
    }
    const mant = d.digits.length > 1 ? d.digits[0] + decimal + d.digits.slice(1) : d.digits;
    return `${sign}${mant}·10${superscript(order)}`;
  }
  let intPart;
  let frac = '';
  if (d.exp >= 0) {
    intPart = d.digits + '0'.repeat(d.exp);
  } else {
    const p = d.digits.length + d.exp;
    if (p > 0) {
      intPart = d.digits.slice(0, p);
      frac = d.digits.slice(p);
    } else {
      intPart = '0';
      frac = '0'.repeat(-p) + d.digits;
    }
  }
  const grouped = intPart.length > 4 ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, group) : intPart;
  return sign + grouped + (frac ? decimal + frac : '');
}

function roundSig(d, sig) {
  const keep = d.digits.slice(0, sig);
  const next = +d.digits[sig];
  let v = BigInt(keep);
  if (next >= 5) v += 1n;
  return normalize(d.neg, v.toString(), d.exp + d.digits.length - sig);
}
