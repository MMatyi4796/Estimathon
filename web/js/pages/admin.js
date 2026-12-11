// Szervezői felület: kérdéssor betöltése, játék létrehozása, indítás, lezárás, csapatok kezelése.
// A helyes válaszokat a kliens csak a feltöltés pillanatában látja (a szervező saját fájlja);
// a kérdéssort SZÖVEGKÉNT küldjük el, hogy a nagy számok pontosak maradjanak.
import { api } from '../api.js';
import { applyI18n, errorText, t } from '../i18n.js';
import { $, el, confirmDialog, copyText, formatClock, pageUrl, poll, remainingMs, startTicker, syncClock, toast } from '../common.js';
import { format } from '../numbers.js';
import { renderResultsPanel } from '../results.js';

applyI18n();
const KEY = 'estimathon.adminKey';
let adminKey = sessionStorage.getItem(KEY) || localStorage.getItem(KEY);
let current = null; // aktuális játék kódja
let game = null;
let gamePoller = null;
let resultsFor = null; // melyik játék eredménytáblája van már lekérve

window.addEventListener('hashchange', route);

init();
async function init() {
  if (adminKey) {
    try {
      await api.adminCheck(adminKey);
    } catch (e) {
      if (e.code === 'E_ADMIN') adminKey = null;
      else $('#login-error').textContent = errorText(e);
    }
  }
  route();
}

function show(id) {
  for (const s of ['login', 'home', 'game']) $('#' + s).classList.toggle('hidden', s !== id);
  $('#logout').classList.toggle('hidden', id === 'login');
}

function route() {
  gamePoller?.stop();
  gamePoller = null;
  if (!adminKey) return show('login');
  const m = /^#game=([A-Z0-9]+)$/.exec(location.hash);
  if (m) {
    current = m[1];
    show('game');
    gamePoller = poll(loadGame, 2000, (e) => ($('#game-error').textContent = errorText(e)));
  } else {
    current = null;
    show('home');
    loadBankStats();
    loadGames();
  }
}

// ---- belépés ----
$('#login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const key = $('#key').value.trim();
  $('#login-error').textContent = '';
  try {
    await api.adminCheck(key);
    adminKey = key;
    localStorage.setItem(KEY, key);
    $('#key').value = '';
    route();
  } catch (e) {
    $('#login-error').textContent = errorText(e);
  }
});
$('#logout').addEventListener('click', () => {
  localStorage.removeItem(KEY);
  sessionStorage.removeItem(KEY);
  adminKey = null;
  location.hash = '';
  route();
});

// ---- kérdéssor ----
$('#set-file').addEventListener('change', async (ev) => {
  const f = ev.target.files[0];
  if (!f) return;
  $('#set-text').value = await f.text();
  summarize();
});
$('#set-text').addEventListener('input', summarize);

function summarize() {
  const out = $('#set-summary');
  const text = $('#set-text').value.trim();
  out.className = 'muted small';
  if (!text) return (out.textContent = '');
  try {
    const js = JSON.parse(text);
    const qs = Array.isArray(js) ? js : js.questions;
    if (!Array.isArray(qs)) throw new Error();
    let s = t('admin.setSummary', { n: qs.length, id: js.set_id || '–' });
    if (qs.length !== 13) s += ' ' + t('admin.setWarnCount', { n: qs.length });
    out.textContent = s;
    if (!$('#title').value && js.set_id) $('#title').placeholder = js.set_id;
    if (js.rules?.time_limit_minutes && !$('#minutes').dataset.touched) $('#minutes').value = js.rules.time_limit_minutes;
  } catch {
    out.className = 'error';
    out.textContent = t('E_BAD_SET');
  }
}
$('#minutes').addEventListener('input', () => ($('#minutes').dataset.touched = '1'));

$('#create').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('#create-error').textContent = '';
  const text = $('#set-text').value.trim();
  if (!text) return ($('#create-error').textContent = t('E_BAD_SET'));
  $('#create-btn').disabled = true;
  try {
    const r = await api.adminCreate(adminKey, text, $('#title').value.trim(), parseInt($('#minutes').value, 10));
    $('#set-text').value = '';
    $('#set-file').value = '';
    $('#set-summary').textContent = '';
    location.hash = `game=${r.code}`;
  } catch (e) {
    $('#create-error').textContent = errorText(e);
  } finally {
    $('#create-btn').disabled = false;
  }
});

// ---- véletlen játék a kérdésbankból ----
async function loadBankStats() {
  const out = $('#bank-stats');
  try {
    const s = await api.adminBankStats(adminKey);
    out.className = 'muted small';
    out.textContent = t('admin.bankStats', s);
    const small = s.active < 13;
    $('#create-random').disabled = small;
    if (small) out.textContent += ' ' + t('admin.bankSmall');
  } catch (e) {
    out.className = 'error';
    out.textContent = errorText(e);
  }
}

$('#create-random').addEventListener('click', async () => {
  $('#create-error').textContent = '';
  $('#create-random').disabled = true;
  try {
    const r = await api.adminCreateRandom(adminKey, $('#title').value.trim(), parseInt($('#minutes').value, 10));
    location.hash = `game=${r.code}`;
  } catch (e) {
    $('#create-error').textContent = errorText(e);
    loadBankStats();
  } finally {
    $('#create-random').disabled = false;
  }
});

