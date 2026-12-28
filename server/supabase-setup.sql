-- Run this once in Supabase SQL Editor.
-- Ebook files stay private; only the backend service role can access storage.

create table if not exists public.audio (
  id text primary key,
  data jsonb not null,
  created_at timestamptz not null default now()
);
create table if not exists public.gallery (
  id text primary key,
  data jsonb not null,
  created_at timestamptz not null default now()
);
create table if not exists public.books (
  id text primary key,
  data jsonb not null,
  created_at timestamptz not null default now()
);
create table if not exists public.orders (
  id text primary key,
  data jsonb not null,
  created_at timestamptz not null default now()
);
create table if not exists public.donations (
  id text primary key,
  data jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.audio enable row level security;
alter table public.gallery enable row level security;
alter table public.books enable row level security;
alter table public.orders enable row level security;
alter table public.donations enable row level security;

-- No anon/authenticated table policies are created. All table access is mediated
-- by the server's service role; ebook paths and order details are private.
revoke all on public.audio, public.gallery, public.books, public.orders, public.donations from anon, authenticated;
grant all on public.audio, public.gallery, public.books, public.orders, public.donations to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ebooks', 'ebooks', false, 52428800, array['application/pdf'])
on conflict (id) do update set public = false, file_size_limit = 52428800, allowed_mime_types = array['application/pdf'];
