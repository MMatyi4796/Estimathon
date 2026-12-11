// A scripts/bank-sql.mjs kimenete: a JSON szó szerint kerül az SQL-be.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, '../../scripts/bank-sql.mjs');
const bank = path.resolve(here, '../fixtures/demo-bank.json');

test('SQL a demó bankból, szó szerint, a nagy számmal', () => {
  const sql = execFileSync('node', [script, bank], { encoding: 'utf8' });
  assert.ok(sql.startsWith('select est.import_bank($estimathon$'));
  assert.ok(sql.includes('1180591620717411303424'));
  assert.ok(sql.includes(readFileSync(bank, 'utf8')));
  assert.ok(sql.trimEnd().endsWith(`$estimathon$::jsonb, 'demo-bank');`));
});

test('a forrás megadható, és idézőjel-biztos', () => {
  const sql = execFileSync('node', [script, bank, "set'02"], { encoding: 'utf8' });
  assert.ok(sql.trimEnd().endsWith(`, 'set''02');`));
});

test('hibás bemenetre érthető hibával kilép', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bank-'));
  const tagged = path.join(dir, 'a.json');
  writeFileSync(tagged, '[{"text":"$estimathon$","answer":1}]');
  const bad = path.join(dir, 'b.json');
  writeFileSync(bad, '{nem json');
  for (const f of [tagged, bad]) {
    const r = spawnSync('node', [script, f], { encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Hiba/);
    assert.equal(r.stdout, '');
  }
});
