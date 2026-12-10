// Kérdéslap: bárki megnyithatja a játékkóddal, bármennyi eszközön. Tippeket nem mutat.
import { api } from '../api.js';
import { applyI18n, errorText, t } from '../i18n.js';
import { $, el, formatClock, gameCodeFromUrl, poll, remainingMs, startTicker, syncClock, unitSuffix } from '../common.js';
import { format } from '../numbers.js';

applyI18n();
const code = gameCodeFromUrl();
let game = null;
let renderedStatus = null;

const poller = poll(
  async () => {
    const started = Date.now();
    const g = await api.getGame(code);
    syncClock(g.server_now, started);
    game = g;
    $('#error').textContent = '';
    document.title = `${g.title} – ${t('questions.title')}`;
    $('#title').textContent = g.title;
    if (renderedStatus !== g.status) render();
  },
  5000,
  (e) => {
    $('#error').textContent = errorText(e);
    if (e.code === 'E_GAME_NOT_FOUND') poller.stop();
  },
);

startTicker(() => {
  if (!game) return;
  const ms = game.status === 'running' ? remainingMs(game.ends_at) : game.status === 'finished' ? 0 : null;
  $('#clock').textContent = formatClock(ms);
  $('#clock').classList.toggle('low', ms !== null && ms < 60000);
});

function render() {
  renderedStatus = game.status;
  const list = $('#list');
  if (!game.questions) {
    list.replaceChildren(el('p', { class: 'panel', 'data-testid': 'not-started' }, t('questions.notStarted')));
    return;
  }
  list.replaceChildren(
    ...game.questions.map((q) =>
      el('article', { class: 'q', 'data-testid': `sheet-q-${q.idx}` },
        el('div', { class: 'head' }, el('span', {}, t('common.question', { n: q.idx })), el('span', {}, q.topic || '')),
        el('div', { class: 'text' }, q.text, unitSuffix(q)),
        q.answer ? el('div', { class: 'ok' }, t('questions.answer', { answer: `${format(q.answer)}${q.unit ? ' ' + q.unit : ''}` })) : null,
      ),
    ),
  );
}
