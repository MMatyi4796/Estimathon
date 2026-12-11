// Vékony kliens a Supabase REST API RPC-végpontjaihoz (POST /rest/v1/rpc/<fn>).
// Minden adat és ellenőrzés a szerveren van; a kliens csak függvényeket hív.

function config() {
  const c = window.ESTIMATHON_CONFIG || {};
  if (!c.supabaseUrl || !c.supabaseKey || c.supabaseUrl.includes('YOUR-')) {
    const e = new Error('E_CONFIG');
    e.code = 'E_CONFIG';
    throw e;
  }
  return c;
}

export class ApiError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

export async function rpc(fn, args = {}) {
  const { supabaseUrl, supabaseKey } = config();
  const headers = { 'content-type': 'application/json', apikey: supabaseKey };
  // A régi (JWT alapú) anon kulcsot Bearer-ként is küldeni kell; az új publishable kulcsot nem.
  if (supabaseKey.startsWith('eyJ')) headers.authorization = `Bearer ${supabaseKey}`;
  let res;
  try {
    res = await fetch(`${supabaseUrl.replace(/\/$/, '')}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(args),
      cache: 'no-store',
    });
  } catch {
    throw new ApiError('E_NETWORK');
  }
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const msg = body && typeof body === 'object' ? body.message : String(body);
    const m = /^(E_[A-Z_]+)/.exec(msg || '');
    throw new ApiError(m ? m[1] : 'E_UNKNOWN', msg || `HTTP ${res.status}`);
  }
  return body;
}

export const api = {
  getGame: (code) => rpc('get_game', { p_code: code }),
  getResults: (code) => rpc('get_results', { p_code: code }),
  joinGame: (code, name) => rpc('join_game', { p_code: code, p_name: name }),
  getTeam: (code, token) => rpc('get_team', { p_code: code, p_token: token }),
  submit: (code, token, idx, lo, hi) => rpc('submit_answer', { p_code: code, p_token: token, p_idx: idx, p_lo: lo, p_hi: hi }),
  adminCheck: (key) => rpc('admin_check', { p_key: key }),
  adminCreate: (key, setText, title, minutes) =>
    rpc('admin_create_game', { p_key: key, p_set: setText, p_title: title || null, p_minutes: minutes }),
  adminBankStats: (key) => rpc('admin_bank_stats', { p_key: key }),
  adminCreateRandom: (key, title, minutes, count = 13) =>
    rpc('admin_create_random_game', { p_key: key, p_count: count, p_title: title || null, p_minutes: minutes }),
  adminList: (key) => rpc('admin_list_games', { p_key: key }),
  adminStart: (key, code) => rpc('admin_start_game', { p_key: key, p_code: code }),
  adminFinish: (key, code) => rpc('admin_finish_game', { p_key: key, p_code: code }),
  adminRemoveTeam: (key, code, teamId) => rpc('admin_remove_team', { p_key: key, p_code: code, p_team_id: teamId }),
  adminDelete: (key, code) => rpc('admin_delete_game', { p_key: key, p_code: code }),
};
