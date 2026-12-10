// Ideiglenes PostgreSQL-fürt indítása a tesztekhez (initdb + pg_ctl), Supabase-szerű szerepkörökkel.
import { execFileSync } from 'node:child_process';
import { chmodSync, chownSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SCHEMA_PATH = path.resolve(here, '../../supabase/schema.sql');
export const ADMIN_KEY = 'teszt-szervezoi-kulcs-123456';

function findBin(name) {
  if (process.env.PG_BIN) return path.join(process.env.PG_BIN, name);
  const base = '/usr/lib/postgresql';
  if (existsSync(base)) {
    const versions = readdirSync(base).sort((a, b) => +b - +a);
    for (const v of versions) {
      const p = path.join(base, v, 'bin', name);
      if (existsSync(p)) return p;
    }
  }
  return name; // PATH
}

// A PostgreSQL nem fut rootként: rootként (pl. konténerben) a `postgres` felhasználóval indítjuk.
function run(bin, args) {
  if (process.getuid && process.getuid() === 0) {
    execFileSync('runuser', ['-u', 'postgres', '--', findBin(bin), ...args], { stdio: 'ignore' });
  } else {
    execFileSync(findBin(bin), args, { stdio: 'ignore' });
  }
}

export async function startPostgres() {
  const tmpRoot = mkdtempSync(path.join(tmpdir(), 'estimathon-pg-'));
  const data = path.join(tmpRoot, 'data');
  const port = 20000 + Math.floor(Math.random() * 20000);
  if (process.getuid && process.getuid() === 0) {
    const uid = +execFileSync('id', ['-u', 'postgres']).toString().trim();
    const gid = +execFileSync('id', ['-g', 'postgres']).toString().trim();
    chownSync(tmpRoot, uid, gid);
    chmodSync(tmpRoot, 0o755);
  }
  run('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-sync', '-E', 'UTF8', '--locale=C']);
  run('pg_ctl', ['-D', data, '-l', path.join(tmpRoot, 'log'), '-w', '-o', `-p ${port} -k ${tmpRoot} -c listen_addresses='' -c fsync=off`, 'start']);
  const config = { host: tmpRoot, port, user: 'postgres', database: 'postgres' };
  const pool = new pg.Pool({ ...config, max: 20 });
  // Supabase-ban létező szerepkörök
  await pool.query(`create role anon nologin; create role authenticated nologin;`);
  await pool.query(readFileSync(SCHEMA_PATH, 'utf8'));
  await pool.query(`insert into est.admin_keys (key_hash, label) values (est.sha($1), 'teszt')`, [ADMIN_KEY]);
  return {
    pool,
    config,
    async stop() {
      await pool.end();
      try {
        run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
      } finally {
        if (tmpRoot.includes('estimathon-pg-')) rmSync(tmpRoot, { recursive: true, force: true });
      }
    },
  };
}

/**
 * RPC hívás úgy, ahogy a PostgREST teszi: tranzakcióban, `anon` szerepkörrel,
 * névvel megadott paraméterekkel. Hibánál a PostgreSQL üzenetét (E_...) dobja.
 */
export async function rpc(pool, fn, args = {}) {
  if (!/^[a-z_]+$/.test(fn)) throw new Error('bad fn');
  const keys = Object.keys(args);
  for (const k of keys) if (!/^p_[a-z_]+$/.test(k)) throw new Error('bad arg ' + k);
  const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`;
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('set local role anon');
    const res = await client.query(sql, keys.map((k) => args[k]));
    await client.query('commit');
    return res.rows[0].r;
  } catch (e) {
    await client.query('rollback').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