async function loadGames() {
  const list = $('#games');
  try {
    const games = await api.adminList(adminKey);
    list.replaceChildren(
      ...(games.length
        ? games.map((g) =>
            el('li', {},
              el('div', {},
                el('strong', {}, g.code), ' · ', g.title,
                el('div', { class: 'muted small' }, `${t('status.' + g.status)} · ${g.teams} ${t('common.team').toLowerCase()} · ${new Date(g.created_at).toLocaleString()}`),
              ),
              el('a', { class: 'btn small', href: `#game=${g.code}` }, t('admin.open')),
            ),
          )
        : [el('li', { class: 'muted' }, t('admin.noGames'))]),
    );
  } catch (e) {
    list.replaceChildren(el('li', { class: 'error' }, errorText(e)));
  }
}

// ---- egy játék ----
$('#back').addEventListener('click', (e) => {
  e.preventDefault();
  location.hash = '';
});

async function loadGame() {
  const started = Date.now();
  const g = await api.getGame(current);
  syncClock(g.server_now, started);
  game = g;
  $('#game-error').textContent = '';
  renderGame();
}

startTicker(() => {
  if (!game || !current) return;
  if (game.status === 'running') $('#g-clock').textContent = `${t('common.timeLeft')}: ${formatClock(remainingMs(game.ends_at))}`;
  else if (game.status === 'lobby') $('#g-clock').textContent = `${t('admin.minutes')}: ${game.duration_seconds / 60}`;
  else $('#g-clock').textContent = '';
});

function linkRow(label, url, testid) {
  const copy = el('button', { class: 'btn small', type: 'button' }, t('common.copy'));
  copy.addEventListener('click', () => copyText(url, copy));
  return el('div', { class: 'link-row' },
    el('div', {}, el('div', {}, label), el('code', { 'data-testid': testid }, url)),
    copy,
    el('a', { class: 'btn small', href: url, target: '_blank', rel: 'noopener' }, '↗'),
  );
}

function renderGame() {
  $('#g-title').textContent = game.title;
  $('#g-code').textContent = game.code;
  $('#g-status').textContent = t('status.' + game.status);
  $('#start').classList.toggle('hidden', game.status !== 'lobby');
  $('#finish').classList.toggle('hidden', game.status !== 'running');
  if (!$('#links').dataset.code || $('#links').dataset.code !== game.code) {
    $('#links').dataset.code = game.code;
    $('#links').replaceChildren(
      linkRow(t('admin.linkBoard'), pageUrl('board.html', { g: game.code }), 'link-board'),
      linkRow(t('admin.linkJoin'), pageUrl('index.html', { g: game.code }), 'link-join'),
      linkRow(t('admin.linkQuestions'), pageUrl('questions.html', { g: game.code }), 'link-questions'),
    );
  }
  loadResults();
  $('#teams-title').textContent = t('board.teams', { n: game.teams.length, max: game.max_teams });
  $('#teams').replaceChildren(
    ...game.teams.map((tm) =>
      el('tr', {},
        el('td', {}, tm.name),
        el('td', { class: 'num' }, game.status === 'lobby' ? '' : `${tm.correct}/${game.question_count} · ${tm.used}/${game.slips} · ${format(tm.score, { maxSig: 5 })}`),
        el('td', { class: 'num' }, game.status === 'lobby'
          ? el('button', { class: 'btn danger small', type: 'button', onclick: () => removeTeam(tm) }, t('admin.remove'))
          : ''),
      ),
    ),
  );
}

// Eredménytábla a játék végén: játékonként egyszer kérjük le (nem a 2 mp-es lekérdezéssel).
async function loadResults() {
  const panel = $('#results-panel');
  const finished = game.status === 'finished';
  panel.classList.toggle('hidden', !finished);
  if (!finished || resultsFor === game.code) return;
  resultsFor = game.code;
  try {
    const data = await api.getResults(game.code);
    $('#results').replaceChildren(renderResultsPanel(data));
  } catch (e) {
    resultsFor = null; // legközelebb újra próbáljuk
    $('#results').replaceChildren(el('p', { class: 'error' }, errorText(e)));
  }
}

async function removeTeam(tm) {
  if (!(await confirmDialog(t('admin.removeConfirm', { name: tm.name }), t('admin.remove')))) return;
  try {
    game = await api.adminRemoveTeam(adminKey, current, tm.id);
    renderGame();
  } catch (e) {
    toast(errorText(e), 'error');
  }
}

$('#start').addEventListener('click', async () => {
  if (!(await confirmDialog(t('admin.startConfirm', { min: game.duration_seconds / 60 }), t('admin.start')))) return;
  try {
    const started = Date.now();
    game = await api.adminStart(adminKey, current);
    syncClock(game.server_now, started);
    renderGame();
  } catch (e) {
    $('#game-error').textContent = errorText(e);
  }
});

$('#finish').addEventListener('click', async () => {
  if (!(await confirmDialog(t('admin.finishConfirm'), t('admin.finish')))) return;
  try {
    game = await api.adminFinish(adminKey, current);
    renderGame();
  } catch (e) {
    $('#game-error').textContent = errorText(e);
  }
});

$('#delete').addEventListener('click', async () => {
  if (!(await confirmDialog(t('admin.deleteConfirm', { code: current }), t('admin.delete')))) return;
  try {
    await api.adminDelete(adminKey, current);
    location.hash = '';
  } catch (e) {
    $('#game-error').textContent = errorText(e);
  }
});
