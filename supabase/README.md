# Supabase

`migrations/` holds the cloud schema: plans and subscriptions, profiles, the synced catalog
(photos, edits, albums, presets, settings), the private `originals` storage bucket and the private
`previews` bucket with `photo_previews` (which edit a photo's stored previews show), all with
Row Level Security. Apply it to a Supabase project with the Supabase CLI (`supabase db push`).

`tests/` runs the migrations in PGlite (a real Postgres engine compiled to WebAssembly) on top of
`tests/supabase-stub.sql`, a stand-in for the parts Supabase provides itself (API roles and their
default privileges, `auth.users`/`auth.uid()`, `storage.buckets`/`storage.objects`). The tests run
with the other unit tests (`npm test`).

`tests/supabaseRemote.test.ts`, `tests/supabasePreviews.test.ts` and
`tests/supabaseOriginals.test.ts` test the app's Supabase adapters through `@supabase/supabase-js` against a real PostgREST server on a local Postgres 16
with the same migrations; Storage requests are answered there by a stand-in
(`tests/storageStub.ts`) that writes `storage.objects` as the signed-in user, so the bucket
policies decide, and keeps the files in memory: it is not the real Storage server. They need the
Postgres server binaries (`initdb`, `pg_ctl`, `psql`; run as the `postgres` system user when the
tests run as root) and a PostgREST 12 binary named in `POSTGREST_BIN` (or `postgrest` on the
`PATH`); without them it is skipped:

```bash
POSTGREST_BIN=/path/to/postgrest npx vitest run supabase
```

Plans are rows in `public.plans`; the seeded limits are defaults to adjust. The database enforces
them (photos outside the trash; bytes of files stored in the `originals` bucket; bytes of files in
the `previews` bucket, a separate limit):

| Plan         | Photos in the cloud | Original files stored | Previews stored | Cloud AI |
| ------------ | ------------------- | --------------------- | --------------- | -------- |
| Free         | 500                 | none                  | 1 GiB           | no       |
| Professional | unlimited           | 200 GiB               | 50 GiB          | yes      |
| Premium      | unlimited           | 2 TiB                 | 200 GiB         | yes      |

Set `stripe_price_id` on the paid plans to the Stripe prices that sell them, give the server its
Stripe and service-role settings (see `.env.example`) and point a Stripe webhook at
`/api/billing/webhook` (events `checkout.session.completed` and
`customer.subscription.created`/`updated`/`deleted`). `tests/billing.test.ts` tests the server's
billing code against PostgREST and a local stand-in for the Stripe API (`tests/stripeStub.ts`).
