// Kivetítő: regisztrációs QR a kezdés előtt, élő ranglista játék közben,
// végeredmény és megoldások felfedése a végén. Tippeket nem mutat.
import { api } from '../api.js';
import { applyI18n, errorText, t } from '../i18n.js';
import { $, el, formatClock, gameCodeFromUrl, pageUrl, poll, qrSvg, remainingMs, startTicker, syncClock } from '../common.js';
import { format } from '../numbers.js';
import { renderResultsPanel } from '../results.js';

applyI18n();
const code = gameCodeFromUrl();
let game = null;
let reveal = null; // null = ranglista; szám = éppen felfedett kérdés indexe (0-tól)
let wasRunning = false;
let resultsMode = false; // az eredménytábla látszik-e (csak a játék vége után)
let results = null; // a get_results válasza; egyszer töltjük le, nem a 2 mp-es lekérdezéssel

const poller = poll(
  async () => {
    const started = Date.now();
    const g = await api.getGame(code);
    syncClock(g.server_now, started);
    game = g;
    $('#error').textContent = '';
    $('#title').textContent = g.title;
    document.title = `${g.title} – Estimathon`;
    render();
  },
  2000,
  (e) => {
    $('#error').textContent = errorText(e);
  },
);

startTicker(() => {
  if (!game) return;
  const ms = game.status === 'running' ? remainingMs(game.ends_at) : game.status === 'finished' ? 0 : null;
  $('#clock').textContent = game.status === 'lobby' ? formatClock(game.duration_seconds * 1000) : formatClock(ms);
  $('#clock').classList.toggle('low', ms !== null && ms < 60000 && game.status === 'running');
  if (game.status === 'running' && ms === 0 && wasRunning) {
    wasRunning = false;
    setTimeout(() => poller.now(), 800);
  }
  if (game.status === 'running' && ms > 0) wasRunning = true;
});

function leaderboard() {
  return el('table', { 'data-testid': 'leaderboard' },
    el('thead', {}, el('tr', {},
      el('th', { class: 'num' }, t('common.rank')),
      el('th', {}, t('common.team')),
      el('th', { class: 'num' }, t('common.correct')),
      el('th', { class: 'num' }, t('board.answered')),
      el('th', { class: 'num' }, t('common.slips')),
      el('th', { class: 'num' }, t('common.score')),
    )),
    el('tbody', {}, ...game.teams.map((r) =>
      el('tr', { class: r.rank === 1 ? 'rank-1' : '' },
        el('td', { class: 'num' }, r.rank),
        el('td', {}, r.name),
        el('td', { class: 'num' }, `${r.correct}/${game.question_count}`),
        el('td', { class: 'num' }, r.answered),
        el('td', { class: 'num' }, `${r.used}/${game.slips}`),
        el('td', { class: 'num', 'data-testid': 'board-score' }, format(r.score, { maxSig: 5 })),
      ),
    )),
  );
}

