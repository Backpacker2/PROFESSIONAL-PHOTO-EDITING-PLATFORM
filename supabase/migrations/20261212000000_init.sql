-- Cloud schema: accounts, plans, the synced catalog and original-file storage.
--
-- Every user table is protected by Row Level Security: a signed-in user reads and writes only
-- their own rows. Plans and subscriptions are written by the server (service role, from the
-- Stripe webhook) and only read by users. The catalog tables mirror the app's local catalog
-- (modules/catalog): a few columns the server needs (owner, file size, storage path, trash
-- state) plus the full local record as JSON, so the app's own format stays the source of truth.
--
-- Sync conflicts are detected with a revision per row: every write gives it a new, higher one,
-- and a client updates a row only "where revision = <the revision it last saw>". An update that
-- matches no row means someone else changed it first.

-- ---------------------------------------------------------------------------------------------
-- Plans and subscriptions
-- ---------------------------------------------------------------------------------------------

-- Configurable plans. Limits are null when unlimited. The seeded values are defaults for the
-- owner to change; the app reads them from here, nothing is hard-coded on the client.
create table public.plans (
  id text primary key check (id ~ '^[a-z][a-z0-9_]*$'),
  name text not null,
  sort_order integer not null default 0,
  -- Photos kept in the cloud catalog (not in the trash).
  max_photos integer check (max_photos is null or max_photos >= 0),
  -- Bytes of original files stored in the cloud.
  storage_bytes bigint check (storage_bytes is null or storage_bytes >= 0),
  -- Whether cloud AI providers may be used (each use still needs the user's consent).
  cloud_ai boolean not null default false,
  -- Stripe price for the plan (null for the free plan).
  stripe_price_id text unique
);

insert into public.plans (id, name, sort_order, max_photos, storage_bytes, cloud_ai) values
  ('free', 'Free', 0, 500, 0, false),
  ('professional', 'Professional', 1, null, 200::bigint * 1024 * 1024 * 1024, true),
  ('premium', 'Premium', 2, null, 2048::bigint * 1024 * 1024 * 1024, true);

create table public.subscriptions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  plan_id text not null references public.plans (id),
  -- Stripe's subscription status (active, trialing, past_due, canceled, …).
  status text not null,
  stripe_customer_id text unique,
  stripe_subscription_id text unique,
  current_period_end timestamptz,
  updated_at timestamptz not null default now()
);

-- The plan in force for a user: their subscription's plan while it is active or trialing,
-- otherwise the free plan. Internal (other users' plans are private): see my_plan().
create function public.plan_of(uid uuid)
returns public.plans
language sql
stable
security definer
set search_path = ''
as $$
  select p.*
  from public.plans p
  where p.id = coalesce(
    (select s.plan_id from public.subscriptions s
      where s.user_id = uid and s.status in ('active', 'trialing')),
    'free')
$$;

-- The signed-in user's plan.
create function public.my_plan()
returns public.plans
language sql
stable
security definer
set search_path = ''
as $$
  select * from public.plan_of((select auth.uid()))
$$;

-- ---------------------------------------------------------------------------------------------
-- Profiles
-- ---------------------------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text check (char_length(display_name) <= 100),
  created_at timestamptz not null default now()
);

-- A profile for every new account.
create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id) values (new.id);
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------------------------
-- Synced catalog
-- ---------------------------------------------------------------------------------------------

-- Revisions come from one sequence, so they only ever grow: a row that is deleted and created
-- again never repeats a revision a device may still hold for the old row.
create sequence public.sync_revision;

-- Sets a new revision on every insert and update and the change time, and keeps a row's owner
-- and key from changing. The trigger's argument names the key column.
create function public.bump_revision()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  key text := tg_argv[0];
begin
  if tg_op = 'UPDATE' then
    if new.user_id is distinct from old.user_id then
      raise exception 'the owner of a row cannot change' using errcode = '42501';
    end if;
    if (to_jsonb(new) ->> key) is distinct from (to_jsonb(old) ->> key) then
      raise exception 'the % of a row cannot change', key using errcode = '42501';
    end if;
  end if;
  new.revision := nextval('public.sync_revision');
  new.updated_at := now();
  return new;
