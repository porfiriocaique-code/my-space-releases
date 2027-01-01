-- ============================================================================
-- Fitness: passos do dia (iPhone), academia (rotinas e exercícios seus) e os
-- exercícios de cada treino de academia.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Passos e gasto do dia, vindos do app Saúde (Atalho ou exportação) ou à mão.
-- Uma linha por dia.
-- ---------------------------------------------------------------------------
create table public.daily_activity (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date        date not null,
  steps       integer not null default 0 check (steps between 0 and 300000),
  distance_m  numeric check (distance_m >= 0 and distance_m <= 500000),
  active_kcal integer check (active_kcal between 0 and 20000),
  flights     integer check (flights between 0 and 2000),
  source      text not null default 'manual' check (source in ('shortcut','health_export','manual')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (owner_id, date)
);
select public.myspace_secure_table('public.daily_activity');
grant select, insert, update, delete on public.daily_activity to authenticated;

-- ---------------------------------------------------------------------------
-- Chave do Atalho do iPhone: o Atalho não faz login, então manda uma chave
-- pessoal. Guardamos só o hash dela.
-- ---------------------------------------------------------------------------
create table public.health_tokens (
  owner_id   uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used  timestamptz
);
alter table public.health_tokens enable row level security;
alter table public.health_tokens force row level security;
create policy "owner_select" on public.health_tokens for select using (owner_id = auth.uid());
create policy "owner_delete" on public.health_tokens for delete using (owner_id = auth.uid());
grant select, delete on public.health_tokens to authenticated;

-- Gera (ou troca) a chave e devolve o texto dela uma única vez.
create or replace function public.create_health_token()
returns text language plpgsql security definer set search_path = public as $$
declare t text;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  t := 'ms_' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.health_tokens (owner_id, token_hash)
  values (auth.uid(), encode(sha256(convert_to(t, 'UTF8')), 'hex'))
  on conflict (owner_id) do update set token_hash = excluded.token_hash, created_at = now(), last_used = null;
  return t;
end $$;
revoke all on function public.create_health_token() from public, anon;
grant execute on function public.create_health_token() to authenticated;

-- Recebe os dias do Atalho. Aceita dois formatos:
--   1) simples: {"days":[{"date":"2026-12-29","steps":8123,"distance_m":5900,"active_kcal":310}]}
--      (ou um dia só: {"date":...,"steps":...})
--   2) o do app Health Auto Export: {"data":{"metrics":[{"name":"step_count","units":"count",
--      "data":[{"date":"2026-12-29 00:00:00 -0300","qty":8123}]}, ...]}}
-- Devolve quantos dias gravou.
create or replace function public.ingest_health(token text, payload jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare
  uid uuid;
  d record;
  n integer := 0;
  days jsonb;
begin
  select owner_id into uid from public.health_tokens
  where token_hash = encode(sha256(convert_to(coalesce(token, ''), 'UTF8')), 'hex');
  if uid is null then raise exception 'invalid token' using errcode = '28000'; end if;

  if payload ? 'days' then
    days := payload -> 'days';
  elsif payload ? 'date' then
    days := jsonb_build_array(payload);
  elsif payload #> '{data,metrics}' is not null then
    -- Health Auto Export: junta as métricas por dia.
    select coalesce(jsonb_agg(x), '[]'::jsonb) into days from (
      select jsonb_build_object(
        'date', left(p ->> 'date', 10),
        'steps', sum(case when m ->> 'name' = 'step_count' then (p ->> 'qty')::numeric end),
        'distance_m', sum(case when m ->> 'name' = 'walking_running_distance' then
          (p ->> 'qty')::numeric * case lower(coalesce(m ->> 'units', 'km')) when 'km' then 1000 when 'mi' then 1609.344 when 'm' then 1 else 1000 end end),
        'active_kcal', sum(case when m ->> 'name' = 'active_energy' then
          (p ->> 'qty')::numeric * case lower(coalesce(m ->> 'units', 'kcal')) when 'kj' then 0.239006 else 1 end end),
        'flights', sum(case when m ->> 'name' = 'flights_climbed' then (p ->> 'qty')::numeric end)
      ) as x
      from jsonb_array_elements(payload #> '{data,metrics}') m,
           jsonb_array_elements(m -> 'data') p
      group by left(p ->> 'date', 10)
    ) t;
  else
    raise exception 'unknown payload';
  end if;

  for d in select * from jsonb_array_elements(days) as e(v) loop
    continue when (d.v ->> 'date') !~ '^\d{4}-\d{2}-\d{2}$';
    insert into public.daily_activity (owner_id, date, steps, distance_m, active_kcal, flights, source)
    values (
      uid, (d.v ->> 'date')::date,
      least(300000, greatest(0, round(coalesce(nullif(d.v ->> 'steps', '')::numeric, 0))))::integer,
      case when nullif(d.v ->> 'distance_m', '') is null then null else least(500000, greatest(0, round((d.v ->> 'distance_m')::numeric))) end,
      case when nullif(d.v ->> 'active_kcal', '') is null then null else least(20000, greatest(0, round((d.v ->> 'active_kcal')::numeric)))::integer end,
      case when nullif(d.v ->> 'flights', '') is null then null else least(2000, greatest(0, round((d.v ->> 'flights')::numeric)))::integer end,
      'shortcut'
    )
    on conflict (owner_id, date) do update set
      steps = excluded.steps,
      distance_m = coalesce(excluded.distance_m, daily_activity.distance_m),
      active_kcal = coalesce(excluded.active_kcal, daily_activity.active_kcal),
      flights = coalesce(excluded.flights, daily_activity.flights),
      source = 'shortcut';
    n := n + 1;
  end loop;

  update public.health_tokens set last_used = now() where owner_id = uid;
  return n;
end $$;
revoke all on function public.ingest_health(text, jsonb) from public;
grant execute on function public.ingest_health(text, jsonb) to anon, authenticated;

-- O mesmo, com a chave no cabeçalho x-health-token e o JSON puro no corpo:
-- POST /rest/v1/rpc/health_ingest (é o que o Atalho e o Health Auto Export mandam).
create or replace function public.health_ingest(jsonb)
returns integer language plpgsql security definer set search_path = public as $$
begin
  return public.ingest_health(
    coalesce(current_setting('request.headers', true), '{}')::jsonb ->> 'x-health-token', $1);
end $$;
revoke all on function public.health_ingest(jsonb) from public;
grant execute on function public.health_ingest(jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Academia
-- ---------------------------------------------------------------------------
-- Exercícios que você cria (os da biblioteca vêm com o app).
create table public.gym_exercises (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 80),
  muscle     text not null check (char_length(muscle) between 1 and 30),
  equipment  text check (char_length(equipment) <= 30),
  kind       text not null default 'weight' check (kind in ('weight','bodyweight','time','cardio')),
  notes      text check (char_length(notes) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
select public.myspace_secure_table('public.gym_exercises');
grant select, insert, update, delete on public.gym_exercises to authenticated;

-- Rotinas (fichas de treino): exercícios com as séries planejadas.
create table public.gym_routines (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 60),
  exercises  jsonb not null default '[]'::jsonb,
  notes      text check (char_length(notes) <= 2000),
  position   integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
select public.myspace_secure_table('public.gym_routines');
grant select, insert, update, delete on public.gym_routines to authenticated;

-- Um treino de academia é uma atividade (sport = 'gym') com os exercícios feitos.
alter table public.workouts add column if not exists exercises jsonb;
