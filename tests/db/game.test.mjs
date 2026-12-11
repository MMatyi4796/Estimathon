// Adatbázis-tesztek: a valódi schema.sql egy ideiglenes PostgreSQL-en, `anon` szerepkörrel hívva.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startPostgres, rpc, ADMIN_KEY } from '../support/pg.mjs';
import { teamScore, ratio4 } from '../../web/js/scoring.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SET_TEXT = readFileSync(path.resolve(here, '../fixtures/demo-set.json'), 'utf8');

let db;
let pool;
before(async () => {
  db = await startPostgres();
  pool = db.pool;
});
after(async () => {
  await db?.stop();
});

const call = (fn, args) => rpc(pool, fn, args);
const fails = async (promise, code) => {
  await assert.rejects(promise, (e) => {
    assert.equal(e.message, code);
    return true;
  });
};
async function newGame(minutes = 30) {
  const r = await call('admin_create_game', { p_key: ADMIN_KEY, p_set: SET_TEXT, p_minutes: minutes });
  return r.code;
}
async function expireGame(code) {
  // Az időt nem tudjuk előretekerni, ezért a lejáratot toljuk vissza.
  await pool.query(`update est.games set ends_at = now() - interval '1 second' where code = $1`, [code]);
}

describe('jogosultságok', () => {
  test('anon nem látja a táblákat (helyes válaszok)', async () => {
    const client = await pool.connect();
    try {
      await client.query('begin; set local role anon');
      await assert.rejects(client.query('select answer from est.questions'), /permission denied/);
      await client.query('rollback');
      await client.query('begin; set local role anon');
      await assert.rejects(client.query('select est.sha($1)', ['x']), /permission denied/);
      await client.query('rollback');
      await client.query('begin; set local role authenticated');
      await assert.rejects(client.query('select * from est.teams'), /permission denied/);
      await client.query('rollback');
    } finally {
      client.release();
    }
  });

  test('anon csak a kijelölt public függvényeket hívhatja', async () => {
    const { rows } = await pool.query(`
      select p.oid::regprocedure::text as fn
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'est') and has_function_privilege('anon', p.oid, 'execute')
       order by 1`);
    assert.deepEqual(
      rows.map((r) => r.fn.replace(/\(.*/, '')),
      [
        'admin_bank_stats', 'admin_check', 'admin_create_game', 'admin_create_random_game', 'admin_delete_game', 'admin_finish_game', 'admin_list_games',
        'admin_remove_team', 'admin_start_game', 'get_game', 'get_results', 'get_team', 'join_game', 'submit_answer',
      ],
    );
  });

  test('rossz szervezői kulcs', async () => {
    await fails(call('admin_check', { p_key: 'rossz-kulcs-12345' }), 'E_ADMIN');
    await fails(call('admin_check', { p_key: null }), 'E_ADMIN');
    await fails(call('admin_create_game', { p_key: 'rossz-kulcs-12345', p_set: SET_TEXT }), 'E_ADMIN');
    await fails(call('admin_list_games', { p_key: '' }), 'E_ADMIN');
    assert.equal(await call('admin_check', { p_key: ADMIN_KEY }), true);
  });
});

describe('játék létrehozása', () => {
  test('a kérdéssor betöltése pontos számokkal', async () => {
    const code = await newGame();
    assert.match(code, /^[A-HJ-NP-Z2-9]{5}$/);
    const { rows } = await pool.query(
      `select q.idx, q.answer::text from est.questions q join est.games g on g.id = q.game_id where g.code = $1 order by idx`,
      [code],
    );
    assert.equal(rows.length, 13);
    assert.equal(rows[1].answer, '18446744073709551616'); // nem kerekedett el!
    assert.equal(rows[6].answer, '1609.344');
    assert.equal(rows[9].answer, '602214076000000000000000');
    const g = await call('get_game', { p_code: code });
    assert.equal(g.status, 'lobby');
    assert.equal(g.question_count, 13);
    assert.equal(g.slips, 18);
    assert.equal(g.duration_seconds, 1800);
    assert.equal(g.questions, null, 'kezdés előtt nincsenek kérdések');
    assert.equal(g.title, 'demo-01');
  });

  test('saját cím és időtartam; kis- és nagybetű a kódban mindegy', async () => {
    const r = await call('admin_create_game', { p_key: ADMIN_KEY, p_set: SET_TEXT, p_title: 'Karácsonyi kör', p_minutes: 45 });
    const g = await call('get_game', { p_code: ' ' + r.code.toLowerCase() + ' ' });
    assert.equal(g.title, 'Karácsonyi kör');
    assert.equal(g.duration_seconds, 2700);
  });

  test('hibás kérdéssorok elutasítása', async () => {
    const bad = [
      'nem json',
      '{}',
      '{"questions": []}',
      '{"questions": [{"text": "x"}]}',
      '{"questions": [{"text": "x", "answer": "abc"}]}',
      '{"questions": [{"text": "x", "answer": -5}]}',
      '{"questions": [{"text": "x", "answer": 0}]}',
      '{"questions": [{"text": "", "answer": 5}]}',
    ];
    for (const s of bad) await fails(call('admin_create_game', { p_key: ADMIN_KEY, p_set: s }), 'E_BAD_SET');
    await fails(call('admin_create_game', { p_key: ADMIN_KEY, p_set: SET_TEXT, p_minutes: 0 }), 'E_BAD_DURATION');
    // sima tömb is jó
    const r = await call('admin_create_game', { p_key: ADMIN_KEY, p_set: '[{"text":"Kérdés?","answer":"12.5"}]' });
    assert.equal(r.question_count, 1);
  });

  test('nem létező játék', async () => {
    await fails(call('get_game', { p_code: 'ZZZZZ' }), 'E_GAME_NOT_FOUND');
    await fails(call('join_game', { p_code: 'ZZZZZ', p_name: 'A' }), 'E_GAME_NOT_FOUND');
  });
});

describe('csatlakozás', () => {
  test('név-ellenőrzés, egyedi nevek, max 10 csapat', async () => {
    const code = await newGame();
    const a = await call('join_game', { p_code: code, p_name: '  Okos   Tojások ' });
    assert.equal(a.name, 'Okos Tojások');
    assert.match(a.token, /^[0-9a-f]{64}$/);
    await fails(call('join_game', { p_code: code, p_name: 'okos tojások' }), 'E_NAME_TAKEN');
    await fails(call('join_game', { p_code: code, p_name: '   ' }), 'E_NAME_INVALID');
    await fails(call('join_game', { p_code: code, p_name: 'x'.repeat(31) }), 'E_NAME_INVALID');
    for (let i = 2; i <= 10; i++) await call('join_game', { p_code: code, p_name: `Csapat ${i}` });
    await fails(call('join_game', { p_code: code, p_name: 'Tizenegyedik' }), 'E_GAME_FULL');
    const g = await call('get_game', { p_code: code });
    assert.equal(g.teams.length, 10);
    assert.ok(g.teams.every((t) => !('token' in t)), 'token nem szivároghat');
  });

  test('párhuzamos csatlakozás sem lépi túl a 10-et', async () => {
    const code = await newGame();
    const results = await Promise.allSettled(
      Array.from({ length: 16 }, (_, i) => call('join_game', { p_code: code, p_name: `P${i}` })),
    );
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 10);
    assert.ok(results.filter((r) => r.status === 'rejected').every((r) => r.reason.message === 'E_GAME_FULL'));
  });

  test('indítás után nem lehet csatlakozni; csapat nélkül nem indul', async () => {
    const code = await newGame();
    await fails(call('admin_start_game', { p_key: ADMIN_KEY, p_code: code }), 'E_NO_TEAMS');
    await call('join_game', { p_code: code, p_name: 'A' });
    await call('admin_start_game', { p_key: ADMIN_KEY, p_code: code });
    await fails(call('join_game', { p_code: code, p_name: 'B' }), 'E_GAME_STARTED');
    await fails(call('admin_start_game', { p_key: ADMIN_KEY, p_code: code }), 'E_ALREADY_STARTED');
  });

  test('csapat eltávolítása csak a kezdés előtt', async () => {
    const code = await newGame();
    const a = await call('join_game', { p_code: code, p_name: 'A' });
    const b = await call('join_game', { p_code: code, p_name: 'B' });
    const g = await call('admin_remove_team', { p_key: ADMIN_KEY, p_code: code, p_team_id: a.team_id });
    assert.deepEqual(g.teams.map((t) => t.name), ['B']);
    await fails(call('get_team', { p_code: code, p_token: a.token }), 'E_TEAM_NOT_FOUND');
    await call('admin_start_game', { p_key: ADMIN_KEY, p_code: code });
    await fails(call('admin_remove_team', { p_key: ADMIN_KEY, p_code: code, p_team_id: b.team_id }), 'E_ALREADY_STARTED');
  });
});

