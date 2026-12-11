-- =====================================================================
-- Estimathon – adatbázis séma és szerveroldali logika (Supabase / PostgreSQL)
--
-- Telepítés: Supabase → SQL Editor → az egész fájl bemásolása → Run.
-- Újrafuttatható: a függvényeket felülírja, a táblákat nem bántja.
--
-- Biztonsági modell:
--   * Minden tábla az `est` sémában van, amit a Data API nem lát
--     (nincs USAGE jog anon/authenticated számára). A helyes válaszok
--     így semmilyen API-n nem olvashatók ki a játék vége előtt.
--   * A kliens kizárólag a `public` sémában lévő SECURITY DEFINER
--     függvényeken (RPC) keresztül ér el adatot; ezek ellenőriznek,
--     pontoznak és csak a megengedett adatot adják vissza.
--   * Hibák: a függvények 'E_...' kódú üzenettel dobnak kivételt,
--     a frontend ezt fordítja le az adott nyelvre.
-- =====================================================================

create schema if not exists est;
revoke all on schema est from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on schema est from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on schema est from authenticated';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Táblák
-- ---------------------------------------------------------------------
create table if not exists est.admin_keys (
  key_hash   text primary key,
  label      text,
  created_at timestamptz not null default now()
);

create table if not exists est.games (
  id               uuid primary key default gen_random_uuid(),
  code             text not null unique,
  title            text not null,
  status           text not null default 'lobby'
                   check (status in ('lobby', 'running', 'finished')),
  duration_seconds int  not null default 1800 check (duration_seconds between 60 and 14400),
  slips            int  not null default 18 check (slips between 1 and 100),
  max_teams        int  not null default 10 check (max_teams between 1 and 100),
  set_id           text,
  started_at       timestamptz,
  ends_at          timestamptz,
  finished_at      timestamptz,
  created_at       timestamptz not null default now()
);

create table if not exists est.questions (
  game_id uuid not null references est.games(id) on delete cascade,
  idx     int  not null check (idx >= 1),
  topic   text,
  text    text not null,
  unit    text,
  answer  numeric not null check (answer > 0),
  primary key (game_id, idx)
);

-- Rejtett kérdésbank: csak SQL-en át töltjük (est.import_bank), a tartalmát
-- egyetlen nyilvánosan hívható függvény sem adja vissza.
create table if not exists est.question_bank (
  id           bigint generated always as identity primary key,
  topic        text,
  text         text not null,
  unit         text,
  answer       numeric not null check (answer > 0),
  sources      jsonb,
  notes        text,
  lang         text not null default 'hu',
  source_set   text,
  active       boolean not null default true,
  times_used   int not null default 0,
  last_used_at timestamptz,
  created_at   timestamptz not null default now()
);
create unique index if not exists question_bank_text_uq on est.question_bank (lower(text));

alter table est.questions add column if not exists bank_id bigint references est.question_bank(id) on delete set null;

create table if not exists est.teams (
  id         uuid primary key default gen_random_uuid(),
  game_id    uuid not null references est.games(id) on delete cascade,
  name       text not null,
  token_hash text not null unique,
  created_at timestamptz not null default now()
);
create unique index if not exists teams_game_name_uq on est.teams (game_id, lower(name));

create table if not exists est.submissions (
  id         bigint generated always as identity primary key,
  game_id    uuid not null references est.games(id) on delete cascade,
  team_id    uuid not null references est.teams(id) on delete cascade,
  idx        int  not null,
  lo         numeric not null,
  hi         numeric not null,
  is_correct boolean not null,
  ratio      numeric not null,           -- hi / lo, 4 tizedesjegyre lefelé vágva
  created_at timestamptz not null default now()
);
create index if not exists submissions_team_idx on est.submissions (team_id, idx, id desc);

-- Védővonal arra az esetre, ha a táblák valaha publikus sémába kerülnének.
alter table est.admin_keys  enable row level security;
alter table est.games       enable row level security;
alter table est.questions   enable row level security;
alter table est.question_bank enable row level security;
alter table est.teams       enable row level security;
alter table est.submissions enable row level security;

