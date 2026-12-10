// Egyszerű fordítási réteg. Nyelv: ?lang=xx vagy localStorage, alapértelmezés magyar.
import hu from './lang/hu.js';

const LANGS = { hu };
const DEFAULT = 'hu';

function pickLang() {
  try {
    const q = new URLSearchParams(location.search).get('lang');
    if (q && LANGS[q]) {
      localStorage.setItem('estimathon.lang', q);
      return q;
    }
    const s = localStorage.getItem('estimathon.lang');
    if (s && LANGS[s]) return s;
  } catch {
    /* pl. Node-ban nincs location */
  }
  return DEFAULT;
}

export const lang = pickLang();
const dict = LANGS[lang];

export function t(key, params = {}) {
  let s = dict[key] ?? LANGS[DEFAULT][key] ?? key;
  for (const [k, v] of Object.entries(params)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

/** data-i18n attribútumú elemek szövegének kitöltése. */
export function applyI18n(root = document) {
  document.documentElement.lang = lang;
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) el.placeholder = t(el.dataset.i18nPlaceholder);
}

/** Hibából felhasználói üzenet. */
export function errorText(err, params = {}) {
  const code = err?.code || err?.message || 'E_UNKNOWN';
  if (/^E_[A-Z_]+$/.test(code) && (dict[code] || LANGS[DEFAULT][code])) return t(code, params);
  return t('E_UNKNOWN', { msg: err?.message || String(err) });
}
