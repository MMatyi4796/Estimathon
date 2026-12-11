import { api } from '../api.js';
import { applyI18n, errorText, t } from '../i18n.js';
import {
  $, el, confirmDialog, copyText, formatClock, gameCodeFromUrl, loadTeam, pageUrl, poll, qrSvg,
  remainingMs, saveTeam, startTicker, syncClock, toast, unitSuffix,
} from '../common.js';
import { format, parseInput, floorRatio, ratio4 } from '../numbers.js';

applyI18n();

const code = gameCodeFromUrl();
$('#game-code').textContent = code ? `${t('common.code')}: ${code}` : '';

// Csapattárs-link: team.html?g=KOD#t=TOKEN → elmentjük ezen az eszközön is.
const hashToken = new URLSearchParams(location.hash.slice(1)).get('t');
let team = loadTeam(code);
if (hashToken && (!team || team.token !== hashToken)) {
  team = { token: hashToken, name: '' };
  saveTeam(code, team);
}
if (hashToken) history.replaceState(null, '', location.pathname + location.search);

let game = null;
let state = null;
const cards = new Map(); // idx → { root, last, badge, form, ... }

if (!code || !team) {
  showLost();
} else {
  $('#team-name').textContent = team.name || '';
  const poller = poll(refresh, 3000, (e) => {
    if (e.code === 'E_TEAM_NOT_FOUND' || e.code === 'E_GAME_NOT_FOUND') {
      poller.stop();
      showLost();
    }
  });
  let wasRunning = false;
  startTicker(() => {
    if (!game) return;
    const ms = game.status === 'running' ? remainingMs(game.ends_at) : game.status === 'finished' ? 0 : null;
    $('#clock').textContent = formatClock(ms);
    $('#clock').classList.toggle('low', ms !== null && ms < 60000);
    if (game.status === 'running' && ms === 0 && wasRunning) {
      wasRunning = false;
      setTimeout(() => poller.now(), 800);
    }
    if (game.status === 'running' && ms > 0) wasRunning = true;
  });
}

function showLost() {
  $('#lost').classList.remove('hidden');
  $('#lost-link').href = pageUrl('index.html', code ? { g: code } : {});
  $('#status-panel').classList.add('hidden');
}

async function refresh() {
  const started = Date.now();
  const [g, s] = await Promise.all([api.getGame(code), api.getTeam(code, team.token)]);
  syncClock(g.server_now, started);
  game = g;
  applyTeamState(s);
  render();
}

function applyTeamState(s) {
  state = s;
  if (team.name !== s.name) {
    team.name = s.name;
    saveTeam(code, team);
  }
  $('#team-name').textContent = s.name;
  $('#score').textContent = format(s.score, { maxSig: 4 });
  $('#slips').textContent = `${s.slips_left}/${s.slips}`;
  for (const [idx, card] of cards) updateCard(idx, card);
}

function render() {
  const panel = $('#status-panel');
  panel.replaceChildren();
  if (game.status === 'lobby') {
    panel.append(
      el('p', { 'data-testid': 'waiting' }, t('team.waiting')),
      el('p', { class: 'muted' }, t('team.teamsJoined', { n: game.teams.length, max: game.max_teams })),
    );
  } else if (game.status === 'running') {
    panel.append(
      el('div', { class: 'row between' },
        el('span', {}, t('team.slipsLeft', { n: state.slips_left, max: state.slips })),
        el('a', { href: pageUrl('questions.html', { g: code }), target: '_blank' }, t('team.questionsLink')),
      ),
    );
    if (state.slips_left === 0) panel.append(el('p', { class: 'bad' }, t('team.noSlips', { max: state.slips })));
  } else {
    panel.append(el('h2', { 'data-testid': 'finished' }, t('team.finished', { score: format(state.score) })));
  }

  if (game.questions && cards.size === 0) buildCards();
  for (const [idx, card] of cards) updateCard(idx, card);

  const board = $('#board');
  board.replaceChildren(
    ...game.teams.map((row) =>
      el('tr', { class: row.id === state.team_id ? 'rank-1' : '' },
        el('td', { class: 'num' }, row.rank),
        el('td', {}, row.name),
        el('td', { class: 'num' }, `${row.correct}/${game.question_count}`),
        el('td', { class: 'num' }, format(row.score, { maxSig: 4 })),
      ),
    ),
  );
  $('#board-panel').classList.toggle('hidden', game.status === 'lobby');
  $('#share-panel').classList.toggle('hidden', game.status === 'finished');
}

function buildCards() {
  const host = $('#questions');
  for (const q of game.questions) {
    const badge = el('span', { class: 'badge' });
    const last = el('div', { class: 'last' });
    const answer = el('div', { class: 'ok hidden' });
    const toggle = el('button', { class: 'btn small', type: 'button', 'data-testid': `guess-${q.idx}` });
    const form = buildForm(q);
    const root = el('article', { class: 'q', id: `q-${q.idx}`, 'data-testid': `q-${q.idx}` },
      el('div', { class: 'head' }, el('span', {}, `${t('common.question', { n: q.idx })}${q.topic ? ' · ' + q.topic : ''}`), badge),
      el('div', { class: 'text' }, q.text, unitSuffix(q)),
      last,
      answer,
      toggle,
      form.root,
    );
    toggle.addEventListener('click', () => {
      form.root.classList.toggle('hidden');
      if (!form.root.classList.contains('hidden')) form.lo.focus();
    });
    host.append(root);
    cards.set(q.idx, { root, badge, last, toggle, form, answer, q });
  }
}