-- ---------------------------------------------------------------------
-- Belső segédfüggvények (est séma, kívülről nem hívhatók)
-- ---------------------------------------------------------------------
create or replace function est.sha(p text) returns text
language sql immutable as $$
  select encode(sha256(convert_to(coalesce(p, ''), 'UTF8')), 'hex')
$$;

-- A játék tényleges állapota: lejárt idő után 'finished', akkor is,
-- ha a szervező nem zárta le kézzel.
create or replace function est.eff_status(g est.games) returns text
language sql stable as $$
  select case
    when g.status = 'running' and g.ends_at is not null and now() >= g.ends_at then 'finished'
    else g.status
  end
$$;

create or replace function est.require_admin(p_key text) returns void
language plpgsql stable as $$
begin
  if p_key is null or length(p_key) < 8
     or not exists (select 1 from est.admin_keys where key_hash = est.sha(p_key)) then
    raise exception 'E_ADMIN';
  end if;
end $$;

create or replace function est.game_by_code(p_code text, p_lock boolean default false)
returns est.games
language plpgsql as $$
declare g est.games;
begin
  if p_lock then
    select * into g from est.games where code = upper(trim(p_code)) for update;
  else
    select * into g from est.games where code = upper(trim(p_code));
  end if;
  if not found then raise exception 'E_GAME_NOT_FOUND'; end if;
  return g;
end $$;

create or replace function est.team_by_token(p_game uuid, p_token text, p_lock boolean default false)
returns est.teams
language plpgsql as $$
declare t est.teams;
begin
  if p_lock then
    select * into t from est.teams
     where game_id = p_game and token_hash = est.sha(p_token) for update;
  else
    select * into t from est.teams
     where game_id = p_game and token_hash = est.sha(p_token);
  end if;
  if not found then raise exception 'E_TEAM_NOT_FOUND'; end if;
  return t;
end $$;

-- Szöveg → numeric, Estimathon tartomány-ellenőrzéssel.
create or replace function est.parse_positive(p text) returns numeric
language plpgsql immutable as $$
declare v numeric;
begin
  if p is null or length(trim(p)) = 0 or length(p) > 80 then
    raise exception 'E_BAD_NUMBER';
  end if;
  begin
    v := trim(p)::numeric;
  exception when others then
    raise exception 'E_BAD_NUMBER';
  end;
  if v::text in ('NaN', 'Infinity', '-Infinity') then
    raise exception 'E_BAD_NUMBER';
  end if;
  if v <= 0 then raise exception 'E_NOT_POSITIVE'; end if;
  if v < 1e-100 or v > 1e100 then raise exception 'E_OUT_OF_RANGE'; end if;
  return v;
end $$;

-- Numeric → szöveg, felesleges nullák nélkül (pl. 828.000 → 828).
create or replace function est.num_text(v numeric) returns text
language sql immutable as $$
  select case when v is null then null else trim_scale(v)::text end
$$;

-- Csapat pontszáma a hivatalos szabály szerint:
--   (10 + Σ max/min, 4 tizedesjegyre lefelé vágva, a helyes intervallumokra)
--   × 2^(kérdések − helyesek)
-- Csak az utolsó beadás számít kérdésenként; a megválaszolatlan kérdés hibás.
create or replace function est.team_score(p_team uuid, p_n int)
returns table (score numeric, correct int, answered int, used int)
language sql stable as $$
  with latest as (
    select distinct on (s.idx) s.idx, s.is_correct, s.ratio
      from est.submissions s
     where s.team_id = p_team
     order by s.idx, s.id desc
  ), agg as (
    select count(*) filter (where is_correct)::int                     as correct,
           count(*)::int                                               as answered,
           coalesce(sum(ratio) filter (where is_correct), 0)::numeric as ratio_sum
      from latest
  )
  select (10 + a.ratio_sum) * ((1::bigint << greatest(p_n - a.correct, 0))::numeric),
         a.correct,
         a.answered,
         (select count(*)::int from est.submissions where team_id = p_team)
    from agg a
$$;

create or replace function est.leaderboard(g est.games) returns jsonb
language sql stable as $$
  with n as (select count(*)::int as n from est.questions where game_id = g.id),
  rows as (
    select t.id, t.name, t.created_at, sc.score, sc.correct, sc.answered, sc.used
      from est.teams t
      cross join n
      cross join lateral est.team_score(t.id, n.n) sc
     where t.game_id = g.id
  ), ranked as (
    select *, rank() over (order by score asc, correct desc) as rnk from rows
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'name', name, 'rank', rnk,
           'score', est.num_text(score), 'correct', correct,
           'answered', answered, 'used', used)
         order by rnk, lower(name)), '[]'::jsonb)
    from ranked
