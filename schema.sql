-- Wklej całość w Supabase → SQL Editor → Run.
-- Każdy użytkownik (szef firmy) widzi tylko swoje pomiary i swój profil.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.measurements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  number integer not null,
  client_name text default '',
  address text default '',
  area numeric(10,2) default 0,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists measurements_user_idx on public.measurements (user_id, created_at desc);

alter table public.profiles enable row level security;
alter table public.measurements enable row level security;

drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles for all to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

drop policy if exists "own measurements" on public.measurements;
create policy "own measurements" on public.measurements for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

grant select, insert, update, delete on public.profiles, public.measurements to authenticated;
