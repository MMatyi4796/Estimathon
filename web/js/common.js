import qrcode from '../vendor/qrcode.mjs';
import { t } from './i18n.js';

/** Kis DOM-segéd: el('div', {class: 'x', onclick: fn}, 'szöveg', gyerek…) */
export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else if (v === true) e.setAttribute(k, '');
    else e.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}

export const $ = (sel, root = document) => root.querySelector(sel);

export function params() {
  return new URLSearchParams(location.search);
}

export function gameCodeFromUrl() {
  return (params().get('g') || '').trim().toUpperCase();
}

/** Ugyanabban a mappában lévő oldal abszolút URL-je (GitHub Pages alútvonal alatt is működik). */
export function pageUrl(page, query = {}, hash = '') {
  const u = new URL(page, location.href);
  u.search = new URLSearchParams(query).toString();
  u.hash = hash;
  return u.toString();
}

// ---- szerveridő-szinkron és visszaszámlálás ----
let clockOffset = 0; // szerveridő − helyi idő (ms)
export function syncClock(serverNowIso, requestStartedAt) {
  const now = Date.now();
  const rtt = requestStartedAt ? now - requestStartedAt : 0;
  clockOffset = new Date(serverNowIso).getTime() + rtt / 2 - now;
}
export const serverNow = () => Date.now() + clockOffset;

export function remainingMs(endsAtIso) {
  if (!endsAtIso) return null;
  return Math.max(0, new Date(endsAtIso).getTime() - serverNow());
}

export function formatClock(ms) {
  if (ms === null) return '--:--';
  const total = Math.ceil(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Ismétlődő lekérdezés: fn() hívása `interval` ms-onként; hibánál visszalép,
 * a lap elrejtésekor lassít. Visszaad: { stop(), now() }.
 */
export function poll(fn, interval, onError) {
  let timer = null;
  let stopped = false;
  let failures = 0;
  const tick = async () => {
    if (stopped) return;
    try {
      await fn();
      failures = 0;
    } catch (e) {
      failures += 1;
      onError?.(e, failures);
    }
    if (stopped) return;
    const base = document.hidden ? Math.max(interval, 10000) : interval;
    timer = setTimeout(tick, Math.min(base * 2 ** Math.min(failures, 3), 30000));
  };
  tick();
  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
    now() {
      clearTimeout(timer);
      tick();
    },
  };
}

/** Az óra mutatása másodpercenként. */
export function startTicker(fn) {
  fn();
  return setInterval(fn, 250);
}

// ---- QR-kód ----
export function qrSvg(text, cellSize = 8) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const wrap = el('div', { class: 'qr', title: text });
  wrap.innerHTML = qr.createSvgTag({ cellSize, margin: 2, scalable: true });
  return wrap;
}

// ---- csapat-token tárolása (eszközönként, játékonként) ----
const TEAM_KEY = (code) => `estimathon.team.${code}`;
export function saveTeam(code, team) {
  localStorage.setItem(TEAM_KEY(code), JSON.stringify(team));
}
export function loadTeam(code) {
  try {
    return JSON.parse(localStorage.getItem(TEAM_KEY(code)) || 'null');
  } catch {
    return null;
  }
}
export function forgetTeam(code) {
  localStorage.removeItem(TEAM_KEY(code));
}

// ---- értesítés ----
export function toast(message, kind = 'info', ms = 4000) {
  let host = $('#toasts');
  if (!host) {
    host = el('div', { id: 'toasts', 'aria-live': 'polite' });
    document.body.append(host);
  }
  const n = el('div', { class: `toast toast-${kind}`, role: kind === 'error' ? 'alert' : 'status' }, message);
  host.append(n);
  setTimeout(() => n.remove(), ms);
}

export async function copyText(text, button) {
  try {
    await navigator.clipboard.writeText(text);
    if (button) {
      const old = button.textContent;
      button.textContent = t('common.copied');
      setTimeout(() => (button.textContent = old), 1500);
    }
  } catch {
    window.prompt('', text);
  }
}

/** Megerősítő párbeszéd saját modállal (a natív confirm mobilon és teszteknél is gond lehet). */
export function confirmDialog(message, okLabel, extra) {
  return new Promise((resolve) => {
    const dlg = el(
      'div',
      { class: 'modal-backdrop', role: 'dialog', 'aria-modal': 'true' },
      el(
        'div',
        { class: 'modal' },
        el('p', {}, message),
        extra ? el('p', { class: 'muted' }, extra) : null,
        el(
          'div',
          { class: 'row end' },
          el('button', { class: 'btn secondary', type: 'button', onclick: () => done(false) }, t('common.cancel')),
          el('button', { class: 'btn primary', type: 'button', 'data-testid': 'confirm-ok', onclick: () => done(true) }, okLabel),
        ),
      ),
    );
    function done(v) {
      dlg.remove();
      resolve(v);
    }
    document.body.append(dlg);
    dlg.querySelector('.btn.primary').focus();
  });
}

/** A mértékegység zárójelben a kérdés után – ha a kérdés szövege már tartalmazza, nem ismételjük. */
export function unitSuffix(q) {
  if (!q.unit || q.text.includes(`(${q.unit})`)) return null;
  return el('span', { class: 'unit' }, ` (${q.unit})`);
}