$$;

create or replace function est.team_state(g est.games, t est.teams) returns jsonb
language sql stable as $$
  with n as (select count(*)::int as n from est.questions where game_id = g.id),
  latest as (
    select distinct on (s.idx) s.idx, s.lo, s.hi, s.is_correct, s.ratio, s.created_at
      from est.submissions s
     where s.team_id = t.id
     order by s.idx, s.id desc
  ), attempts as (
    select idx, count(*)::int as c from est.submissions where team_id = t.id group by idx
  )
  select jsonb_build_object(
    'team_id', t.id,
    'name', t.name,
    'slips', g.slips,
    'used', sc.used,
    'slips_left', greatest(g.slips - sc.used, 0),
    'score', est.num_text(sc.score),
    'correct', sc.correct,
    'answered', sc.answered,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'idx', l.idx, 'lo', est.num_text(l.lo), 'hi', est.num_text(l.hi),
               'correct', l.is_correct, 'ratio', est.num_text(l.ratio),
               'attempts', a.c, 'at', l.created_at) order by l.idx)
        from latest l join attempts a using (idx)), '[]'::jsonb)
  )
  from n cross join lateral est.team_score(t.id, n.n) sc
$$;

create or replace function est.random_code() returns text
language plpgsql volatile as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  c text := '';
begin
  for i in 1..5 loop
    c := c || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
  end loop;
  return c;
end $$;

-- Kérdések betöltése a rejtett bankba (csak SQL-ből, szervezőként/Claude-dal futtatva).
-- p_set: kérdéssor tömbként vagy {"questions": [...]} objektumként, ugyanazokkal a
-- mezőkkel, mint a játék JSON-ja. Ami már a bankban van (szöveg szerint), azt kihagyja.
-- Visszatérés: a ténylegesen beszúrt kérdések száma.
create or replace function est.import_bank(p_set jsonb, p_source text default null) returns int
language plpgsql volatile as $$
declare
  qs jsonb; q jsonb; i int := 0; n int := 0; c int; ans numeric;
begin
  qs := case jsonb_typeof(p_set) when 'array' then p_set when 'object' then p_set->'questions' end;
  if qs is null or jsonb_typeof(qs) <> 'array' then
    raise exception 'E_BAD_SET';
  end if;
  for q in select value from jsonb_array_elements(qs) loop
    i := i + 1;
    if coalesce(trim(q->>'text'), '') = '' then
      raise exception 'E_BAD_SET' using detail = 'question ' || i || ': text';
    end if;
    begin
      ans := (q->>'answer')::numeric;
    exception when others then
      raise exception 'E_BAD_SET' using detail = 'question ' || i || ': answer';
    end;
    if ans is null or ans <= 0 then
      raise exception 'E_BAD_SET' using detail = 'question ' || i || ': answer must be positive';
    end if;
    insert into est.question_bank (topic, text, unit, answer, sources, notes, lang, source_set)
    values (q->>'topic', q->>'text', q->>'unit', ans, q->'sources', q->>'notes',
            coalesce(nullif(p_set->>'language', ''), 'hu'),
            coalesce(p_source, case when jsonb_typeof(p_set) = 'object' then p_set->>'set_id' end))
    on conflict (lower(text)) do nothing;
    get diagnostics c = row_count;
    n := n + c;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------
-- Nyilvános RPC-k (bárki hívhatja a játékkóddal)
-- ---------------------------------------------------------------------

-- Játék nyilvános állapota: ranglista, időzítő, kérdések (indulás után),
-- megoldások (csak a játék vége után). Tippek soha nincsenek benne.
create or replace function public.get_game(p_code text) returns jsonb
language plpgsql stable security definer
set search_path = est, pg_catalog, pg_temp as $$
declare
  g est.games;
  st text;
  qs jsonb := null;
