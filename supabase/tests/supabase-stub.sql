-- The parts of a Supabase database that the migrations rely on, for tests in PGlite (a real
-- Postgres engine). Supabase creates these itself; this file is never applied to a Supabase
-- project. Kept to what the schema uses:
--   * the roles anon, authenticated and service_role (service_role bypasses RLS);
--   * the role that runs migrations: on Supabase that is `postgres`, which is not a superuser
--     but has BYPASSRLS and CREATEROLE. PGlite's own `postgres` is a superuser, so the tests
--     run the migrations as `migrator`, a role with the same attributes. It owns the public
--     schema, so the SECURITY DEFINER functions run as a non-superuser here, as on Supabase;
--   * auth.users (owned by supabase_auth_admin) and auth.uid(), which reads the signed-in
--     user's id from the request's JWT claims the way Supabase's does (the PGlite tests set
--     request.jwt.claim.sub; PostgREST sets request.jwt.claims);
--   * storage.buckets and storage.objects (owned by supabase_storage_admin, RLS on) and
--     storage.foldername() and storage.filename();
--   * Supabase's default privileges for the API roles on the public schema.
-- Assumed, not verified against a real project: the migration role may create policies and
-- triggers on storage.objects (Supabase's documentation creates policies there from the SQL
-- editor, so the role has owner rights on it; modelled as membership of the owning role) and
-- triggers on auth.users (granted below).

create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create role migrator nologin createrole bypassrls;
create role supabase_auth_admin nologin;
create role supabase_storage_admin nologin;
grant anon, authenticated, service_role to migrator;

create schema auth authorization supabase_auth_admin;
grant usage on schema auth to anon, authenticated, service_role, migrator;

create table auth.users (
  id uuid primary key,
  email text
);
alter table auth.users owner to supabase_auth_admin;
grant select, references, trigger on auth.users to migrator;

-- Supabase's definition: the `sub` claim of the request's JWT, as PostgREST sets it.
create function auth.uid() returns uuid
language sql stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
alter function auth.uid() owner to supabase_auth_admin;

create schema storage authorization supabase_storage_admin;
grant usage on schema storage to anon, authenticated, service_role, migrator;

create table storage.buckets (
  id text primary key,
  name text not null unique,
  public boolean not null default false,
  file_size_limit bigint,
  allowed_mime_types text[]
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
alter table storage.buckets owner to supabase_storage_admin;
alter table storage.objects owner to supabase_storage_admin;
grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;
grant select on storage.buckets to anon, authenticated, service_role;
grant select, insert on storage.buckets to migrator;
grant supabase_storage_admin to migrator;

-- Folder names of an object path ("a/b/c.jpg" → {a,b}).
create function storage.foldername(name text) returns text[]
language sql immutable
as $$
  select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]
$$;
alter function storage.foldername(text) owner to supabase_storage_admin;

-- File name of an object path ("a/b/c.jpg" → c.jpg).
create function storage.filename(name text) returns text
language sql immutable
as $$
  select (string_to_array(name, '/'))[array_length(string_to_array(name, '/'), 1)]
$$;
alter function storage.filename(text) owner to supabase_storage_admin;

-- Like Supabase: the API roles get every privilege on new tables, sequences and functions in
-- public by default, so RLS policies and explicit revokes are what protect the data.
alter schema public owner to migrator;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges for role migrator in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges for role migrator in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges for role migrator in schema public grant execute on functions to anon, authenticated, service_role;