describe('játékmenet', () => {
  test('beadás: azonnali visszajelzés, hányados, pontszám, lapfogyás', async () => {
    const code = await newGame();
    const a = await call('join_game', { p_code: code, p_name: 'A' });
    const sub = (idx, lo, hi) => call('submit_answer', { p_code: code, p_token: a.token, p_idx: idx, p_lo: lo, p_hi: hi });

    await fails(sub(1, '800', '900'), 'E_NOT_STARTED');
    const started = await call('admin_start_game', { p_key: ADMIN_KEY, p_code: code });
    assert.equal(started.status, 'running');
    assert.equal(started.questions.length, 13);
    assert.ok(started.questions.every((q) => q.answer === null), 'futás közben nincs megoldás');
    assert.equal(new Date(started.ends_at) - new Date(started.started_at), 30 * 60 * 1000);

    let r = await sub(1, '10000', '11000');
    assert.equal(r.correct, true);
    assert.equal(r.ratio, '1.1');
    assert.equal(r.team.score, '45465.6'); // (10 + 1,1) · 2^12
    assert.equal(r.team.slips_left, 17);

    r = await sub(3, '4', '10');
    assert.equal(r.correct, false);
    assert.equal(r.ratio, '2.5');
    assert.equal(r.team.score, '45465.6'); // a hibás tipp nem számít

    r = await sub(3, '6', '18');
    assert.equal(r.correct, true);
    assert.equal(r.team.score, '28876.8'); // (10 + 1,1 + 3) · 2^11
    assert.equal(r.team.used, 3);
    const item3 = r.team.items.find((i) => i.idx === 3);
    assert.deepEqual([item3.lo, item3.hi, item3.correct, item3.attempts], ['6', '18', true, 2]);

    // pontos határok és óriási szám
    r = await sub(2, '18446744073709551616', '18446744073709551616');
    assert.equal(r.correct, true);
    r = await sub(2, '18446744073709551617', '2e19');
    assert.equal(r.correct, false, 'egy egységgel a válasz fölött már hibás');
    r = await sub(10, '6.02214076e23', '6.02214076e23');
    assert.equal(r.correct, true);
    assert.equal(r.lo, '602214076000000000000000');

    // max/min 4 tizedesjegyre lefelé vágva, pontosan, lebegőpontos kerekítés nélkül
    r = await sub(4, '1.0000000000000000000000001', '3');
    assert.equal(r.ratio, '2.9999');
    r = await sub(5, '0.1', '0.3');
    assert.equal(r.ratio, '3');

    const team = await call('get_team', { p_code: code, p_token: a.token });
    assert.equal(team.used, 8);
    assert.equal(team.correct, 3);
  });

  test('hányados 4 tizedesjegyre lefelé vágva, a pontszám tizedes', async () => {
    const code = await newGame();
    const a = await call('join_game', { p_code: code, p_name: 'A' });
    await call('admin_start_game', { p_key: ADMIN_KEY, p_code: code });
    const sub = (idx, lo, hi) => call('submit_answer', { p_code: code, p_token: a.token, p_idx: idx, p_lo: lo, p_hi: hi });
    // q3 válasza 12: [1.0000000000000000000001 ; 3] nem tartalmazza, de a hányados akkor is 2,9999
    let r = await sub(3, '1.0000000000000000000001', '3');
    assert.equal(r.ratio, '2.9999');
    assert.equal(r.correct, false);
    // q1 válasza 10080: [1500 ; 4300] hibás, de a hányados 2,8666; helyes példa: [3500 ; 10100]
    r = await sub(1, '1500', '4300');
    assert.equal(r.ratio, '2.8666');
    r = await sub(1, '3500', '10100'); // 2,8857142… → 2,8857
    assert.equal(r.correct, true);
    assert.equal(r.ratio, '2.8857');
    assert.equal(r.team.score, teamScore([{ idx: 1, lo: '3500', hi: '10100' }], { 1: '10080' }, 13).score);
    assert.equal(r.team.score, '52779.8272'); // (10 + 2,8857) · 2^12
    r = await sub(1, '100', '100000');
    assert.equal(r.ratio, '1000');
  });

  test('érvénytelen beadások nem fogyasztanak lapot', async () => {
    const code = await newGame();
    const a = await call('join_game', { p_code: code, p_name: 'A' });
    await call('admin_start_game', { p_key: ADMIN_KEY, p_code: code });
    const sub = (idx, lo, hi, token = a.token) => call('submit_answer', { p_code: code, p_token: token, p_idx: idx, p_lo: lo, p_hi: hi });
    await fails(sub(1, '900', '800'), 'E_MIN_GT_MAX');
    await fails(sub(1, '0', '800'), 'E_NOT_POSITIVE');
    await fails(sub(1, '-5', '800'), 'E_NOT_POSITIVE');
    await fails(sub(1, 'abc', '800'), 'E_BAD_NUMBER');
    await fails(sub(1, 'NaN', '800'), 'E_BAD_NUMBER');
    await fails(sub(1, 'Infinity', 'Infinity'), 'E_BAD_NUMBER');
    await fails(sub(1, '', '800'), 'E_BAD_NUMBER');
    await fails(sub(1, null, '800'), 'E_BAD_NUMBER');
    await fails(sub(1, '1e-200', '800'), 'E_OUT_OF_RANGE');
    await fails(sub(1, '1', '1e200'), 'E_OUT_OF_RANGE');
    await fails(sub(0, '1', '2'), 'E_BAD_QUESTION');
    await fails(sub(14, '1', '2'), 'E_BAD_QUESTION');
    await fails(sub(1, '1', '2', 'hamis-token'), 'E_TEAM_NOT_FOUND');
    const team = await call('get_team', { p_code: code, p_token: a.token });
    assert.equal(team.used, 0);
  });

  test('18 lap után nincs több beadás', async () => {
    const code = await newGame();
    const a = await call('join_game', { p_code: code, p_name: 'A' });
    await call('admin_start_game', { p_key: ADMIN_KEY, p_code: code });
    for (let i = 0; i < 18; i++) {
      await call('submit_answer', { p_code: code, p_token: a.token, p_idx: (i % 13) + 1, p_lo: '1', p_hi: '2' });
    }
    await fails(call('submit_answer', { p_code: code, p_token: a.token, p_idx: 1, p_lo: '1', p_hi: '1000' }), 'E_NO_SLIPS');
    const team = await call('get_team', { p_code: code, p_token: a.token });
    assert.equal(team.slips_left, 0);
  });

  test('párhuzamos beadások sem lépik túl a 18 lapot', async () => {
    const code = await newGame();
    const a = await call('join_game', { p_code: code, p_name: 'A' });
    await call('admin_start_game', { p_key: ADMIN_KEY, p_code: code });
    const results = await Promise.allSettled(
      Array.from({ length: 30 }, (_, i) => call('submit_answer', { p_code: code, p_token: a.token, p_idx: (i % 13) + 1, p_lo: '1', p_hi: '10' })),
    );
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 18);
    const { rows } = await pool.query(
      `select count(*)::int c from est.submissions s join est.teams t on t.id = s.team_id where t.token_hash = est.sha($1)`,
      [a.token],
    );
    assert.equal(rows[0].c, 18);
  });

  test('csapatok nem látják egymás tippjeit', async () => {
    const code = await newGame();
    const a = await call('join_game', { p_code: code, p_name: 'A' });
    const b = await call('join_game', { p_code: code, p_name: 'B' });
    await call('admin_start_game', { p_key: ADMIN_KEY, p_code: code });
    await call('submit_answer', { p_code: code, p_token: a.token, p_idx: 1, p_lo: '1.23456789123', p_hi: '9.87654321987' });
    const tb = await call('get_team', { p_code: code, p_token: b.token });
    assert.equal(tb.items.length, 0);
    const g = await call('get_game', { p_code: code });
    const text = JSON.stringify(g);
    assert.ok(!text.includes('1.23456789123') && !text.includes('9.87654321987'), 'a nyilvános állapotban nincs tipp');
    assert.ok(!text.includes('"10080"'), 'futás közben nincs megoldás');
    // token másik játékban nem érvényes
    const other = await newGame();
    await fails(call('get_team', { p_code: other, p_token: a.token }), 'E_TEAM_NOT_FOUND');
  });

  test('lejárt idő: automatikus zárás, megoldások felfedése', async () => {
    const code = await newGame();
    const a = await call('join_game', { p_code: code, p_name: 'A' });
    const b = await call('join_game', { p_code: code, p_name: 'B' });
    await call('admin_start_game', { p_key: ADMIN_KEY, p_code: code });
    await call('submit_answer', { p_code: code, p_token: a.token, p_idx: 3, p_lo: '11', p_hi: '23' });
    await call('submit_answer', { p_code: code, p_token: b.token, p_idx: 3, p_lo: '12', p_hi: '12' });
    await call('submit_answer', { p_code: code, p_token: b.token, p_idx: 1, p_lo: '1', p_hi: '2' });
    await expireGame(code);
    await fails(call('submit_answer', { p_code: code, p_token: a.token, p_idx: 1, p_lo: '800', p_hi: '900' }), 'E_TIME_UP');
    const g = await call('get_game', { p_code: code });
    assert.equal(g.status, 'finished');
    assert.equal(g.questions[0].answer, '10080');
    assert.equal(g.questions[1].answer, '18446744073709551616');
    assert.equal(g.questions[2].correct_teams, 2);
    assert.equal(g.questions[0].correct_teams, 0);
    // B: (10+1)·2^12, A: (10+2,0909)·2^12 → B nyer
    assert.deepEqual(
      g.teams.map((t) => [t.rank, t.name, t.score]),
      [
        [1, 'B', String(11 * 4096)],
        [2, 'A', '49524.3264'],
      ],
    );
    const lst = await call('admin_list_games', { p_key: ADMIN_KEY });
    assert.equal(lst.find((x) => x.code === code).status, 'finished');
  });

  test('korai befejezés a szervezőtől', async () => {
    const code = await newGame();
    const a = await call('join_game', { p_code: code, p_name: 'A' });
    await fails(call('admin_finish_game', { p_key: ADMIN_KEY, p_code: code }), 'E_NOT_STARTED');
    await call('admin_start_game', { p_key: ADMIN_KEY, p_code: code });
    const g = await call('admin_finish_game', { p_key: ADMIN_KEY, p_code: code });
    assert.equal(g.status, 'finished');
    assert.ok(new Date(g.ends_at) <= new Date(g.server_now));
    await fails(call('submit_answer', { p_code: code, p_token: a.token, p_idx: 1, p_lo: '800', p_hi: '900' }), 'E_TIME_UP');
  });

  test('egyenlő pontszám: azonos helyezés', async () => {
    const code = await newGame();
    await call('join_game', { p_code: code, p_name: 'B' });
    await call('join_game', { p_code: code, p_name: 'A' });
    const g = await call('get_game', { p_code: code });
    assert.deepEqual(g.teams.map((t) => [t.rank, t.name]), [[1, 'A'], [1, 'B']]);
  });

  test('játék törlése', async () => {
    const code = await newGame();
    await call('join_game', { p_code: code, p_name: 'A' });
    assert.equal(await call('admin_delete_game', { p_key: ADMIN_KEY, p_code: code }), true);
    await fails(call('get_game', { p_code: code }), 'E_GAME_NOT_FOUND');
  });
});

