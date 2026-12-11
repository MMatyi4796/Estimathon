// Eredménytábla: sorok = csapatok (ranglista szerint), oszlopok = kérdések.
// Zöld cella = helyes intervallum, piros ✗ = hibás, – = nem volt tipp.
// A get_results RPC adatából épül; csak a játék vége után kérhető le.
import { t } from './i18n.js';
import { el } from './common.js';
import { format } from './numbers.js';

const COMPACT = { maxSig: 4, sciAbove: 6 };

function cell(c) {
  if (!c) return el('td', { class: 'cell-none' }, '–');
  const text = `[${format(c.lo, COMPACT)} ; ${format(c.hi, COMPACT)}]`;
  const title = `[${format(c.lo)} ; ${format(c.hi)}] · max/min = ${format(c.ratio)}`;
  return c.correct
    ? el('td', { class: 'cell-ok', title }, text)
    : el('td', { class: 'cell-bad', title }, `✗ ${text}`);
}

/** data: a get_results válasza. Visszaadja a <table> elemet. */
export function renderResultsTable(data) {
  return el('table', { class: 'results', 'data-testid': 'results-table' },
    el('thead', {}, el('tr', {},
      el('th', { class: 'team-col' }, t('common.team')),
      ...data.questions.map((q) =>
        el('th', { class: 'q-col', title: q.text },
          el('div', {}, String(q.idx)),
          el('div', { class: 'q-answer' }, `${format(q.answer, COMPACT)}${q.unit ? ' ' + q.unit : ''}`),
        )),
      el('th', { class: 'num' }, t('common.score')),
    )),
    el('tbody', {}, ...data.teams.map((tm) => {
      const byIdx = new Map(tm.cells.map((c) => [c.idx, c]));
      return el('tr', { 'data-testid': 'results-row' },
        el('th', { class: 'team-col', scope: 'row' }, tm.name),
        ...data.questions.map((q) => cell(byIdx.get(q.idx))),
        el('td', { class: 'num score-col' }, format(tm.score, { maxSig: 5 })),
      );
    })),
  );
}

/** A táblázat vízszintesen görgethető konténerben (kis képernyőre). */
export function renderResultsPanel(data) {
  return el('div', { class: 'results-wrap' }, renderResultsTable(data));
}