begin
  g := est.game_by_code(p_code);
  st := est.eff_status(g);
  if st in ('running', 'finished') then
    select jsonb_agg(jsonb_build_object(
             'idx', q.idx, 'topic', q.topic, 'text', q.text, 'unit', q.unit,
             'answer', case when st = 'finished' then est.num_text(q.answer) end,
             'correct_teams', case when st = 'finished' then (
                select count(*) from (
                  select distinct on (s.team_id) s.is_correct
                    from est.submissions s
                   where s.game_id = g.id and s.idx = q.idx
                   order by s.team_id, s.id desc) x
                 where x.is_correct) end)
           order by q.idx)
      into qs
      from est.questions q where q.game_id = g.id;
  end if;
  return jsonb_build_object(
    'code', g.code,
    'title', g.title,
    'status', st,
    'server_now', now(),
    'started_at', g.started_at,
    'ends_at', g.ends_at,
    'duration_seconds', g.duration_seconds,
    'slips', g.slips,
    'max_teams', g.max_teams,
    'question_count', (select count(*) from est.questions where game_id = g.id),
    'teams', est.leaderboard(g),
    'questions', qs
  );
end $$;

-- Eredménytábla (csapatok × kérdések): csak a játék vége után, mert addig a csapatok
-- tippjei titkosak. Csapatonként kérdésenként az utolsó beadás; csak a megválaszolt
-- kérdéseknél van cella. A csapatok sorrendje a ranglistáé.
create or replace function public.get_results(p_code text) returns jsonb
language plpgsql stable security definer
set search_path = est, pg_catalog, pg_temp as $$
declare g est.games;
begin
  g := est.game_by_code(p_code);
  if est.eff_status(g) <> 'finished' then raise exception 'E_NOT_FINISHED'; end if;
  return jsonb_build_object(
    'code', g.code,
    'title', g.title,
    'question_count', (select count(*) from est.questions where game_id = g.id),
    'questions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'idx', q.idx, 'topic', q.topic, 'text', q.text, 'unit', q.unit,
               'answer', est.num_text(q.answer)) order by q.idx)
        from est.questions q where q.game_id = g.id), '[]'::jsonb),
    'teams', coalesce((
      select jsonb_agg(lb.e || jsonb_build_object('cells', coalesce((
               select jsonb_agg(jsonb_build_object(
                        'idx', l.idx, 'lo', est.num_text(l.lo), 'hi', est.num_text(l.hi),
                        'correct', l.is_correct, 'ratio', est.num_text(l.ratio),
                        'attempts', (select count(*) from est.submissions s2
                                      where s2.team_id = l.team_id and s2.idx = l.idx)) order by l.idx)
                 from (select distinct on (s.idx) s.idx, s.team_id, s.lo, s.hi, s.is_correct, s.ratio
                         from est.submissions s
                        where s.team_id = (lb.e->>'id')::uuid
                        order by s.idx, s.id desc) l), '[]'::jsonb))
             order by lb.ord)
        from jsonb_array_elements(est.leaderboard(g)) with ordinality as lb(e, ord)), '[]'::jsonb));
end $$;

create or replace function public.join_game(p_code text, p_name text) returns jsonb
language plpgsql volatile security definer
set search_path = est, pg_catalog, pg_temp as $$
declare
  g est.games;
  nm text := regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g');
  tok text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  tid uuid;
begin
  g := est.game_by_code(p_code, true);   -- zárolás: a létszámellenőrzés legyen atomi
  if est.eff_status(g) <> 'lobby' then raise exception 'E_GAME_STARTED'; end if;
  if length(nm) < 1 or length(nm) > 30 then raise exception 'E_NAME_INVALID'; end if;
  if (select count(*) from est.teams where game_id = g.id) >= g.max_teams then
    raise exception 'E_GAME_FULL';
  end if;
  if exists (select 1 from est.teams where game_id = g.id and lower(name) = lower(nm)) then
    raise exception 'E_NAME_TAKEN';
  end if;
  insert into est.teams (game_id, name, token_hash)
  values (g.id, nm, est.sha(tok)) returning id into tid;
  return jsonb_build_object('team_id', tid, 'name', nm, 'token', tok, 'code', g.code);
end $$;

create or replace function public.get_team(p_code text, p_token text) returns jsonb
language plpgsql stable security definer
set search_path = est, pg_catalog, pg_temp as $$
declare g est.games; t est.teams;
begin
  g := est.game_by_code(p_code);
  t := est.team_by_token(g.id, p_token);
  return est.team_state(g, t);