describe('eredménytábla (get_results)', () => {
  test('lobbyban és futás közben E_NOT_FINISHED', async () => {
    const code = await newGame();
    await call('join_game', { p_code: code, p_name: 'A' });
    await fails(call('get_results', { p_code: code }), 'E_NOT_FINISHED');
    await call('admin_start_game', { p_key: ADMIN_KEY, p_code: code });
    await fails(call('get_results', { p_code: code }), 'E_NOT_FINISHED');
    await fails(call('get_results', { p_code: 'NINCS' }), 'E_GAME_NOT_FOUND');
  });

  test('a játék végén: utolsó tipp kérdésenként, helyesség, próbálkozások, ranglista-sorrend', async () => {
    const code = await newGame();
    const a = await call('join_game', { p_code: code, p_name: 'A' });
    const b = await call('join_game', { p_code: code, p_name: 'B' });
    await call('admin_start_game', { p_key: ADMIN_KEY, p_code: code });
    const sub = (t, idx, lo, hi) => call('submit_answer', { p_code: code, p_token: t.token, p_idx: idx, p_lo: lo, p_hi: hi });
    await sub(a, 3, '1', '5'); // hibás, majd felülírva
    await sub(a, 3, '11', '23'); // q3 = 12: helyes, 23/11 = 2,0909
    await sub(a, 1, '1500', '4300'); // q1 = 10080: hibás
    await sub(b, 3, '12', '12');
    await sub(b, 2, '1', '2'); // hibás
    await call('admin_finish_game', { p_key: ADMIN_KEY, p_code: code });

    const res = await call('get_results', { p_code: code });
    const g = await call('get_game', { p_code: code });
    assert.equal(res.code, code);
    assert.equal(res.question_count, 13);
    assert.equal(res.questions.length, 13);
    assert.deepEqual(res.questions[0], { idx: 1, topic: g.questions[0].topic, text: g.questions[0].text, unit: g.questions[0].unit, answer: '10080' });
    assert.deepEqual(res.teams.map((t) => t.id), g.teams.map((t) => t.id), 'azonos sorrend a ranglistával');
    assert.deepEqual(res.teams.map((t) => [t.rank, t.name, t.score]), g.teams.map((t) => [t.rank, t.name, t.score]));
    const A = res.teams.find((t) => t.name === 'A');
    assert.deepEqual(A.cells, [
      { idx: 1, lo: '1500', hi: '4300', correct: false, ratio: '2.8666', attempts: 1 },
      { idx: 3, lo: '11', hi: '23', correct: true, ratio: '2.0909', attempts: 2 },
    ]);
    const B = res.teams.find((t) => t.name === 'B');
    assert.deepEqual(B.cells.map((c) => [c.idx, c.correct, c.attempts]), [[2, false, 1], [3, true, 1]]);
    assert.equal(A.used, 3);
    assert.equal(A.correct, 1);
  });

  test('lejárt idő után is elérhető, és anon hívhatja', async () => {
    const code = await newGame();
    await call('join_game', { p_code: code, p_name: 'A' });
    await call('admin_start_game', { p_key: ADMIN_KEY, p_code: code });
    await expireGame(code);
    const res = await call('get_results', { p_code: code });
    assert.deepEqual(res.teams.map((t) => [t.name, t.cells.length]), [['A', 0]]);
  });
});