function buildForm(q) {
  const lo = el('input', { inputmode: 'decimal', autocomplete: 'off', 'data-testid': `lo-${q.idx}`, 'aria-label': t('team.min') });
  const hi = el('input', { inputmode: 'decimal', autocomplete: 'off', 'data-testid': `hi-${q.idx}`, 'aria-label': t('team.max') });
  const preview = el('div', { class: 'preview', 'data-testid': `preview-${q.idx}` });
  const err = el('p', { class: 'error', role: 'alert' });
  const send = el('button', { class: 'btn primary block', type: 'submit', 'data-testid': `send-${q.idx}` }, t('team.send'));
  const result = el('div', { 'data-testid': `result-${q.idx}` });
  const root = el('form', { class: 'guess-form hidden', novalidate: true },
    el('div', { class: 'two' },
      el('div', {}, el('label', {}, t('team.min')), lo),
      el('div', {}, el('label', {}, t('team.max')), hi),
    ),
    q.unit ? el('div', { class: 'muted small' }, t('team.unit', { unit: q.unit })) : null,
    preview, err, send,
  );
  const parsed = () => ({ a: parseInput(lo.value), b: parseInput(hi.value) });
  const updatePreview = () => {
    err.textContent = '';
    const { a, b } = parsed();
    if (a.ok && b.ok) {
      let ratio = '';
      try {
        ratio = format(ratio4(b.value, a.value), { maxSig: 6 });
      } catch { /* */ }
      preview.textContent = t('team.preview', { lo: format(a.value), hi: format(b.value), ratio });
    } else {
      preview.textContent = [lo.value && !a.ok ? '?' : a.ok ? format(a.value) : '', hi.value && !b.ok ? '?' : b.ok ? format(b.value) : ''].filter(Boolean).join(' – ');
    }
  };
  lo.addEventListener('input', updatePreview);
  hi.addEventListener('input', updatePreview);
  root.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    const { a, b } = parsed();
    if (!a.ok) return (err.textContent = `${t('team.min')}: ${t(a.error)}`);
    if (!b.ok) return (err.textContent = `${t('team.max')}: ${t(b.error)}`);
    if (BigInt(floorRatio(b.value, a.value)) < 1n) return (err.textContent = t('E_MIN_GT_MAX'));
    const prev = state.items.find((i) => i.idx === q.idx);
    const ok = await confirmDialog(
      `${t('common.question', { n: q.idx })}: [${format(a.value)} ; ${format(b.value)}]`,
      t('team.send'),
      t('team.confirm', { n: state.slips_left - 1 }) + (prev ? ' ' + t('team.confirmOverwrite') : ''),
    );
    if (!ok) return;
    send.disabled = true;
    try {
      const r = await api.submit(code, team.token, q.idx, a.value, b.value);
      applyTeamState(r.team);
      render();
      const card = cards.get(q.idx);
      card.form.result.className = `result ${r.correct ? 'ok' : 'bad'}`;
      card.form.result.textContent = r.correct ? t('team.resultCorrect', { ratio: format(r.ratio) }) : t('team.resultWrong');
      card.last.after(card.form.result);
      lo.value = '';
      hi.value = '';
      preview.textContent = '';
      root.classList.add('hidden');
    } catch (e) {
      err.textContent = errorText(e);
      if (e.code === 'E_TIME_UP' || e.code === 'E_NO_SLIPS') refresh().catch(() => {});
    } finally {
      send.disabled = false;
    }
  });
  return { root, lo, hi, preview, err, send, result };
}

function updateCard(idx, card) {
  if (!state || !game) return;
  const item = state.items.find((i) => i.idx === idx);
  card.root.classList.toggle('correct', !!item?.correct);
  card.root.classList.toggle('wrong', !!item && !item.correct);
  if (item) {
    card.badge.className = `badge ${item.correct ? 'ok' : 'bad'}`;
    card.badge.textContent = item.correct ? `✓ ×${format(item.ratio, { maxSig: 4 })}` : '✗';
    card.last.textContent = `[${format(item.lo)} ; ${format(item.hi)}] · ${t('team.attempts', { n: item.attempts })}`;
  } else {
    card.badge.className = 'badge';
    card.badge.textContent = '–';
    card.last.textContent = t('team.notAnswered');
  }
  const canSubmit = game.status === 'running' && state.slips_left > 0;
  card.toggle.classList.toggle('hidden', !canSubmit);
  card.toggle.textContent = item ? t('team.reguess') : t('team.guess');
  if (!canSubmit) card.form.root.classList.add('hidden');
  const q = game.questions?.find((x) => x.idx === idx);
  if (q?.answer) {
    card.answer.classList.remove('hidden');
    card.answer.textContent = t('questions.answer', { answer: `${format(q.answer)}${q.unit ? ' ' + q.unit : ''}` });
  }
}

// Csapattárs-link
$('#share-toggle').addEventListener('click', () => {
  const body = $('#share-body');
  if (body.classList.toggle('hidden')) return;
  const url = pageUrl('team.html', { g: code }, `t=${team.token}`);
  const copy = el('button', { class: 'btn small', type: 'button' }, t('common.copy'));
  copy.addEventListener('click', () => copyText(url, copy));
  const qr = qrSvg(url, 6);
  qr.style.width = '220px';
  body.replaceChildren(qr, el('div', { class: 'row', style: 'margin-top:8px' }, copy));
});

window.addEventListener('online', () => toast(t('common.loading')));
