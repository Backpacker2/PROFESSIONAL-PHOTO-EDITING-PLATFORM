-- Original files in the cloud (plans with original storage, see public.plans.storage_bytes):
-- the app uploads a photo's original to the private `originals` bucket at
-- <user id>/<photo id> after setting the photo row's `original_path` (which the bucket's upload
-- policy requires), and downloads it on another device when it is needed there.

-- Setting a photo's original_path is not a change of the synced record: it keeps the row's
-- revision, so devices do not see a change to sync, and a device's conditional write of the
-- record (which names the revision it read) is not refused because an upload started.
create or replace function public.bump_revision()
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
    if tg_table_name = 'photos'
      and (to_jsonb(new) - 'original_path' - 'revision' - 'updated_at')
        = (to_jsonb(old) - 'original_path' - 'revision' - 'updated_at') then
      new.revision := old.revision;
      new.updated_at := old.updated_at;
      return new;
    end if;
  end if;
  new.revision := nextval('public.sync_revision');
  new.updated_at := now();
  return new;
end;
$$;

revoke execute on function public.bump_revision() from public, anon, authenticated;

-- Per photo row of the signed-in user: whether its original file is stored. Page through it by
-- photo_id (the API returns at most its max_rows rows per request).
create function public.original_states()
returns table (photo_id text, stored boolean)
language sql
stable
security invoker
set search_path = ''
as $$
  select p.id, exists (
    select 1 from storage.objects o
    where o.bucket_id = 'originals' and o.name = p.original_path
  )
  from public.photos p
  where p.user_id = (select auth.uid())
$$;

-- The plan's limit for original files and what the signed-in user stores, in bytes (limit null:
-- unlimited), so the app can stop uploading before the database refuses.
create function public.original_storage()
returns table (limit_bytes bigint, used_bytes bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select (select storage_bytes from public.my_plan()),
    (select coalesce(sum((o.metadata ->> 'size')::bigint), 0)::bigint from storage.objects o
      where o.bucket_id = 'originals' and (storage.foldername(o.name))[1] = (select auth.uid())::text)
$$;

-- Original files of the signed-in user that no photo row uses any more (the photo was deleted
-- in the cloud), to be deleted by the app: they count towards the storage limit until then. A
-- virtual copy uses its master's file (its record's virtualCopyOf), so a master deleted while a
-- copy is kept leaves the file in place, as the app does on the device.
create function public.orphaned_originals()
returns table (name text)
language sql
stable
security invoker
set search_path = ''
as $$
  select o.name from storage.objects o
  where o.bucket_id = 'originals'
    and (storage.foldername(o.name))[1] = (select auth.uid())::text
    and not exists (
      select 1 from public.photos p
      where p.user_id = (select auth.uid())
        and (p.original_path = o.name or p.user_id::text || '/' || (p.record ->> 'virtualCopyOf') = o.name)
    )
$$;

revoke execute on function public.original_states(), public.original_storage(),
  public.orphaned_originals() from public, anon;
grant execute on function public.original_states(), public.original_storage(),
  public.orphaned_originals() to authenticated;
