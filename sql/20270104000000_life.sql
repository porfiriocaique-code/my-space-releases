-- My Space: plano da semana, wishlist, pessoas, tempo livre, jogos e idiomas.
-- Pode rodar mais de uma vez: só cria o que ainda não existe.

create or replace function public.myspace_secure_once(tbl regclass)
returns void language plpgsql as $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = split_part(tbl::text, '.', 2) and policyname = 'owner_select') then
    perform public.myspace_secure_table(tbl);
  end if;
end $$;

-- Plano da semana: o que se repete em dias da semana e vira check nesses dias.
create table if not exists public.week_plan (
  id             uuid primary key default gen_random_uuid(),
  owner_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title          text not null check (char_length(title) between 1 and 80),
  kind           text not null default 'custom' check (kind in ('gym','activity','custom')),
  weekdays       smallint[] not null default '{}',
  every_weeks    smallint not null default 1 check (every_weeks between 1 and 8),
  anchor_date    date not null default current_date,
  time           text check (time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  duration_min   integer check (duration_min between 1 and 1440),
  gym_routine_id uuid,
  sport          text check (char_length(sport) <= 30),
  color          text check (char_length(color) <= 20),
  notes          text check (char_length(notes) <= 1000),
  active         boolean not null default true,
  position       integer not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
select public.myspace_secure_once('public.week_plan');
grant select, insert, update, delete on public.week_plan to authenticated;

create table if not exists public.plan_checks (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  plan_id    uuid not null references public.week_plan(id) on delete cascade,
  date       date not null,
  status     text not null default 'done' check (status in ('done','skipped')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, plan_id, date)
);
select public.myspace_secure_once('public.plan_checks');
grant select, insert, update, delete on public.plan_checks to authenticated;

-- Wishlist: o que você precisa comprar e o que você quer.
create table if not exists public.wish_items (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title        text not null check (char_length(title) between 1 and 120),
  list         text not null default 'want' check (list in ('need','want')),
  status       text not null default 'open' check (status in ('open','bought','dropped')),
  url          text check (char_length(url) <= 2000),
  store        text check (char_length(store) <= 60),
  price_cents  bigint check (price_cents >= 0),
  priority     smallint not null default 2 check (priority between 1 and 3),
  category     text check (char_length(category) <= 40),
  image_url    text check (char_length(image_url) <= 2000),
  notes        text check (char_length(notes) <= 2000),
  target_date  date,
  bought_on    date,
  paid_cents   bigint check (paid_cents >= 0),
  position     integer not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
select public.myspace_secure_once('public.wish_items');
grant select, insert, update, delete on public.wish_items to authenticated;

-- Pessoas e o registro de como você se relaciona com elas.
create table if not exists public.people (
  id                 uuid primary key default gen_random_uuid(),
  owner_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name               text not null check (char_length(name) between 1 and 80),
  circle             text not null default 'friend' check (circle in ('family','friend','partner','work','other')),
  birthday           text check (birthday ~ '^([0-9]{4}-)?[0-1][0-9]-[0-3][0-9]$'),
  contact_every_days integer check (contact_every_days between 1 and 730),
  notes              text check (char_length(notes) <= 4000),
  remember           text check (char_length(remember) <= 4000),
  favorite           boolean not null default false,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
select public.myspace_secure_once('public.people');
grant select, insert, update, delete on public.people to authenticated;

create table if not exists public.person_interactions (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  person_id  uuid not null references public.people(id) on delete cascade,
  date       date not null,
  kind       text not null default 'talk' check (kind in ('talk','call','message','meet','help','gift','other')),
  depth      smallint not null default 2 check (depth between 1 and 3),
  notes      text check (char_length(notes) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
select public.myspace_secure_once('public.person_interactions');
grant select, insert, update, delete on public.person_interactions to authenticated;

-- Tempo livre: o que você fez e por quanto tempo.
create table if not exists public.free_time_logs (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date       date not null,
  category   text not null check (char_length(category) between 1 and 30),
  minutes    integer not null check (minutes between 1 and 1440),
  title      text check (char_length(title) <= 120),
  notes      text check (char_length(notes) <= 1000),
  worth      smallint check (worth between 1 and 3),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
select public.myspace_secure_once('public.free_time_logs');
grant select, insert, update, delete on public.free_time_logs to authenticated;

-- Jogos (do Backloggd ou seus).
create table if not exists public.games (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title       text not null check (char_length(title) between 1 and 200),
  status      text not null default 'backlog' check (status in ('playing','played','completed','backlog','wishlist','abandoned')),
  platform    text check (char_length(platform) <= 60),
  rating      numeric(2,1) check (rating between 0 and 5),
  cover_url   text check (char_length(cover_url) <= 2000),
  started_on  date,
  finished_on date,
  hours       numeric(7,1) check (hours >= 0),
  notes       text check (char_length(notes) <= 4000),
  external_id text check (char_length(external_id) <= 200),
  source      text not null default 'manual' check (source in ('backloggd','manual')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
select public.myspace_secure_once('public.games');
grant select, insert, update, delete on public.games to authenticated;

-- Idiomas: aulas, conversas e prática (o que mais importa é quanto você falou).
create table if not exists public.lang_sessions (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  language     text not null default 'en' check (char_length(language) between 2 and 10),
  date         date not null,
  kind         text not null check (kind in ('class','conversation','shadowing','listening','reading','vocab','writing','app')),
  minutes      integer not null check (minutes between 1 and 1440),
  speaking_min integer check (speaking_min between 0 and 1440),
  with_who     text check (char_length(with_who) <= 80),
  topic        text check (char_length(topic) <= 200),
  notes        text check (char_length(notes) <= 2000),
  confidence   smallint check (confidence between 1 and 5),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
select public.myspace_secure_once('public.lang_sessions');
grant select, insert, update, delete on public.lang_sessions to authenticated;

notify pgrst, 'reload schema';