end $$;

create or replace function public.submit_answer(
  p_code text, p_token text, p_idx int, p_lo text, p_hi text) returns jsonb
language plpgsql volatile security definer
set search_path = est, pg_catalog, pg_temp as $$
declare
  g est.games; t est.teams;
  lo numeric; hi numeric; ans numeric;
  ok boolean; r numeric; used int;
begin
  g := est.game_by_code(p_code);
  t := est.team_by_token(g.id, p_token, true);   -- zárolás: a 18 lap ne fogyhasson túl párhuzamosan
  if g.status = 'lobby' then raise exception 'E_NOT_STARTED'; end if;
  if est.eff_status(g) <> 'running' then raise exception 'E_TIME_UP'; end if;

  select answer into ans from est.questions where game_id = g.id and idx = p_idx;
  if not found then raise exception 'E_BAD_QUESTION'; end if;

  select count(*) into used from est.submissions where team_id = t.id;
  if used >= g.slips then raise exception 'E_NO_SLIPS'; end if;

  lo := est.parse_positive(p_lo);
  hi := est.parse_positive(p_hi);
  if lo > hi then raise exception 'E_MIN_GT_MAX'; end if;

  ok := lo <= ans and ans <= hi;
  -- max/min 4 tizedesjegyre lefelé vágva, pontosan: div() egész osztás, így nincs
  -- kerekítés (a sima hi/lo a numeric osztás korlátos pontossága miatt kerekíthetne).
  r  := div(hi * 10000, lo) / 10000;
  insert into est.submissions (game_id, team_id, idx, lo, hi, is_correct, ratio)
  values (g.id, t.id, p_idx, lo, hi, ok, r);

  return jsonb_build_object(
    'idx', p_idx, 'correct', ok, 'ratio', est.num_text(r),
    'lo', est.num_text(lo), 'hi', est.num_text(hi),
    'team', est.team_state(g, t));
end $$;

-- ---------------------------------------------------------------------
-- Szervezői (admin) RPC-k – mind a szervezői kulcsot kérik
-- ---------------------------------------------------------------------
create or replace function public.admin_check(p_key text) returns boolean
language plpgsql stable security definer
set search_path = est, pg_catalog, pg_temp as $$
begin
  perform est.require_admin(p_key);
  return true;
end $$;

-- p_set: a kérdéssor JSON SZÖVEGKÉNT, hogy a nagy számok (pl. 43252003274489856000)
-- pontosan, kerekítés nélkül kerüljenek az adatbázisba.
create or replace function public.admin_create_game(
  p_key text, p_set text, p_title text default null, p_minutes int default 30) returns jsonb
language plpgsql volatile security definer
set search_path = est, pg_catalog, pg_temp as $$
declare
  js jsonb; q jsonb; qs jsonb;
  gid uuid; c text; i int := 0; ans numeric; slips int;
