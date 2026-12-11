// Teljes játék böngészőben: szervező, kivetítő, 10 csapat telefonon, kérdéslap.
// A háttér a valódi schema.sql egy ideiglenes PostgreSQL-en, Supabase-szerű RPC végponttal.
import { test, expect, devices } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startPostgres, rpc, ADMIN_KEY } from '../support/pg.mjs';
import { startServer } from '../support/server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SET_TEXT = readFileSync(path.resolve(here, '../fixtures/demo-set.json'), 'utf8');
const NNBSP = ' ';

let db;
let server;
let base;
test.beforeAll(async () => {
  db = await startPostgres();
  server = await startServer(db.pool);
  base = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(async () => {
  server?.close();
  await db?.stop();
});

const phone = { ...devices['Pixel 7'] };

async function adminLogin(page) {
  await page.goto(`${base}/admin.html`);
  await page.fill('#key', ADMIN_KEY);
  await page.click('#login button[type=submit]');
  await expect(page.locator('#create')).toBeVisible();
}

async function createGame(page, title = 'E2E kör') {
  await page.click('#own-set summary'); // a saját kérdéssor a lenyitható részben van
  await page.fill('#set-text', SET_TEXT);
  await expect(page.getByTestId('set-summary')).toContainText('13 kérdés betöltve');
  await page.fill('#title', title);
  await page.click('#create-btn');
  await expect(page.getByTestId('admin-code')).toHaveText(/^[A-Z2-9]{5}$/);
  return (await page.getByTestId('admin-code').textContent()).trim();
}

async function joinTeam(browser, code, name) {
  const ctx = await browser.newContext(phone);
  const page = await ctx.newPage();
  await page.goto(`${base}/index.html?g=${code}`);
  await expect(page.locator('#code')).toHaveValue(code);
  await page.fill('#name', name);
  await page.click('#join-btn');
  await expect(page).toHaveURL(/team\.html\?g=/);
  await expect(page.getByTestId('team-name')).toHaveText(name);
  return { ctx, page, name };
}

async function guess(page, idx, lo, hi) {
  await page.getByTestId(`guess-${idx}`).click();
  await page.getByTestId(`lo-${idx}`).fill(lo);
  await page.getByTestId(`hi-${idx}`).fill(hi);
  await page.getByTestId(`send-${idx}`).click();
  await page.getByTestId('confirm-ok').click();
}

test('teljes játék: 10 csapat, élő ranglista, felfedés', async ({ browser }) => {
  const adminCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  await adminLogin(admin);
  const code = await createGame(admin);

  // kivetítő: regisztrációs QR és kód
  const boardCtx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const board = await boardCtx.newPage();
  await board.goto(`${base}/board.html?g=${code}`);
  await expect(board.getByTestId('big-code')).toHaveText(code);
  await expect(board.getByTestId('join-qr').locator('svg')).toBeVisible();
  await expect(board.locator('#clock')).toHaveText('30:00');

  // kérdéslap indulás előtt üres
  const sheetCtx = await browser.newContext(phone);
  const sheet = await sheetCtx.newPage();
  await sheet.goto(`${base}/questions.html?g=${code}`);
  await expect(sheet.getByTestId('not-started')).toBeVisible();

  // 10 csapat csatlakozik a saját telefonjáról
  const teams = [];
  for (let i = 1; i <= 10; i++) teams.push(await joinTeam(browser, code, `Csapat ${i}`));
  await expect(teams[0].page.getByTestId('waiting')).toBeVisible();
  await expect(board.getByTestId('lobby-teams').locator('.chip')).toHaveCount(10);

  // 11. csapat: megtelt
  const extraCtx = await browser.newContext(phone);
  const extra = await extraCtx.newPage();
  await extra.goto(`${base}/index.html?g=${code}`);
  await extra.fill('#name', 'Tizenegyedik');
  await extra.click('#join-btn');
  await expect(extra.locator('#join-error')).toContainText('megtelt');

  // admin: a csapatlista frissül, indítás
  await expect(admin.getByTestId('admin-teams').locator('tr')).toHaveCount(10);
  await admin.getByTestId('start').click();
  await admin.getByTestId('confirm-ok').click();
  await expect(admin.getByTestId('admin-status')).toHaveText('Folyamatban');

  // indulás után nem lehet csatlakozni
  await extra.fill('#name', 'Késő');
  await extra.click('#join-btn');
  await expect(extra.locator('#join-error')).toContainText('már elindult');

  // kérdéslap és csapatlap megjelenik
  await expect(sheet.getByTestId('sheet-q-13')).toBeVisible({ timeout: 15000 });
  await expect(sheet.getByTestId('sheet-q-1')).toContainText('Hány perc van egy (7 napos) héten?');
  const t1 = teams[0].page;
  const t2 = teams[1].page;
  await expect(t1.getByTestId('q-13')).toBeVisible({ timeout: 15000 });
  await expect(t1.getByTestId('slips')).toHaveText('18/18');
  await expect(t1.getByTestId('score')).toHaveText(`81${NNBSP}920`);
  await expect(board.getByTestId('questions-qr').locator('svg')).toBeVisible();
  await expect(board.getByTestId('questions-qr')).toHaveAttribute('title', `${base}/questions.html?g=${code}`);
  await expect(board.getByTestId('team-qr').locator('svg')).toBeVisible();
  await expect(board.getByTestId('team-qr')).toHaveAttribute('title', `${base}/team.html?g=${code}`);
  // 1600x900-on görgetés nélkül elfér a két QR a 10 soros ranglista mellett
  expect(await board.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);

  // a csapat telefonja nem kap megoldást a játék közben
  const leaked = [];
  t1.on('response', async (r) => {
    if (r.url().includes('/rest/v1/rpc/')) {
      const body = await r.text().catch(() => '');
      if (body.includes('18446744073709551616') || body.includes('"10080"')) leaked.push(r.url());
    }
  });

  // helyes tipp, hányados, pontszám
  await guess(t1, 3, '6', '18');
  await expect(t1.getByTestId('result-3')).toContainText('Helyes! A hányados (max/min, 4 tizedesjegyre lefelé vágva): 3');
  await expect(t1.getByTestId('slips')).toHaveText('17/18');
  await expect(t1.getByTestId('score')).toHaveText(`53${NNBSP}248`); // (10+3)·2^12
  await expect(t1.getByTestId('q-3')).toHaveClass(/correct/);

  // hibás tipp
  await guess(t2, 1, '100', '200');
  await expect(t2.getByTestId('result-1')).toContainText('Nem jó');
  await expect(t2.getByTestId('slips')).toHaveText('17/18');
  await expect(t2.getByTestId('q-1')).toHaveClass(/wrong/);

  // magyar számformátumok és előnézet
  await t1.getByTestId('guess-2').click();
  await t1.getByTestId('lo-2').fill('1,8·10^19');
  await t1.getByTestId('hi-2').fill('2e19');
  await expect(t1.getByTestId('preview-2')).toHaveText('[1,8·10¹⁹ ; 2·10¹⁹]  ·  max/min = 1,1111');
  await t1.getByTestId('send-2').click();
  await t1.getByTestId('confirm-ok').click();
  await expect(t1.getByTestId('result-2')).toContainText('Helyes');

  await t1.getByTestId('guess-1').click();
  await t1.getByTestId('lo-1').fill('9,5 ezer');
  await t1.getByTestId('hi-1').fill('10 500');
  await t1.getByTestId('send-1').click();
  await t1.getByTestId('confirm-ok').click();
  await expect(t1.getByTestId('result-1')).toContainText('Helyes');
  await expect(t1.getByTestId('slips')).toHaveText('15/18');
  await expect(t1.getByTestId('score')).toHaveText(`15${NNBSP}581,4912`); // (10+3+1,1111+1,1052)·2^10

  // érvénytelen tipp: nem fogy lap
  await t1.getByTestId('guess-4').click();
  await t1.getByTestId('lo-4').fill('100');
  await t1.getByTestId('hi-4').fill('50');
  await t1.getByTestId('send-4').click();
  await expect(t1.getByTestId('q-4').locator('.error')).toContainText('minimum nem lehet nagyobb');
  await t1.getByTestId('lo-4').fill('abc');
  await t1.getByTestId('send-4').click();
  await expect(t1.getByTestId('q-4').locator('.error')).toContainText('Nem értelmezhető');
  await t1.getByTestId('lo-4').fill('828 m');
  await t1.getByTestId('send-4').click();
  await expect(t1.getByTestId('q-4').locator('.error')).toContainText('Nem értelmezhető');
  await expect(t1.getByTestId('slips')).toHaveText('15/18');

  // újraleadás rosszabbra: felülír
  await guess(t1, 3, '13', '20');
  await expect(t1.getByTestId('result-3')).toContainText('Nem jó');
  await expect(t1.getByTestId('q-3')).toHaveClass(/wrong/);
  await expect(t1.getByTestId('q-3')).toContainText('2. próbálkozás');
  await expect(t1.getByTestId('score')).toHaveText(`25${NNBSP}018,9824`); // (10+1,1111+1,1052)·2^11

  // csapattárs ugyanazt a lapot látja a megosztott linkkel
  await t1.click('#share-toggle');
  const shareUrl = await t1.locator('#share-body .qr').getAttribute('title');
  expect(shareUrl).toContain('#t=');
  const mateCtx = await browser.newContext(phone);
  const mate = await mateCtx.newPage();
  await mate.goto(shareUrl);
  await expect(mate.getByTestId('team-name')).toHaveText('Csapat 1');
  await expect(mate.getByTestId('slips')).toHaveText('14/18');
  await expect(mate).not.toHaveURL(/#t=/); // a token nem marad a címsorban
  // a társ beadása az eredeti telefonon is megjelenik
  await guess(mate, 6, '60', '70');
  await expect(t1.getByTestId('slips')).toHaveText('13/18', { timeout: 10000 });

  // élő ranglista a kivetítőn
  const rows = board.getByTestId('leaderboard').locator('tbody tr');
  await expect(rows).toHaveCount(10);
  await expect(rows.first()).toContainText('Csapat 1');
  await expect(rows.first()).toContainText(`13${NNBSP}704,0896`); // (10+1,1111+1,1052+1,1666)·2^10
  const boardHtml = await board.content();
  expect(boardHtml).not.toContain('100'.concat(' ; 200'));
  expect(leaked).toEqual([]);

  // szervező lezárja
  await admin.getByTestId('finish').click();
  await admin.getByTestId('confirm-ok').click();
  await expect(admin.getByTestId('admin-status')).toHaveText('Vége');
  await expect(t1.getByTestId('finished')).toContainText(`13${NNBSP}704,0896`, { timeout: 10000 });
  await expect(t1.getByTestId('guess-5')).toBeHidden();
  await expect(t1.getByTestId('q-1')).toContainText(`Megoldás: 10${NNBSP}080 perc`);
  await expect(sheet.getByTestId('sheet-q-2')).toContainText('Megoldás: 1,8446744073709551616·10¹⁹', { timeout: 15000 });

  // végeredmény és felfedés a kivetítőn
  await expect(board.getByTestId('final-title')).toBeVisible();
  await board.getByTestId('reveal-start').click();
  await expect(board.getByTestId('reveal-answer')).toHaveText(`10${NNBSP}080 perc`);
  await expect(board.getByTestId('reveal')).toContainText('1 csapat találta el');
  await board.getByTestId('reveal-next').click();
  await expect(board.getByTestId('reveal-answer')).toHaveText('1,8446744073709551616·10¹⁹ db');
  for (let i = 2; i <= 13; i++) await board.getByTestId('reveal-next').click(); // 11 kérdés + vissza a végeredményhez
  await expect(board.getByTestId('final-title')).toBeVisible();

  // eredménytábla a kivetítőn: 10 sor, Csapat 1: 3 helyes, 1 hibás, a többi nincs tipp
  await board.getByTestId('results-open').click();
  const table = board.getByTestId('results-table');
  await expect(table).toBeVisible();
  await expect(table.getByTestId('results-row')).toHaveCount(10);
  await expect(table.locator('thead th')).toHaveCount(15); // csapat + 13 kérdés + pontszám
  const row1 = table.getByTestId('results-row').filter({ has: board.locator('th', { hasText: /^Csapat 1$/ }) });
  await expect(row1.locator('td.cell-ok')).toHaveCount(3);
  await expect(row1.locator('td.cell-bad')).toHaveCount(1);
  await expect(row1.locator('td.cell-bad')).toContainText('✗');
  await expect(row1.locator('td.cell-bad')).toContainText('13');
  await expect(row1.locator('td.cell-none')).toHaveCount(9);
  await expect(row1.locator('td.cell-ok').first()).toHaveAttribute('title', /max\/min = 1,1052/);
  await expect(row1.locator('td.score-col')).toHaveText(`13${NNBSP}704,0896`);
  await expect(table.locator('td.cell-ok')).toHaveCount(3);
  await expect(table.locator('td.cell-bad')).toHaveCount(2); // Csapat 1 q3, Csapat 2 q1
  await board.getByTestId('results-back').click();
  await expect(board.getByTestId('final-title')).toBeVisible();

  // szervezői oldal: ugyanaz a tábla a játék végén
  await expect(admin.getByTestId('admin-results').getByTestId('results-row')).toHaveCount(10);
  await expect(admin.getByTestId('admin-results').locator('td.cell-ok')).toHaveCount(3);

  for (const c of [adminCtx, boardCtx, sheetCtx, extraCtx, mateCtx, ...teams.map((x) => x.ctx)]) await c.close();
});

test('véletlen játék a kérdésbankból az admin felületről', async ({ browser }) => {
  const bank = JSON.parse(readFileSync(path.resolve(here, '../fixtures/demo-bank.json'), 'utf8'));
  await db.pool.query('delete from est.question_bank');
  await db.pool.query(`select est.import_bank($1::jsonb, 'demo')`, [readFileSync(path.resolve(here, '../fixtures/demo-bank.json'), 'utf8')]);

  const ctx = await browser.newContext();
  const admin = await ctx.newPage();
  await adminLogin(admin);
  await expect(admin.getByTestId('bank-stats')).toHaveText(
    `A bankban ${bank.questions.length} kérdés van (${bank.questions.length} még nem szerepelt játékban, 22 téma).`,
  );
  await admin.fill('#title', 'Véletlen kör');
  await admin.getByTestId('create-random').click();
  await expect(admin.getByTestId('admin-code')).toHaveText(/^[A-Z2-9]{5}$/);
  const code = (await admin.getByTestId('admin-code').textContent()).trim();

  await rpc(db.pool, 'join_game', { p_code: code, p_name: 'Véletlenek' });
  await rpc(db.pool, 'admin_start_game', { p_key: ADMIN_KEY, p_code: code });
  const sheet = await ctx.newPage();
  await sheet.goto(`${base}/questions.html?g=${code}`);
  await expect(sheet.getByTestId('sheet-q-13')).toBeVisible({ timeout: 15000 });
  await expect(sheet.locator('[data-testid^="sheet-q-"]')).toHaveCount(13);

  // vissza a főoldalra: a statisztika frissül (13 kérdés elhasználva)
  await admin.click('#back');
  await expect(admin.getByTestId('bank-stats')).toContainText(`${bank.questions.length - 13} még nem szerepelt`);
  await ctx.close();
});

test('lejáró idő automatikusan lezárja a játékot; 18 lap után nincs beadás', async ({ browser }) => {
  const r = await rpc(db.pool, 'admin_create_game', { p_key: ADMIN_KEY, p_set: SET_TEXT, p_minutes: 30 });
  const code = r.code;
  const { ctx, page } = await joinTeam(browser, code, 'Lapfogyasztók');
  const other = await rpc(db.pool, 'join_game', { p_code: code, p_name: 'Másik' });
  await rpc(db.pool, 'admin_start_game', { p_key: ADMIN_KEY, p_code: code });
  await expect(page.getByTestId('q-1')).toBeVisible({ timeout: 15000 });

  // 17 lapot API-n át elhasználunk, az utolsót a felületen
  const token = await page.evaluate((c) => JSON.parse(localStorage.getItem(`estimathon.team.${c}`)).token, code);
  for (let i = 0; i < 17; i++) {
    await rpc(db.pool, 'submit_answer', { p_code: code, p_token: token, p_idx: (i % 13) + 1, p_lo: '1', p_hi: '2' });
  }
  await expect(page.getByTestId('slips')).toHaveText('1/18', { timeout: 10000 });
  await guess(page, 13, '2', '3');
  await expect(page.getByTestId('result-13')).toContainText('Helyes');
  await expect(page.getByTestId('slips')).toHaveText('0/18');
  await expect(page.getByTestId('status-panel')).toContainText('Elfogyott');
  await expect(page.getByTestId('guess-1')).toBeHidden();

  // az idő lejár (az órát nem tudjuk előretekerni, a lejáratot hozzuk közelebb)
  await db.pool.query(`update est.games set ends_at = now() + interval '3 seconds' where code = $1`, [code]);
  await page.reload();
  await expect(page.getByTestId('finished')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('clock')).toHaveText('00:00');
  await expect(
    rpc(db.pool, 'submit_answer', { p_code: code, p_token: other.token, p_idx: 1, p_lo: '1', p_hi: '2e4' }),
  ).rejects.toThrow('E_TIME_UP');
  await ctx.close();
});

test('rossz szervezői kulcs, ismeretlen játékkód, elveszett csapat', async ({ page }) => {
  await page.goto(`${base}/admin.html`);
  await page.fill('#key', 'rossz-kulcs-123');
  await page.click('#login button[type=submit]');
  await expect(page.locator('#login-error')).toHaveText('Hibás szervezői kulcs.');

  await page.goto(`${base}/index.html`);
  await page.fill('#code', 'ZZZZZ');
  await page.fill('#name', 'Valaki');
  await page.click('#join-btn');
  await expect(page.locator('#join-error')).toHaveText('Nincs ilyen játékkód.');

  await page.goto(`${base}/team.html?g=ZZZZZ`);
  await expect(page.locator('#lost')).toBeVisible();
});

test('admin: csapat eltávolítása a kezdés előtt, játék törlése', async ({ browser }) => {
  const adminCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  await adminLogin(admin);
  const code = await createGame(admin, 'Törlendő');
  const a = await joinTeam(browser, code, 'Kirúgott');
  await expect(admin.getByTestId('admin-teams').locator('tr')).toHaveCount(1);
  await admin.getByTestId('admin-teams').getByRole('button').click();
  await admin.getByTestId('confirm-ok').click();
  await expect(admin.getByTestId('admin-teams').locator('tr')).toHaveCount(0);
  await expect(a.page.locator('#lost')).toBeVisible({ timeout: 15000 });

  await admin.click('#delete');
  await admin.getByTestId('confirm-ok').click();
  await expect(admin.getByTestId('games')).not.toContainText(code);
  await a.ctx.close();
  await adminCtx.close();
});
