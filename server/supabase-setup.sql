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
create table if not exists public.ebook_download_tokens (
  token_hash text primary key,
  order_id text not null,
  storage_path text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  redeemed_at timestamptz
);

alter table public.audio enable row level security;
alter table public.gallery enable row level security;
alter table public.books enable row level security;
alter table public.orders enable row level security;
alter table public.donations enable row level security;
alter table public.ebook_download_tokens enable row level security;

-- No anon/authenticated table policies are created. All table access is mediated
-- by the server's service role; ebook paths and order details are private.
revoke all on public.audio, public.gallery, public.books, public.orders, public.donations, public.ebook_download_tokens from anon, authenticated;
grant all on public.audio, public.gallery, public.books, public.orders, public.donations, public.ebook_download_tokens to service_role;

create or replace function public.redeem_ebook_download(p_token_hash text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  redeemed_path text;
begin
  update public.ebook_download_tokens
  set redeemed_at = now()
  where token_hash = p_token_hash
    and redeemed_at is null
    and expires_at > now()
  returning storage_path into redeemed_path;

  return redeemed_path;
end;
$$;

revoke all on function public.redeem_ebook_download(text) from public, anon, authenticated;
grant execute on function public.redeem_ebook_download(text) to service_role;

create index if not exists ebook_download_tokens_order_id_idx
  on public.ebook_download_tokens (order_id);
create index if not exists ebook_download_tokens_expiry_idx
  on public.ebook_download_tokens (expires_at);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ebooks', 'ebooks', false, 524288000, array['application/pdf'])
on conflict (id) do update set public = false, file_size_limit = 524288000, allowed_mime_types = array['application/pdf'];

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('book-covers', 'book-covers', true, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = true, file_size_limit = 10485760, allowed_mime_types = array['image/jpeg','image/png','image/webp'];