begin
  perform est.require_admin(p_key);
  begin
    js := p_set::jsonb;
  exception when others then
    raise exception 'E_BAD_SET';
  end;
  qs := case jsonb_typeof(js) when 'array' then js when 'object' then js->'questions' end;
  if qs is null or jsonb_typeof(qs) <> 'array'
     or jsonb_array_length(qs) < 1 or jsonb_array_length(qs) > 30 then
    raise exception 'E_BAD_SET';
  end if;
  if p_minutes is null or p_minutes < 1 or p_minutes > 240 then
    raise exception 'E_BAD_DURATION';
  end if;
  slips := coalesce(nullif(js #>> '{rules,slips}', '')::int, 18);

  loop
    c := est.random_code();
    exit when not exists (select 1 from est.games where code = c);
  end loop;

  insert into est.games (code, title, duration_seconds, slips, set_id)
  values (c,
          coalesce(nullif(trim(p_title), ''), js->>'title', js->>'set_id', 'Estimathon'),
          p_minutes * 60, slips, js->>'set_id')
  returning id into gid;

  for q in select value from jsonb_array_elements(qs) loop
    i := i + 1;
    if coalesce(trim(q->>'text'), '') = '' then
      raise exception 'E_BAD_SET' using detail = 'question ' || i || ': text';
    end if;
    begin
      ans := (q->>'answer')::numeric;
    exception when others then
      raise exception 'E_BAD_SET' using detail = 'question ' || i || ': answer';
    end;
    if ans is null or ans <= 0 then
      raise exception 'E_BAD_SET' using detail = 'question ' || i || ': answer must be positive';
    end if;
    insert into est.questions (game_id, idx, topic, text, unit, answer)
    values (gid, i, q->>'topic', q->>'text', q->>'unit', ans);
  end loop;

  return jsonb_build_object('code', c, 'question_count', i);
end $$;

-- Véletlen kérdéssor a rejtett bankból: a szervező sem látja előre a kérdéseket.
-- Előnyben a legkevesebbszer használt kérdések, lehetőleg különböző témákból.
create or replace function public.admin_create_random_game(
  p_key text, p_count int default 13, p_title text default null, p_minutes int default 30) returns jsonb
language plpgsql volatile security definer
set search_path = est, pg_catalog, pg_temp as $$
declare
  gid uuid; c text; ids bigint[]; b est.question_bank; i int := 0;
begin
  perform est.require_admin(p_key);
  if p_count is null or p_count < 1 or p_count > 30 then raise exception 'E_BAD_SET'; end if;
  if p_minutes is null or p_minutes < 1 or p_minutes > 240 then raise exception 'E_BAD_DURATION'; end if;
  perform pg_advisory_xact_lock(hashtext('est.question_bank'));
  if (select count(*) from est.question_bank where active) < p_count then
    raise exception 'E_BANK_TOO_SMALL';
  end if;

  -- Elsőbbség: a legkevesebbszer használt kérdés; azonos használtságnál az, amelyik
  -- a saját témájában a "legelső" (így lehetőleg minden téma csak egyszer szerepel),
  -- a többi sorrend véletlen. Ha kevés a téma, a későbbi sorszámúak töltik ki a helyet.
  select coalesce(array_agg(id), '{}') into ids from (
    select id from (
      select id, times_used,
             row_number() over (partition by lower(coalesce(topic, '')) order by times_used, random()) as rn
        from est.question_bank where active) x
     order by times_used, rn, random()
     limit p_count) y;

  loop
    c := est.random_code();
    exit when not exists (select 1 from est.games where code = c);
  end loop;
  insert into est.games (code, title, duration_seconds, slips, set_id)
  values (c, coalesce(nullif(trim(p_title), ''), 'Estimathon'), p_minutes * 60, 18, 'bank')
  returning id into gid;

  for b in select * from est.question_bank where id = any (ids) order by random() loop
    i := i + 1;
    insert into est.questions (game_id, idx, topic, text, unit, answer, bank_id)
    values (gid, i, b.topic, b.text, b.unit, b.answer, b.id);
  end loop;
  update est.question_bank set times_used = times_used + 1, last_used_at = now()
   where id = any (ids);

  return jsonb_build_object('code', c, 'question_count', i);
end $$;

-- A bank mérete; a kérdések tartalmát sosem adja vissza.
create or replace function public.admin_bank_stats(p_key text) returns jsonb
language plpgsql stable security definer
set search_path = est, pg_catalog, pg_temp as $$
begin
  perform est.require_admin(p_key);
  return jsonb_build_object(
    'active', (select count(*) from est.question_bank where active),
    'unused', (select count(*) from est.question_bank where active and times_used = 0),
    'topics', (select count(distinct lower(topic)) from est.question_bank where active));
end $$;

create or replace function public.admin_list_games(p_key text) returns jsonb
language plpgsql stable security definer
set search_path = est, pg_catalog, pg_temp as $$
begin
  perform est.require_admin(p_key);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'code', g.code, 'title', g.title, 'status', est.eff_status(g),
             'created_at', g.created_at, 'started_at', g.started_at,
             'teams', (select count(*) from est.teams t where t.game_id = g.id),
             'question_count', (select count(*) from est.questions q where q.game_id = g.id))
           order by g.created_at desc)
      from est.games g), '[]'::jsonb);
end $$;

