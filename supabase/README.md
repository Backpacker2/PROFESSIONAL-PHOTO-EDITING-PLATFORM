# Supabase

`migrations/` holds the cloud schema: plans and subscriptions, profiles, the synced catalog
(photos, edits, albums, presets, settings) and the private `originals` storage bucket, all with
Row Level Security. Apply it to a Supabase project with the Supabase CLI (`supabase db push`).

`tests/` runs the migrations in PGlite (a real Postgres engine compiled to WebAssembly) on top of
`tests/supabase-stub.sql`, a stand-in for the parts Supabase provides itself (API roles and their
default privileges, `auth.users`/`auth.uid()`, `storage.buckets`/`storage.objects`). The tests run
with the other unit tests (`npm test`).

`tests/supabaseRemote.test.ts` tests the app's Supabase adapter through `@supabase/supabase-js`
against a real PostgREST server on a local Postgres 16 with the same migrations. It needs the
Postgres server binaries (`initdb`, `pg_ctl`, `psql`; run as the `postgres` system user when the
tests run as root) and a PostgREST 12 binary named in `POSTGREST_BIN` (or `postgrest` on the
`PATH`); without them it is skipped:

```bash
POSTGREST_BIN=/path/to/postgrest npx vitest run supabase/tests/supabaseRemote.test.ts
```

Plans are rows in `public.plans`; the seeded limits are defaults to adjust. The database enforces
them (photos outside the trash; bytes of files stored in the `originals` bucket):

| Plan         | Photos in the cloud | Original files stored | Cloud AI |
| ------------ | ------------------- | --------------------- | -------- |
| Free         | 500                 | none                  | no       |
| Professional | unlimited           | 200 GiB               | yes      |
| Premium      | unlimited           | 2 TiB                 | yes      |

Set `stripe_price_id` on the paid plans to the Stripe prices that sell them.
