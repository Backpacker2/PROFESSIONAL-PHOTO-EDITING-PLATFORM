-- Previews: the small JPEGs the library shows for a photo (a thumbnail and a larger preview),
-- so photos synced from another device show on every device, on every plan. They do not count
-- towards the plan's limit for original files; the plan's `preview_bytes` limits them instead
-- (checked like the originals' limit, from Storage's object metadata, so files left behind by
-- deleted photo rows keep counting until deleted). Two files per photo row of the user, JPEG
-- only, at most 3 MiB each (a detailed 1600 px preview can pass 1 MiB).
-- Files live at <user id>/<photo id>/thumbnail.jpg and <user id>/<photo id>/preview.jpg.

alter table public.plans
  add column preview_bytes bigint check (preview_bytes is null or preview_bytes >= 0);

-- About 0.5 MiB per photo for both files is typical: room for 2 000 photos on the free plan
-- (which keeps 500 in the cloud), 100 000 and 400 000 on the paid plans.
update public.plans set preview_bytes = case id
  when 'free' then 1::bigint * 1024 * 1024 * 1024
  when 'professional' then 50::bigint * 1024 * 1024 * 1024
  when 'premium' then 200::bigint * 1024 * 1024 * 1024
end;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('previews', 'previews', false, 3 * 1024 * 1024, array['image/jpeg']);

create policy "own previews are readable" on storage.objects
  for select to authenticated
  using (bucket_id = 'previews' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- Uploading and replacing (Storage's upsert updates the object row) need one of the user's
-- photo rows and one of the two file names.
create policy "previews of own photos can be uploaded" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'previews'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and array_length(storage.foldername(name), 1) = 2
    and storage.filename(name) in ('thumbnail.jpg', 'preview.jpg')
    and exists (
      select 1 from public.photos p
      where p.user_id = (select auth.uid()) and p.id = (storage.foldername(name))[2]
    )
  );

create policy "previews of own photos can be replaced" on storage.objects
  for update to authenticated
  using (bucket_id = 'previews' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (
    bucket_id = 'previews'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and array_length(storage.foldername(name), 1) = 2
    and storage.filename(name) in ('thumbnail.jpg', 'preview.jpg')
    and exists (
      select 1 from public.photos p
      where p.user_id = (select auth.uid()) and p.id = (storage.foldername(name))[2]
    )
  );

create policy "own previews can be deleted" on storage.objects
  for delete to authenticated
  using (bucket_id = 'previews' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- Which edit a photo's previews in the bucket show: the edit document's `updatedAt` they were
-- rendered from (0: the unedited photo). A device downloads previews that match its edit and
-- uploads its own when they are newer. Rows outlive their photo on purpose: a row whose photo is
-- gone names preview files to delete (`orphaned_previews`), which only Storage's API can do.
create table public.photo_previews (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  photo_id text not null check (char_length(photo_id) between 1 and 64),
  rendered_from bigint not null check (rendered_from >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, photo_id)
);

alter table public.photo_previews enable row level security;

create policy "own preview rows are readable" on public.photo_previews
  for select to authenticated using (user_id = (select auth.uid()));
-- A row is written for one of the user's photos only (as its files are).
create policy "own preview rows can be written" on public.photo_previews
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.photos p where p.user_id = (select auth.uid()) and p.id = photo_id)
  );
create policy "own preview rows can be updated" on public.photo_previews
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.photos p where p.user_id = (select auth.uid()) and p.id = photo_id)
  );
create policy "own preview rows can be deleted" on public.photo_previews
  for delete to authenticated using (user_id = (select auth.uid()));

revoke all on public.photo_previews from anon, authenticated;
grant select, insert, delete on public.photo_previews to authenticated;
-- photo_id: an upsert through the API sets every column it sends (the policy keeps it to the
-- user's photos); the owner cannot change.
grant update (photo_id, rendered_from, updated_at) on public.photo_previews to authenticated;

-- Photos of the caller whose previews are stored but whose photo row is gone.
create function public.orphaned_previews()
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select pp.photo_id from public.photo_previews pp
  where pp.user_id = (select auth.uid())
    and not exists (select 1 from public.photos p where p.user_id = pp.user_id and p.id = pp.photo_id)
$$;

revoke execute on function public.orphaned_previews() from public, anon;
grant execute on function public.orphaned_previews() to authenticated;

-- The plan's limit on preview bytes (see enforce_storage_limit, which does the same for originals).
create function public.enforce_preview_limit()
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
  if new.bucket_id <> 'previews' or size is null then
    return new;
  end if;
  -- Another user's folder: refused by the policies, and nothing is revealed here.
  if auth.uid() is not null and folder is distinct from auth.uid()::text then
    return new;
  end if;
  if folder !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'Previews are stored in their owner''s folder.' using errcode = '42501';
  end if;
  owner_id := folder::uuid;
  plan := public.plan_of(owner_id);
  if plan.preview_bytes is null then
    return new;
  end if;
  perform public.lock_account(owner_id);
  select coalesce(sum((o.metadata ->> 'size')::bigint), 0) into stored from storage.objects o
    where o.bucket_id = 'previews' and (storage.foldername(o.name))[1] = folder and o.id <> new.id;
  if stored + size > plan.preview_bytes then
    raise exception 'The % plan stores at most % bytes of photo previews.', plan.name, plan.preview_bytes
      using errcode = 'P0001', hint = 'plan_limit_previews';
  end if;
  return new;
end;
$$;

revoke execute on function public.enforce_preview_limit() from public, anon, authenticated;

create trigger previews_storage_limit before insert or update of metadata on storage.objects
  for each row execute function public.enforce_preview_limit();