end;
$$;

create table public.photos (
  -- The app's own photo id.
  id text not null check (char_length(id) between 1 and 64),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- SHA-256 of the original file (hex): finds the same file on other devices.
  hash text not null check (hash ~ '^[0-9a-f]{64}$'),
  -- Size of the original as the app read it (information only: the storage limit counts the
  -- stored files themselves, see enforce_storage_limit).
  file_size bigint not null check (file_size >= 0),
  -- Path of the original in the "originals" bucket (<user id>/<photo id>), once uploaded.
  original_path text,
  deleted_at timestamptz,
  -- The full local Photo record.
  record jsonb not null check (pg_column_size(record) <= 256 * 1024),
  revision bigint not null default 1,
  updated_at timestamptz not null default now(),
  primary key (user_id, id),
  unique (original_path),
  check (original_path is null or original_path = user_id::text || '/' || id)
);

create index photos_user_updated on public.photos (user_id, updated_at);

-- The edit document (settings + history) of a photo.
create table public.edits (
  photo_id text not null,
  user_id uuid not null default auth.uid(),
  document jsonb not null check (pg_column_size(document) <= 8 * 1024 * 1024),
  revision bigint not null default 1,
  updated_at timestamptz not null default now(),
  primary key (user_id, photo_id),
  foreign key (user_id, photo_id) references public.photos (user_id, id) on delete cascade
);

create index edits_user_updated on public.edits (user_id, updated_at);

