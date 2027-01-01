-- Chaves do Pluggy para sincronizar os bancos pelo celular (função myspace-bank).
-- Ninguém lê esta tabela pelo app: só a função, com a chave de serviço do Supabase.
-- Pode rodar mais de uma vez.
create table if not exists public.bank_keys (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  client_id text not null,
  client_secret text not null,
  item_ids text[] not null default '{}',
  last_sync timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.bank_keys enable row level security;
revoke all on public.bank_keys from anon, authenticated;
notify pgrst, 'reload schema';