function render() {
  const view = $('#view');
  if (game.status === 'lobby') {
    const joinUrl = pageUrl('index.html', { g: game.code });
    const qr = qrSvg(joinUrl, 10);
    qr.dataset.testid = 'join-qr';
    view.replaceChildren(
      el('section', { class: 'lobby' },
        qr,
        el('div', {},
          el('h2', { style: 'font-size:2em' }, t('board.joinTitle')),
          el('div', { class: 'big-code', 'data-testid': 'big-code' }, game.code),
          el('p', { class: 'muted' }, joinUrl),
          el('h2', {}, t('board.teams', { n: game.teams.length, max: game.max_teams })),
          game.teams.length
            ? el('div', { class: 'team-chips', 'data-testid': 'lobby-teams' }, ...game.teams.map((x) => el('span', { class: 'chip' }, x.name)))
            : el('p', { class: 'muted' }, t('board.noTeams')),
        ),
      ),
    );
    return;
  }
  if (game.status === 'running') {
    // A két QR-kódot csak egyszer építjük fel, a lekérdezések nem írják újra.
    if (!view.querySelector('[data-testid="questions-qr"]')) {
      const side = (title, hint, url, testid) => {
        const qr = qrSvg(url, 8);
        qr.dataset.testid = testid;
        return el('div', { class: 'qr-block' },
          el('h2', {}, title), qr, ...(hint ? [el('p', { class: 'muted small' }, hint)] : []));
      };
      view.replaceChildren(
        el('section', { class: 'board-main' },
          el('div', { id: 'lb' }),
          el('aside', { class: 'board-side' },
            side(t('board.teamQr'), t('board.teamQrHint'), pageUrl('team.html', { g: game.code }), 'team-qr'),
            side(t('board.questionsQr'), '', pageUrl('questions.html', { g: game.code }), 'questions-qr'),
          ),
        ),
      );
    }
    $('#lb').replaceChildren(leaderboard());
    return;
  }
  // vége
  if (resultsMode) {
    // A tábla felépítése után a lekérdezések nem írják újra (ne villogjon, ne görgessen vissza).
    if (view.dataset.mode === 'results' && view.dataset.loaded === (results ? '1' : '0')) return;
    view.dataset.mode = 'results';
    view.dataset.loaded = results ? '1' : '0';
    view.replaceChildren(
      el('section', { class: 'wrap', style: 'max-width:none' },
        el('div', { class: 'row between' },
          el('h2', { style: 'font-size:2em' }, t('board.results')),
          el('button', { class: 'btn', type: 'button', 'data-testid': 'results-back', onclick: closeResults }, t('board.back')),
        ),
        results ? renderResultsPanel(results) : el('p', { class: 'muted' }, t('results.loading')),
      ),
    );
    return;
  }
  if (reveal === null) {
    if (view.dataset.mode !== 'final') {
      view.dataset.mode = 'final';
    }
    view.replaceChildren(
      el('section', { class: 'wrap wide' },
        el('h2', { style: 'font-size:2em', 'data-testid': 'final-title' }, t('board.final')),
        leaderboard(),
        el('p', { class: 'row' },
          game.questions?.length
            ? el('button', { class: 'btn primary', type: 'button', 'data-testid': 'reveal-start', onclick: () => setReveal(0) }, t('board.reveal'))
            : null,
          el('button', { class: 'btn primary', type: 'button', 'data-testid': 'results-open', onclick: openResults }, t('board.results')),
        ),
      ),
    );
  } else {
    view.dataset.mode = 'reveal';
    const q = game.questions[reveal];
    view.replaceChildren(
      el('section', { class: 'reveal', 'data-testid': 'reveal' },
        el('div', { class: 'muted' }, `${t('common.question', { n: q.idx })} / ${game.questions.length}${q.topic ? ' · ' + q.topic : ''}`),
        el('div', { class: 'text' }, q.text),
        el('div', { class: 'answer', 'data-testid': 'reveal-answer' }, `${format(q.answer)}${q.unit ? ' ' + q.unit : ''}`),
        el('p', { class: 'muted' }, t('board.correctTeams', { n: q.correct_teams ?? 0 })),
        el('div', { class: 'row', style: 'justify-content:center' },
          el('button', { class: 'btn', type: 'button', onclick: () => setReveal(reveal > 0 ? reveal - 1 : null) }, t('board.prev')),
          el('button', { class: 'btn primary', type: 'button', 'data-testid': 'reveal-next', onclick: () => setReveal(reveal + 1 < game.questions.length ? reveal + 1 : null) },
            reveal + 1 < game.questions.length ? t('board.next') : t('board.final')),
        ),
      ),
    );
  }
}

async function openResults() {
  resultsMode = true;
  results = null; // újranyitáskor friss adat
  render();
  try {
    results = await api.getResults(code);
    $('#error').textContent = '';
  } catch (e) {
    $('#error').textContent = errorText(e);
    resultsMode = false;
  }
  render();
}

function closeResults() {
  resultsMode = false;
  render();
}

function setReveal(v) {
  reveal = v;
  render();
}

document.addEventListener('keydown', (e) => {
  if (!game || game.status !== 'finished' || reveal === null) return;
  if (e.key === 'ArrowRight' || e.key === ' ') setReveal(reveal + 1 < game.questions.length ? reveal + 1 : null);
  if (e.key === 'ArrowLeft') setReveal(reveal > 0 ? reveal - 1 : null);
});
