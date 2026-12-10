import { api } from '../api.js';
import { applyI18n, errorText, t } from '../i18n.js';
import { $, gameCodeFromUrl, loadTeam, pageUrl, saveTeam } from '../common.js';

applyI18n();

const codeInput = $('#code');
const nameInput = $('#name');
const errorBox = $('#join-error');
const btn = $('#join-btn');

const initial = gameCodeFromUrl();
if (initial) {
  codeInput.value = initial;
  nameInput.focus();
  showRejoin(initial);
} else {
  codeInput.focus();
}
codeInput.addEventListener('input', () => showRejoin(codeInput.value.trim().toUpperCase()));

function showRejoin(code) {
  const team = code && loadTeam(code);
  $('#rejoin').hidden = !team;
  if (team) {
    $('#rejoin-text').textContent = t('join.rejoin', { name: team.name });
    $('#rejoin-link').href = pageUrl('team.html', { g: code });
  }
}

$('#join-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  errorBox.textContent = '';
  const code = codeInput.value.trim().toUpperCase();
  const name = nameInput.value.trim();
  if (!code) return (errorBox.textContent = t('E_GAME_NOT_FOUND'));
  if (!name) return (errorBox.textContent = t('E_NAME_INVALID'));
  btn.disabled = true;
  try {
    const r = await api.joinGame(code, name);
    saveTeam(r.code, { name: r.name, token: r.token, team_id: r.team_id });
    location.href = pageUrl('team.html', { g: r.code });
  } catch (e) {
    errorBox.textContent = errorText(e, { max: 10 });
    btn.disabled = false;
  }
});
