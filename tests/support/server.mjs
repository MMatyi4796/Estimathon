// Helyi tesztszerver: kiszolgálja a web/ mappát, és a Supabase REST API RPC-végpontját
// (POST /rest/v1/rpc/<fn>) a PostgREST-hez hasonlóan utánozza a helyi PostgreSQL-en.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rpc } from './pg.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(here, '../../web');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
export const TEST_KEY = 'sb_publishable_localtest';

export function startServer(pool, { port = 0 } = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      if (url.pathname.startsWith('/rest/v1/rpc/')) {
        if (req.headers.apikey !== TEST_KEY) {
          res.writeHead(401, { 'content-type': 'application/json' });
          return res.end('{"message":"Invalid API key"}');
        }
        if (req.headers.authorization) {
          // A publishable kulcs nem JWT; a valódi Supabase ezt nem várja Bearer-ként.
          res.writeHead(401, { 'content-type': 'application/json' });
          return res.end('{"message":"unexpected Authorization header"}');
        }
        const fn = url.pathname.slice('/rest/v1/rpc/'.length);
        let body = '';
        for await (const chunk of req) body += chunk;
        const args = body ? JSON.parse(body) : {};
        try {
          const r = await rpc(pool, fn, args);
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify(r));
        } catch (e) {
          res.writeHead(400, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ code: e.code || 'P0001', message: e.message, details: e.detail || null, hint: null }));
        }
      }
      if (url.pathname === '/config.js') {
        res.writeHead(200, { 'content-type': TYPES['.js'] });
        return res.end(`window.ESTIMATHON_CONFIG = { supabaseUrl: location.origin, supabaseKey: '${TEST_KEY}' };`);
      }
      let p = decodeURIComponent(url.pathname);
      if (p.endsWith('/')) p += 'index.html';
      const file = path.resolve(WEB, '.' + p);
      if (!file.startsWith(WEB)) {
        res.writeHead(403);
        return res.end();
      }
      const data = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
