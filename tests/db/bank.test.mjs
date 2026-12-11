// Kérdésbank és véletlen játék: a bank tartalma sosem kerül ki anon-nak.
import { test, before, after, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startPostgres, rpc, ADMIN_KEY } from '../support/pg.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const BANK_TEXT = readFileSync(path.resolve(here, '../fixtures/demo-bank.json'), 'utf8');
const BANK = JSON.parse(BANK_TEXT).questions;
const BIG = '1180591620717411303424';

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
const importBank = async (text = BANK_TEXT) =>
  (await pool.query(`select est.import_bank($1::jsonb, 'demo') as n`, [text])).rows[0].n;
const resetBank = () => pool.query('delete from est.question_bank');
const stats = () => call('admin_bank_stats', { p_key: ADMIN_KEY });
const randomGame = (args = {}) => call('admin_create_random_game', { p_key: ADMIN_KEY, ...args });
const gameQuestions = async (code) =>
  (await pool.query(
    `select q.idx, q.text, q.answer::text as answer, q.topic, q.bank_id
       from est.questions q join est.games g on g.id = q.game_id where g.code = $1 order by q.idx`,
    [code])).rows;

describe('import', () => {
  beforeEach(resetBank);

  test('beszúrja a kérdéseket, újraimportnál kihagyja a duplikátumokat', async () => {
    assert.equal(await importBank(), 26);
    assert.equal(await importBank(), 0);
    const extra = JSON.stringify([{ topic: 'Új', text: 'Hány láb egy yard?', answer: 3 }, BANK[0]]);
    assert.equal(await importBank(extra), 1);
    const { rows } = await pool.query('select count(*)::int as n from est.question_bank');
    assert.equal(rows[0].n, 27);
  });

  test('érvénytelen kérdésnél E_BAD_SET a kérdés sorszámával', async () => {
    const bad = (q) => JSON.stringify([{ text: 'Jó?', answer: 1 }, q]);
    for (const q of [{ text: '', answer: 1 }, { text: 'X', answer: 'abc' }, { text: 'X', answer: 0 }, { text: 'X', answer: -2 }, { text: 'X' }]) {
      await assert.rejects(importBank(bad(q)), (e) => {
        assert.match(e.message, /E_BAD_SET/);
        assert.match(e.detail, /^question 2/);
        return true;
      });
    }
    await assert.rejects(importBank('{"nincs": 1}'), /E_BAD_SET/);
  });

  test('a nagy szám pontos marad', async () => {
    await importBank();
    const { rows } = await pool.query(`select answer::text as a from est.question_bank where text like '%70 bites%'`);
    assert.equal(rows[0].a, BIG);
  });
});

describe('jogosultságok', () => {
  test('anon nem hívhatja az est.import_bank-ot, és nem olvashatja a bankot', async () => {
    const client = await pool.connect();
    try {
      await client.query('begin; set local role anon');
      await assert.rejects(client.query(`select est.import_bank('[]'::jsonb)`), /permission denied/);
      await client.query('rollback');
      await client.query('begin; set local role anon');
      await assert.rejects(client.query('select text from est.question_bank'), /permission denied/);
      await client.query('rollback');
    } finally {
      client.release();
    }
  });

  test('rossz kulcsra E_ADMIN', async () => {
    await fails(call('admin_bank_stats', { p_key: 'rossz-kulcs-12345' }), 'E_ADMIN');
    await fails(call('admin_create_random_game', { p_key: 'rossz-kulcs-12345' }), 'E_ADMIN');
    await fails(call('admin_create_random_game', { p_key: null }), 'E_ADMIN');
  });
});

