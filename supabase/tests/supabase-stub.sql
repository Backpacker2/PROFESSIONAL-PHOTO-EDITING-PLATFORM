-- The parts of a Supabase database that the migrations rely on, for tests in PGlite (a real
-- Postgres engine). Supabase creates these itself; this file is never applied to a Supabase
-- project. Kept to what the schema uses:
--   * the roles anon, authenticated and service_role (service_role bypasses RLS);
--   * auth.users and auth.uid(), which reads the signed-in user's id from the request's JWT
--     claims the way Supabase's does (setting request.jwt.claim.sub);
--   * storage.buckets, storage.objects (with RLS on) and storage.foldername();
--   * Supabase's default privileges for the API roles on the public schema.

create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;

create schema auth;
grant usage on schema auth to anon, authenticated, service_role;

create table auth.users (
  id uuid primary key,
  email text
);

create function auth.uid() returns uuid
language sql stable
as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

create schema storage;
grant usage on schema storage to anon, authenticated, service_role;

create table storage.buckets (
  id text primary key,
  name text not null unique,
  public boolean not null default false,
  file_size_limit bigint
);

create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name text not null,
  owner uuid default auth.uid(),
  metadata jsonb,
  created_at timestamptz not null default now(),
  unique (bucket_id, name)
);

alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;
grant select on storage.buckets to anon, authenticated, service_role;

-- Folder names of an object path ("a/b/c.jpg" → {a,b}).
create function storage.foldername(name text) returns text[]
language sql immutable
as $$
  select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]
$$;

-- Like Supabase: the API roles get every privilege on new tables, sequences and functions in
-- public by default, so RLS policies and explicit revokes are what protect the data.
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
