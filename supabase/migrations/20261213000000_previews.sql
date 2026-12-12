-- Previews: the small JPEGs the library shows for a photo (a thumbnail and a larger preview),
-- so photos synced from another device show on every device, on every plan. Unlike originals
-- they do not count towards the plan's storage limit; they are bounded instead: two files per
-- photo row of the user (photos are limited per plan), JPEG only, at most 3 MiB each (a
-- detailed 1600 px preview can pass 1 MiB).
-- Files live at <user id>/<photo id>/thumbnail.jpg and <user id>/<photo id>/preview.jpg.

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