create or replace function public.admin_start_game(p_key text, p_code text) returns jsonb
language plpgsql volatile security definer
set search_path = est, pg_catalog, pg_temp as $$
declare g est.games;
begin
  perform est.require_admin(p_key);
  g := est.game_by_code(p_code, true);
  if g.status <> 'lobby' then raise exception 'E_ALREADY_STARTED'; end if;
  if not exists (select 1 from est.teams where game_id = g.id) then
    raise exception 'E_NO_TEAMS';
  end if;
  update est.games
     set status = 'running', started_at = now(),
         ends_at = now() + make_interval(secs => duration_seconds)
   where id = g.id;
  return public.get_game(p_code);
end $$;

create or replace function public.admin_finish_game(p_key text, p_code text) returns jsonb
language plpgsql volatile security definer
set search_path = est, pg_catalog, pg_temp as $$
declare g est.games;
begin
  perform est.require_admin(p_key);
  g := est.game_by_code(p_code, true);
  if g.status = 'lobby' then raise exception 'E_NOT_STARTED'; end if;
  update est.games
     set status = 'finished',
         finished_at = coalesce(finished_at, least(now(), ends_at)),
         ends_at = least(ends_at, now())
   where id = g.id;
  return public.get_game(p_code);
end $$;

create or replace function public.admin_remove_team(p_key text, p_code text, p_team_id uuid) returns jsonb
language plpgsql volatile security definer
set search_path = est, pg_catalog, pg_temp as $$
declare g est.games;
begin
  perform est.require_admin(p_key);
  g := est.game_by_code(p_code, true);
  if g.status <> 'lobby' then raise exception 'E_ALREADY_STARTED'; end if;
  delete from est.teams where id = p_team_id and game_id = g.id;
  return public.get_game(p_code);
end $$;

create or replace function public.admin_delete_game(p_key text, p_code text) returns boolean
language plpgsql volatile security definer
set search_path = est, pg_catalog, pg_temp as $$
declare g est.games;
begin
  perform est.require_admin(p_key);
  g := est.game_by_code(p_code, true);
  delete from est.games where id = g.id;
  return true;
end $$;

-- ---------------------------------------------------------------------
-- Jogosultságok: csak a nyilvános RPC-k hívhatók
-- ---------------------------------------------------------------------
revoke all on all functions in schema est from public;
revoke all on all tables in schema est from public;

do $$
declare
  fn text;
  fns text[] := array[
    'public.get_game(text)',
    'public.get_results(text)',
    'public.join_game(text, text)',
    'public.get_team(text, text)',
    'public.submit_answer(text, text, int, text, text)',
    'public.admin_check(text)',
    'public.admin_create_game(text, text, text, int)',
    'public.admin_create_random_game(text, int, text, int)',
    'public.admin_bank_stats(text)',
    'public.admin_list_games(text)',
    'public.admin_start_game(text, text)',
    'public.admin_finish_game(text, text)',
    'public.admin_remove_team(text, text, uuid)',
    'public.admin_delete_game(text, text)'
  ];
  r text;
begin
  foreach fn in array fns loop
    execute format('revoke all on function %s from public', fn);
    foreach r in array array['anon', 'authenticated'] loop
      if exists (select 1 from pg_roles where rolname = r) then
        execute format('grant execute on function %s to %I', fn, r);
      end if;
    end loop;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- Szervezői kulcs beállítása (egyszer, a telepítés után, KÜLÖN futtatva):
--
--   insert into est.admin_keys (key_hash, label)
--   values (est.sha('IDE-A-HOSSZU-TITKOS-KULCS'), 'Matyi');
--
-- A kulcsot csak hash-ként tároljuk. Legalább 16 karakter legyen.
-- ---------------------------------------------------------------------

-- ---------------------------------------------------------------------
-- Kérdésbank feltöltése (SQL Editorban vagy a Supabase-összekötőn át, a publikus
-- felületen soha). A kérdéssor JSON-ja szó szerint kerül a dollár-idézők közé,
-- hogy a nagy számok pontosak maradjanak:
--
--   select est.import_bank($json$ ...kérdéssor JSON... $json$::jsonb, 'set-02');
--
-- Kész SQL-t készít belőle: node scripts/bank-sql.mjs kerdessor.json [forras]
-- Már meglévő kérdést (azonos szöveg) kihagy; a visszatérés a beszúrtak száma.
-- ---------------------------------------------------------------------