describe('statisztika és véletlen játék', () => {
  beforeEach(async () => {
    await resetBank();
    await importBank();
  });

  test('statisztika: számok, kérdésszöveg nélkül', async () => {
    const s = await stats();
    assert.deepEqual(s, { active: 26, unused: 26, topics: new Set(BANK.map((q) => q.topic.toLowerCase())).size });
    const raw = JSON.stringify(s);
    for (const q of BANK) assert.ok(!raw.includes(q.text));
    await pool.query(`update est.question_bank set active = false where id = (select min(id) from est.question_bank)`);
    assert.equal((await stats()).active, 25);
  });

  test('13 kérdés, idx 1..13, a bankból, ismétlés nélkül, különböző témákkal', async () => {
    assert.ok((await stats()).topics >= 13);
    const r = await randomGame({ p_title: 'Véletlen' });
    assert.match(r.code, /^[A-Z2-9]{5}$/);
    assert.equal(r.question_count, 13);
    const qs = await gameQuestions(r.code);
    assert.deepEqual(qs.map((q) => q.idx), Array.from({ length: 13 }, (_, i) => i + 1));
    assert.equal(new Set(qs.map((q) => q.text)).size, 13);
    assert.equal(new Set(qs.map((q) => q.topic.toLowerCase())).size, 13);
    const texts = new Set(BANK.map((q) => q.text));
    assert.ok(qs.every((q) => texts.has(q.text) && q.bank_id));
    const g = (await pool.query(`select title, set_id, slips, duration_seconds from est.games where code = $1`, [r.code])).rows[0];
    assert.deepEqual(g, { title: 'Véletlen', set_id: 'bank', slips: 18, duration_seconds: 1800 });
  });

  test('két egymás utáni játék nem ismétel kérdést; a bank elfogy', async () => {
    const a = await gameQuestions((await randomGame()).code);
    const b = await gameQuestions((await randomGame()).code);
    const ids = new Set(a.map((q) => q.bank_id));
    assert.ok(b.every((q) => !ids.has(q.bank_id)));
    const s = await stats();
    assert.equal(s.unused, 0);
    const { rows } = await pool.query(`select count(*)::int n from est.question_bank where times_used = 1 and last_used_at is not null`);
    assert.equal(rows[0].n, 26);
  });

  test('E_BANK_TOO_SMALL, érvénytelen paraméterek', async () => {
    await fails(randomGame({ p_count: 27 }), 'E_BANK_TOO_SMALL');
    await fails(randomGame({ p_count: 0 }), 'E_BAD_SET');
    await fails(randomGame({ p_count: 31 }), 'E_BAD_SET');
    await fails(randomGame({ p_minutes: 0 }), 'E_BAD_DURATION');
    assert.equal((await randomGame({ p_count: 26 })).question_count, 26);
  });

  test('kevés téma esetén kitölti a maradékból', async () => {
    await pool.query(`update est.question_bank set topic = 'Ugyanaz'`);
    const r = await randomGame({ p_count: 5 });
    assert.equal(r.question_count, 5);
    assert.equal(new Set((await gameQuestions(r.code)).map((q) => q.text)).size, 5);
  });

  test('a pontos nagy válasz megmarad a játék kérdései között', async () => {
    const r = await randomGame({ p_count: 26 });
    const qs = await gameQuestions(r.code);
    assert.ok(qs.some((q) => q.answer === BIG));
    assert.ok(qs.some((q) => q.answer === '2.54'));
  });

  test('a játék játszható, és játék közben nincs benne megoldás', async () => {
    const r = await randomGame();
    const team = await call('join_game', { p_code: r.code, p_name: 'Bankosok' });
    await call('admin_start_game', { p_key: ADMIN_KEY, p_code: r.code });
    const g = await call('get_game', { p_code: r.code });
    assert.equal(g.status, 'running');
    assert.equal(g.questions.length, 13);
    assert.ok(g.questions.every((q) => q.answer === null || q.answer === undefined));
    const stored = (await gameQuestions(r.code))[0];
    const res = await call('submit_answer', { p_code: r.code, p_token: team.token, p_idx: 1, p_lo: stored.answer, p_hi: stored.answer });
    assert.equal(res.correct, true);
    // a get_game kimenetében sehol nincs a tárolt válasz mint "answer" kulcs
    assert.ok(!JSON.stringify(g).includes('"answer":"'));
  });
});
