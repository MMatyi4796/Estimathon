// Helyi fejlesztői környezet: ideiglenes PostgreSQL + a web/ mappa kiszolgálása
// Supabase-szerű RPC végponttal. Használat: npm run serve  (PostgreSQL 14+ kell a gépen)
import { startPostgres, ADMIN_KEY } from '../tests/support/pg.mjs';
import { startServer } from '../tests/support/server.mjs';

const db = await startPostgres();
const server = await startServer(db.pool, { port: Number(process.env.PORT || 8080) });
const { port } = server.address();
console.log(`Estimathon helyben: http://127.0.0.1:${port}/admin.html`);
console.log(`Szervezői kulcs:    ${ADMIN_KEY}`);
console.log('Kilépés: Ctrl+C (az adatbázis törlődik)');
const stop = async () => {
  server.close();
  await db.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