describe('kereszt-ellenőrzés: SQL pontozás = JS referencia', () => {
  test('véletlen játékok, 10 csapat, 18 lap', async () => {
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const answers = {};
    // A pontos szöveges válaszokat az adatbázisból vesszük (a JSON.parse kerekítene).
    for (let round = 0; round < 3; round++) {
      const code = await newGame();
      const { rows } = await pool.query(
        `select q.idx, trim_scale(q.answer)::text a from est.questions q join est.games g on g.id = q.game_id where g.code = $1`,
        [code],
      );
      for (const r of rows) answers[r.idx] = r.a;
      const teams = [];
      for (let t = 0; t < 10; t++) teams.push(await call('join_game', { p_code: code, p_name: `T${t}` }));
      await call('admin_start_game', { p_key: ADMIN_KEY, p_code: code });
      const local = new Map(teams.map((t) => [t.token, []]));
      for (const t of teams) {
        const n = Math.floor(rnd() * 19);
        for (let k = 0; k < n; k++) {
          const idx = 1 + Math.floor(rnd() * 13);
          const ans = Number(answers[idx]);
          const lo = (ans * (0.2 + rnd() * 1.0)).toPrecision(6);
          const hi = (Number(lo) * (1 + rnd() * 20)).toPrecision(6);
          const res = await call('submit_answer', { p_code: code, p_token: t.token, p_idx: idx, p_lo: lo, p_hi: hi });
          assert.equal(res.ratio, ratio4(res.hi, res.lo));
          local.get(t.token).push({ idx, lo: res.lo, hi: res.hi });
        }
      }
      for (const t of teams) {
        const server = await call('get_team', { p_code: code, p_token: t.token });
        const ref = teamScore(local.get(t.token), answers, 13);
        assert.equal(server.score, ref.score, `${t.name} pontszám`);
        assert.equal(server.correct, ref.correct);
        assert.equal(server.used, ref.used);
      }
    }
  });
});