-- Albums, collections and smart collections.
create table public.albums (
  id text not null check (char_length(id) between 1 and 64),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  record jsonb not null check (pg_column_size(record) <= 1024 * 1024),
  revision bigint not null default 1,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- The user's develop presets (imported or made in the app).
create table public.presets (
  id text not null check (char_length(id) between 1 and 64),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  record jsonb not null check (pg_column_size(record) <= 1024 * 1024),
  revision bigint not null default 1,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- Other synced preferences by key (workspaces, shortcuts, workflows, export presets).
create table public.user_settings (
  key text not null check (key ~ '^[a-z][a-zA-Z0-9_.-]{0,63}$'),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  value jsonb not null check (pg_column_size(value) <= 1024 * 1024),
  revision bigint not null default 1,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);

create trigger photos_revision before insert or update on public.photos
  for each row execute function public.bump_revision('id');
create trigger edits_revision before insert or update on public.edits
  for each row execute function public.bump_revision('photo_id');
create trigger albums_revision before insert or update on public.albums
  for each row execute function public.bump_revision('id');
create trigger presets_revision before insert or update on public.presets
  for each row execute function public.bump_revision('id');
create trigger user_settings_revision before insert or update on public.user_settings
  for each row execute function public.bump_revision('key');

-- Serialises plan-limit checks per account, so parallel requests cannot each pass a check that
-- only one of them may pass. Held until the end of the transaction.
create function public.lock_account(uid uuid)
returns void
language sql
as $$
  select pg_advisory_xact_lock(hashtextextended(uid::text, 0))
$$;

-- The plan's photo limit: photos outside the trash. Checked when a photo is added or restored.
-- Rows the caller may not write are left to RLS untouched, so its generic error is all a caller
-- learns about another account (this function can read every account's plan).
create function public.enforce_photo_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  plan public.plans;
  photo_count bigint;
begin
  if auth.uid() is not null and new.user_id is distinct from auth.uid() then
    return new;
  end if;
  if new.deleted_at is not null or (tg_op = 'UPDATE' and old.deleted_at is null) then
    return new;
  end if;
  plan := public.plan_of(new.user_id);
  if plan.max_photos is null then
    return new;
  end if;
  perform public.lock_account(new.user_id);
  select count(*) into photo_count from public.photos
    where user_id = new.user_id and deleted_at is null and id <> new.id;
  if photo_count + 1 > plan.max_photos then
    raise exception 'The % plan keeps at most % photos in the cloud.', plan.name, plan.max_photos
      using errcode = 'P0001', hint = 'plan_limit_photos';
  end if;
  return new;
end;
$$;

create trigger photos_plan_limits before insert or update on public.photos
  for each row execute function public.enforce_photo_limit();

-- ---------------------------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------------------------

alter table public.plans enable row level security;
alter table public.subscriptions enable row level security;
alter table public.profiles enable row level security;
alter table public.photos enable row level security;
alter table public.edits enable row level security;
alter table public.albums enable row level security;
alter table public.presets enable row level security;
alter table public.user_settings enable row level security;

-- Plans are public information (shown on the pricing page).
create policy "plans are readable" on public.plans
  for select to anon, authenticated using (true);

-- Users see their own subscription; only the server writes it.
create policy "own subscription is readable" on public.subscriptions
  for select to authenticated using (user_id = (select auth.uid()));

create policy "own profile is readable" on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy "own profile is editable" on public.profiles
  for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "own photos" on public.photos
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own edits" on public.edits
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own albums" on public.albums
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own presets" on public.presets
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own settings" on public.user_settings
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

revoke all on public.plans, public.subscriptions, public.profiles, public.photos, public.edits,
  public.albums, public.presets, public.user_settings from anon, authenticated;
grant select on public.plans to anon, authenticated;
grant select on public.subscriptions to authenticated;
grant select, update (display_name) on public.profiles to authenticated;
grant select, insert, update, delete on public.photos, public.edits, public.albums,
  public.presets, public.user_settings to authenticated;
revoke execute on function public.plan_of(uuid) from public, anon, authenticated;
revoke execute on function public.my_plan() from public, anon;
grant execute on function public.my_plan() to authenticated;
revoke all on sequence public.sync_revision from anon, authenticated;
revoke execute on function public.handle_new_user(), public.bump_revision(),
  public.enforce_photo_limit(), public.lock_account(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Storage: original files
-- ---------------------------------------------------------------------------------------------

-- Private bucket; files live at <user id>/<photo id>, and an upload needs the user's photo row
-- with that path first. The plan's storage limit counts the files actually stored (below).
-- One file is at most 1 GiB (the largest RAW and TIFF files are a few hundred MB).
insert into storage.buckets (id, name, public, file_size_limit)
  values ('originals', 'originals', false, 1024 * 1024 * 1024);

create policy "own originals are readable" on storage.objects
  for select to authenticated
  using (bucket_id = 'originals' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "originals of own photos can be uploaded" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'originals'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists (
      select 1 from public.photos p
      where p.user_id = (select auth.uid()) and p.original_path = name
    )
  );

create policy "own originals can be deleted" on storage.objects
  for delete to authenticated
  using (bucket_id = 'originals' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- The plan's storage limit: the summed size of the account's stored originals, as Storage
-- records it in each object's metadata. Checked when a file is stored or its size recorded.
-- Uploads the caller may not make are left to RLS untouched (see enforce_photo_limit).
create function public.enforce_storage_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  folder text := (storage.foldername(new.name))[1];
  owner_id uuid;
  size bigint := (new.metadata ->> 'size')::bigint;
  plan public.plans;
  stored bigint;
begin
  if new.bucket_id <> 'originals' or size is null then
    return new;
  end if;
  if auth.uid() is not null and folder is distinct from auth.uid()::text then
    return new;
  end if;
  if folder !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'Originals are stored in their owner''s folder.' using errcode = '42501';
  end if;
  owner_id := folder::uuid;
  plan := public.plan_of(owner_id);
  if plan.storage_bytes is null then
    return new;
  end if;
  perform public.lock_account(owner_id);
  select coalesce(sum((o.metadata ->> 'size')::bigint), 0) into stored from storage.objects o
    where o.bucket_id = 'originals' and (storage.foldername(o.name))[1] = folder and o.id <> new.id;
  if stored + size > plan.storage_bytes then
    raise exception 'The % plan stores at most % bytes of original files.', plan.name, plan.storage_bytes
      using errcode = 'P0001', hint = 'plan_limit_storage';
  end if;
  return new;
end;
$$;

revoke execute on function public.enforce_storage_limit() from public, anon, authenticated;

create trigger originals_storage_limit before insert or update of metadata on storage.objects
  for each row execute function public.enforce_storage_limit();
