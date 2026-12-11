// Kérdéssor JSON-ból SQL-parancsot készít a rejtett kérdésbank feltöltéséhez:
//   node scripts/bank-sql.mjs kerdessor.json [forras]
// A fájl szövegét szó szerint illeszti be (nem íródik újra), így a nagy számok pontosak maradnak.
import { readFileSync } from 'node:fs';

const TAG = '$estimathon$';
const [, , file, sourceArg] = process.argv;
if (!file) {
  console.error('Használat: node scripts/bank-sql.mjs kerdessor.json [forras]');
  process.exit(1);
}
const text = readFileSync(file, 'utf8');
if (text.includes(TAG)) {
  console.error(`Hiba: a fájl tartalmazza a ${TAG} idézőjelet, nem illeszthető be biztonságosan.`);
  process.exit(1);
}
let js;
try {
  js = JSON.parse(text);
} catch (e) {
  console.error(`Hiba: a fájl nem érvényes JSON (${e.message}).`);
  process.exit(1);
}
const source = sourceArg ?? (js && !Array.isArray(js) ? js.set_id : null);
const lit = source ? `'${String(source).replaceAll("'", "''")}'` : 'null';
process.stdout.write(`select est.import_bank(${TAG}${text}${TAG}::jsonb, ${lit});\n`);
