import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "./db";

/**
 * The cloud schema in a real Postgres engine (PGlite): Row Level Security, privileges, sync
 * revisions, plans and their limits, and original-file storage.
 */

const HASH = "a".repeat(64);
const MB = 1024 * 1024;

let t: TestDb;
let alice: string;
let bob: string;

beforeEach(async () => {
  t = await createTestDb();
  alice = await t.createUser("alice@example.test");
  bob = await t.createUser("bob@example.test");
});

const addPhoto = (uid: string, id: string, extra: { fileSize?: number; original?: boolean; deleted?: boolean } = {}) =>
  t.asUser(
    uid,
    `insert into public.photos (id, hash, file_size, original_path, deleted_at, record)
     values ($1, $2, $3, $4, $5, $6) returning revision`,
    [id, HASH, extra.fileSize ?? MB, extra.original ? `${uid}/${id}` : null, extra.deleted ? new Date().toISOString() : null, { id, fileName: `${id}.jpg` }],
  );

const subscribe = (uid: string, plan: string, status = "active") =>
  t.asService(
    `insert into public.subscriptions (user_id, plan_id, status) values ($1, $2, $3)
     on conflict (user_id) do update set plan_id = excluded.plan_id, status = excluded.status`,
    [uid, plan, status],
  );

describe("schema guards", () => {
  it("every table in public has Row Level Security switched on", async () => {
    const { rows } = await t.db.query<{ relname: string; relrowsecurity: boolean }>(
      "select relname, relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'",
    );
    expect(rows.length).toBeGreaterThanOrEqual(8);
    expect(rows.filter((r) => !r.relrowsecurity).map((r) => r.relname)).toEqual([]);
  });

  it("visitors who are not signed in can read the plans and nothing else", async () => {
    await addPhoto(alice, "p1");
    expect((await t.asAnon("select id from public.plans order by sort_order")).rows.map((r) => r.id)).toEqual(["free", "professional", "premium"]);
    for (const table of ["photos", "edits", "albums", "presets", "user_settings", "profiles", "subscriptions"]) {
      await expect(t.asAnon(`select * from public.${table}`), table).rejects.toThrow(/permission denied/);
    }
    await expect(t.asAnon("select public.my_plan()")).rejects.toThrow(/permission denied/);
  });
});

describe("profiles", () => {
  it("each new account gets a profile that only its owner sees and can rename", async () => {
    expect((await t.asUser(alice, "select id from public.profiles")).rows).toEqual([{ id: alice }]);
    await t.asUser(alice, "update public.profiles set display_name = 'Alice'");
    await t.asUser(bob, "update public.profiles set display_name = 'Mallory'"); // only Bob's own row
    const { rows } = await t.asService<{ id: string; display_name: string }>("select id, display_name from public.profiles order by display_name");
    expect(rows).toEqual([
      { id: alice, display_name: "Alice" },
      { id: bob, display_name: "Mallory" },
    ]);
    await expect(t.asUser(alice, "update public.profiles set id = $1", [bob])).rejects.toThrow(/permission denied/);
    await expect(t.asUser(alice, "delete from public.profiles")).rejects.toThrow(/permission denied/);
  });
});

describe("synced catalog", () => {
  it("users see and change only their own photos", async () => {
    await addPhoto(alice, "p1");
    await addPhoto(bob, "p1"); // the same local id on another account is a different row
    expect((await t.asUser(alice, "select user_id from public.photos")).rows).toEqual([{ user_id: alice }]);
    expect((await t.asUser(bob, "update public.photos set record = '{}' where user_id = $1", [alice])).affectedRows).toBe(0);
    expect((await t.asUser(bob, "delete from public.photos where user_id = $1", [alice])).affectedRows).toBe(0);
    // A row for someone else cannot be written, nor can a row be handed to someone else.
    await expect(
      t.asUser(bob, "insert into public.photos (id, user_id, hash, file_size, record) values ('x', $1, $2, 1, '{}')", [alice, HASH]),
    ).rejects.toThrow(/row-level security/);
    await expect(t.asUser(alice, "update public.photos set user_id = $1", [bob])).rejects.toThrow(/row-level security|owner/);
    expect((await t.asService("select count(*)::int as n from public.photos")).rows).toEqual([{ n: 2 }]);
  });

  it("albums, presets and settings are private to their owner too", async () => {
    const tables: Array<[string, string, string]> = [
      ["albums", "id", "record"],
      ["presets", "id", "record"],
      ["user_settings", "key", "value"],
    ];
    for (const [table, key, value] of tables) {
      await t.asUser(alice, `insert into public.${table} (${key}, ${value}) values ('k1', '{"a":1}')`);
      expect((await t.asUser(bob, `select * from public.${table}`)).rows, table).toEqual([]);
      expect((await t.asUser(bob, `update public.${table} set ${value} = '{}'`)).affectedRows, table).toBe(0);
      expect((await t.asUser(alice, `select ${value} as v from public.${table}`)).rows, table).toEqual([{ v: { a: 1 } }]);
    }
  });

  it("an edit belongs to one of the user's own photos and goes with it", async () => {
    await addPhoto(alice, "p1");
    await t.asUser(alice, "insert into public.edits (photo_id, document) values ('p1', '{\"v\":1}')");
    // Bob has no photo p1: he cannot attach an edit to Alice's.
    await expect(t.asUser(bob, "insert into public.edits (photo_id, document) values ('p1', '{}')")).rejects.toThrow(/foreign key/);
    expect((await t.asUser(bob, "select * from public.edits")).rows).toEqual([]);
    await t.asUser(alice, "delete from public.photos where id = 'p1'");
    expect((await t.asService("select count(*)::int as n from public.edits")).rows).toEqual([{ n: 0 }]);
  });

  it("every change raises the revision, so a stale write matches nothing (conflict)", async () => {
    const first = (await addPhoto(alice, "p1")).rows[0].revision as number;
    const write = (seen: number) =>
      t.asUser(alice, "update public.photos set record = '{\"rating\":5}' where id = 'p1' and revision = $1 returning revision", [seen]);
    const second = (await write(first)).rows[0].revision as number;
    expect(second).toBeGreaterThan(first);
    // A second device that last saw the first revision changes nothing and learns of the conflict.
    expect((await write(first)).rows).toEqual([]);
    // The client cannot set the revision itself.
    await t.asUser(alice, "update public.photos set revision = 1000000 where id = 'p1'");
    const third = (await t.asUser(alice, "select revision from public.photos")).rows[0].revision as number;
    expect(third).toBe(second);
    // Not even the server can move a row to another owner.
    await expect(t.asService("update public.photos set user_id = $1", [bob])).rejects.toThrow(/owner of a row cannot change/);
  });

  it("a row deleted and created again never repeats an old revision", async () => {
    const first = (await addPhoto(alice, "p1")).rows[0].revision as number;
    await t.asUser(alice, "delete from public.photos where id = 'p1'");
    const again = (await addPhoto(alice, "p1")).rows[0].revision as number;
    // A device that still holds the first revision as its base sees the row as changed.
    expect(again).toBeGreaterThan(first);
    // Users cannot draw from the sequence themselves.
    await expect(t.asUser(alice, "select nextval('public.sync_revision')")).rejects.toThrow(/permission denied/);
  });

  it("records have a size limit, so the database cannot be used as free storage", async () => {
    const big = { blob: "x".repeat(300 * 1024) };
    await expect(t.asUser(alice, "insert into public.photos (id, hash, file_size, record) values ('p1', $1, 1, $2)", [HASH, big])).rejects.toThrow(/check constraint/);
    await expect(t.asUser(alice, "insert into public.user_settings (key, value) values ('k', $1)", [{ blob: "x".repeat(1100 * 1024) }])).rejects.toThrow(/check constraint/);
    await t.asUser(alice, "insert into public.user_settings (key, value) values ('k', $1)", [{ blob: "x".repeat(200 * 1024) }]);
  });

  it("an original's storage path must be the owner's folder and the photo's id", async () => {
    await subscribe(alice, "professional");
    await expect(
      t.asUser(alice, "insert into public.photos (id, hash, file_size, original_path, record) values ('p1', $1, 1, $2, '{}')", [HASH, `${bob}/p1`]),
    ).rejects.toThrow(/check constraint/);
  });
});

describe("plans and subscriptions", () => {
  it("users read their own subscription but cannot write it; the server can", async () => {
    await subscribe(alice, "professional");
    expect((await t.asUser(alice, "select plan_id from public.subscriptions")).rows).toEqual([{ plan_id: "professional" }]);
    expect((await t.asUser(bob, "select * from public.subscriptions")).rows).toEqual([]);
    await expect(
      t.asUser(bob, "insert into public.subscriptions (user_id, plan_id, status) values ($1, 'premium', 'active')", [bob]),
    ).rejects.toThrow(/permission denied/);
    await expect(t.asUser(alice, "update public.subscriptions set plan_id = 'premium'")).rejects.toThrow(/permission denied/);
    await expect(t.asUser(alice, "update public.plans set max_photos = null")).rejects.toThrow(/permission denied/);
  });

  it("the plan in force is the subscription's while it is active or trialing, otherwise free", async () => {
    const plan = async (uid: string) => (await t.asUser<{ id: string }>(uid, "select (public.my_plan()).id")).rows[0].id;
    expect(await plan(alice)).toBe("free");
    await subscribe(alice, "premium", "trialing");
    expect(await plan(alice)).toBe("premium");
    await subscribe(alice, "premium", "past_due");
    expect(await plan(alice)).toBe("free");
    await subscribe(alice, "professional");
    expect(await plan(alice)).toBe("professional");
    expect(await plan(bob)).toBe("free");
    // Other users' plans are private.
    await expect(t.asUser(bob, "select public.plan_of($1)", [alice])).rejects.toThrow(/permission denied/);
  });

  it("the free plan's photo limit counts photos outside the trash", async () => {
    await t.asService("update public.plans set max_photos = 2 where id = 'free'");
    await addPhoto(alice, "p1");
    await addPhoto(alice, "p2");
    await expect(addPhoto(alice, "p3")).rejects.toThrow(/at most 2 photos/);
    await addPhoto(bob, "p1"); // limits are per account
    // A photo in the trash does not count; restoring it over the limit is refused.
    await t.asUser(alice, "update public.photos set deleted_at = now() where id = 'p1'");
    await addPhoto(alice, "p3");
    await expect(t.asUser(alice, "update public.photos set deleted_at = null where id = 'p1'")).rejects.toThrow(/at most 2 photos/);
    // Editing a photo that is already counted is fine at the limit.
    await t.asUser(alice, "update public.photos set record = '{}' where id = 'p2'");
    // A paid plan has no photo limit.
    await subscribe(alice, "professional");
    await t.asUser(alice, "update public.photos set deleted_at = null where id = 'p1'");
    await addPhoto(alice, "p4");
  });

  it("errors about plan limits reveal nothing about other accounts", async () => {
    // Bob is at his photo limit and has stored most of his storage.
    await t.asService("update public.plans set max_photos = 1 where id = 'free'");
    await addPhoto(bob, "b1");
    await expect(addPhoto(bob, "b2")).rejects.toThrow(/at most 1 photos/);
    const asAlice = (sql: string, params: unknown[]) => t.asUser(alice, sql, params);
    const err = async (p: Promise<unknown>) => ((await p.then(() => null, (e: Error) => e)) as Error).message;
    const photoRow = "insert into public.photos (id, user_id, hash, file_size, record) values ('x', $1, $2, 1, '{}')";
    expect(await err(asAlice(photoRow, [bob, HASH]))).toMatch(/^new row violates row-level security/);
    await subscribe(bob, "professional");
    await t.asService("update public.plans set storage_bytes = $1 where id = 'professional'", [10 * MB]);
    await t.asUser(bob, "update public.photos set original_path = $1 where id = 'b1'", [`${bob}/b1`]);
    await t.asUser(bob, "insert into storage.objects (bucket_id, name, metadata) values ('originals', $1, $2)", [`${bob}/b1`, { size: 4 * MB }]);
    for (const [name, size] of [[`${bob}/b1x`, 7 * MB], [`${bob}/b1`, 7 * MB], [`${bob}/zz`, 1]] as const) {
      const message = await err(
        t.asUser(alice, "insert into storage.objects (bucket_id, name, metadata) values ('originals', $1, $2)", [name, { size }]),
      );
      expect(message).toMatch(/^new row violates row-level security/);
    }
  });
});

describe("original file storage", () => {
  const upload = (uid: string, name: string, size: number) =>
    t.asUser(uid, "insert into storage.objects (bucket_id, name, metadata) values ('originals', $1, $2)", [name, { size }]);

  beforeEach(async () => {
    await subscribe(alice, "professional");
    await addPhoto(alice, "p1", { original: true, fileSize: 5 * MB });
  });

  it("an original can be uploaded only to the owner's folder for one of their photos", async () => {
    await upload(alice, `${alice}/p1`, 5 * MB);
    const refused = /row-level security/;
    await expect(upload(alice, `${alice}/p2`, MB)).rejects.toThrow(refused); // no photo row
    await expect(upload(bob, `${alice}/p1-copy`, MB)).rejects.toThrow(refused);
    await subscribe(bob, "professional");
    await addPhoto(bob, "p1", { original: true });
    await expect(upload(bob, `${alice}/p1`, MB)).rejects.toThrow(/row-level security/);
  });

  it("only the owner reads or deletes an original", async () => {
    await upload(alice, `${alice}/p1`, 5 * MB);
    expect((await t.asUser(bob, "select name from storage.objects")).rows).toEqual([]);
    expect((await t.asUser(bob, "delete from storage.objects")).affectedRows).toBe(0);
    expect((await t.asAnon("select name from storage.objects")).rows).toEqual([]);
    expect((await t.asUser(alice, "select name from storage.objects")).rows).toEqual([{ name: `${alice}/p1` }]);
    expect((await t.asUser(alice, "delete from storage.objects")).affectedRows).toBe(1);
  });

  it("the plan's storage limit counts the files actually stored", async () => {
    await t.asService("update public.plans set storage_bytes = $1 where id = 'professional'", [8 * MB]);
    await upload(alice, `${alice}/p1`, 5 * MB);
    await addPhoto(alice, "p2", { original: true });
    await expect(upload(alice, `${alice}/p2`, 4 * MB)).rejects.toThrow(/stores at most 8388608 bytes/);
    // What the photo rows say does not matter: forgetting the path, declaring size 0, moving the
    // photo to a new id or deleting its row leaves the stored file counted.
    await t.asUser(alice, "update public.photos set original_path = null, file_size = 0 where id = 'p1'");
    await expect(upload(alice, `${alice}/p2`, 4 * MB)).rejects.toThrow(/stores at most/);
    await expect(t.asUser(alice, "update public.photos set id = 'p1b' where id = 'p1'")).rejects.toThrow(/id of a row cannot change/);
    await t.asUser(alice, "delete from public.photos where id = 'p1'");
    await expect(upload(alice, `${alice}/p2`, 4 * MB)).rejects.toThrow(/stores at most/);
    // Deleting the file frees its space.
    await t.asUser(alice, "delete from storage.objects where name = $1", [`${alice}/p1`]);
    await upload(alice, `${alice}/p2`, 4 * MB);
    // The free plan stores no originals.
    await subscribe(alice, "professional", "canceled");
    await addPhoto(alice, "p3", { original: true });
    await expect(upload(alice, `${alice}/p3`, 1)).rejects.toThrow(/Free plan stores at most 0 bytes/);
  });
});

describe("preview storage", () => {
  const put = (uid: string, name: string, size = 300 * 1024) =>
    t.asUser(uid, "insert into storage.objects (bucket_id, name, metadata) values ('previews', $1, $2)", [name, { size }]);
  const upload = (uid: string, name: string, size: number) =>
    t.asUser(uid, "insert into storage.objects (bucket_id, name, metadata) values ('originals', $1, $2)", [name, { size }]);

  it("previews are stored for the user's own photos, on every plan, outside the storage limit", async () => {
    await addPhoto(alice, "p1");
    // Free plan: no originals, but previews.
    await put(alice, `${alice}/p1/thumbnail.jpg`, 30 * 1024);
    await put(alice, `${alice}/p1/preview.jpg`);
    // Replacing a preview (Storage's upsert) is allowed too.
    expect((await t.asUser(alice, "update storage.objects set metadata = $1 where name = $2", [{ size: 1 }, `${alice}/p1/preview.jpg`])).affectedRows).toBe(1);
    const refused = /row-level security/;
    await expect(put(alice, `${alice}/p2/preview.jpg`)).rejects.toThrow(refused); // no photo row
    await expect(put(alice, `${alice}/p1/other.jpg`)).rejects.toThrow(refused); // only the two files
    await expect(put(alice, `${alice}/p1/x/preview.jpg`)).rejects.toThrow(refused);
    await expect(put(alice, `${alice}/p1.jpg`)).rejects.toThrow(refused);
    await expect(t.asUser(alice, "update storage.objects set name = $1 where name = $2", [`${alice}/p9/preview.jpg`, `${alice}/p1/preview.jpg`])).rejects.toThrow(refused);
    // Bob neither writes to Alice's folder nor sees, changes or deletes her previews.
    await addPhoto(bob, "p1");
    await expect(put(bob, `${alice}/p1/preview.jpg`)).rejects.toThrow(refused);
    expect((await t.asUser(bob, "select name from storage.objects")).rows).toEqual([]);
    expect((await t.asUser(bob, "update storage.objects set metadata = '{}'")).affectedRows).toBe(0);
    expect((await t.asUser(bob, "delete from storage.objects")).affectedRows).toBe(0);
    expect((await t.asAnon("select name from storage.objects")).rows).toEqual([]);
    expect((await t.asUser(alice, "delete from storage.objects where bucket_id = 'previews'")).affectedRows).toBe(2);
  });

  it("the plan's preview limit counts the preview files actually stored", async () => {
    const { rows } = await t.asService("select id, preview_bytes from public.plans order by sort_order");
    expect(rows).toEqual([
      { id: "free", preview_bytes: 1024 * MB },
      { id: "professional", preview_bytes: 50 * 1024 * MB },
      { id: "premium", preview_bytes: 200 * 1024 * MB },
    ]);
    await t.asService("update public.plans set preview_bytes = $1 where id = 'free'", [4 * MB]);
    await addPhoto(alice, "p1");
    await addPhoto(alice, "p2");
    await put(alice, `${alice}/p1/preview.jpg`, 3 * MB);
    await expect(put(alice, `${alice}/p2/preview.jpg`, 2 * MB)).rejects.toThrow(/Free plan stores at most 4194304 bytes of photo previews/);
    // Replacing a file counts its new size only.
    expect((await t.asUser(alice, "update storage.objects set metadata = $1 where name = $2", [{ size: 2 * MB }, `${alice}/p1/preview.jpg`])).affectedRows).toBe(1);
    await put(alice, `${alice}/p2/preview.jpg`, 2 * MB);
    // Files of a deleted photo row (or of one in the trash) keep counting until deleted.
    await t.asUser(alice, "delete from public.photos where id = 'p1'");
    await addPhoto(alice, "p3");
    await expect(put(alice, `${alice}/p3/preview.jpg`, 2 * MB)).rejects.toThrow(/stores at most/);
    await t.asUser(alice, "delete from storage.objects where name = $1", [`${alice}/p1/preview.jpg`]);
    await put(alice, `${alice}/p3/preview.jpg`, 2 * MB);
    // Originals do not count towards it, nor previews towards the originals' limit.
    await subscribe(alice, "professional");
    await t.asService("update public.plans set preview_bytes = $1, storage_bytes = $1 where id = 'professional'", [5 * MB]);
    await addPhoto(alice, "p4", { original: true });
    await upload(alice, `${alice}/p4`, 5 * MB);
    await put(alice, `${alice}/p4/preview.jpg`, 1 * MB);
    // Without a limit (null) anything goes.
    await t.asService("update public.plans set preview_bytes = null where id = 'professional'");
    await put(alice, `${alice}/p4/thumbnail.jpg`, 100 * MB);
  });

  it("the bucket takes small JPEGs only", async () => {
    const { rows } = await t.asService("select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'previews'");
    expect(rows).toEqual([{ public: false, file_size_limit: 3 * MB, allowed_mime_types: ["image/jpeg"] }]);
  });
});

describe("preview versions", () => {
  it("rows are the user's own, for their photos, and outlive the photo as orphans", async () => {
    await addPhoto(alice, "p1");
    await t.asUser(alice, "insert into public.photo_previews (photo_id, rendered_from) values ('p1', 5)");
    await expect(t.asUser(alice, "insert into public.photo_previews (photo_id, rendered_from) values ('p2', 5)")).rejects.toThrow(/row-level security/);
    await t.asUser(alice, "insert into public.photo_previews (photo_id, rendered_from) values ('p1', 7) on conflict (user_id, photo_id) do update set rendered_from = excluded.rendered_from");
    expect((await t.asUser(alice, "select photo_id, rendered_from::int from public.photo_previews")).rows).toEqual([{ photo_id: "p1", rendered_from: 7 }]);
    // Bob sees and changes nothing of it, and cannot write a row for Alice.
    expect((await t.asUser(bob, "select * from public.photo_previews")).rows).toEqual([]);
    expect((await t.asUser(bob, "update public.photo_previews set rendered_from = 1")).affectedRows).toBe(0);
    expect((await t.asUser(bob, "delete from public.photo_previews")).affectedRows).toBe(0);
    await addPhoto(bob, "p1");
    await expect(t.asUser(bob, "insert into public.photo_previews (user_id, photo_id, rendered_from) values ($1, 'p1', 1)", [alice])).rejects.toThrow(/row-level security/);
    await expect(t.asAnon("select * from public.photo_previews")).rejects.toThrow(/permission denied/);
    // The photo goes: its previews are orphans (for Alice only), to be deleted with their row.
    expect((await t.asUser(alice, "select * from public.orphaned_previews() as id")).rows).toEqual([]);
    await t.asUser(alice, "delete from public.photos where id = 'p1'");
    expect((await t.asUser(alice, "select * from public.orphaned_previews() as id")).rows).toEqual([{ id: "p1" }]);
    expect((await t.asUser(bob, "select * from public.orphaned_previews() as id")).rows).toEqual([]);
    expect((await t.asUser(alice, "delete from public.photo_previews")).affectedRows).toBe(1);
    // A row cannot be moved to another owner, nor to a photo that is not the user's.
    await addPhoto(alice, "p3");
    await t.asUser(alice, "insert into public.photo_previews (photo_id, rendered_from) values ('p3', 1)");
    await expect(t.asUser(alice, "update public.photo_previews set user_id = $1", [bob])).rejects.toThrow(/permission denied/);
    await expect(t.asUser(alice, "update public.photo_previews set photo_id = 'p4'")).rejects.toThrow(/row-level security/);
  });
});

describe("original transfer", () => {
  const upload = (uid: string, name: string, size: number) =>
    t.asUser(uid, "insert into storage.objects (bucket_id, name, metadata) values ('originals', $1, $2)", [name, { size }]);
  const revisionOf = async (uid: string, id: string) =>
    (await t.asUser(uid, "select revision::int as r, updated_at::text as at from public.photos where id = $1", [id])).rows[0];

  it("setting a photo's original path keeps its revision; any other change raises it", async () => {
    await addPhoto(alice, "p1");
    const before = await revisionOf(alice, "p1");
    await t.asUser(alice, "update public.photos set original_path = $1 where id = 'p1'", [`${alice}/p1`]);
    expect(await revisionOf(alice, "p1")).toEqual(before);
    // A device that read the row before can still write its record.
    expect((await t.asUser(alice, "update public.photos set record = '{\"rating\":2}' where id = 'p1' and revision = $1 returning id", [before.r])).rows).toHaveLength(1);
    const after = await revisionOf(alice, "p1");
    expect(after.r).toBeGreaterThan(before.r as number);
    // Together with another column it is a change.
    await t.asUser(alice, "update public.photos set original_path = null, file_size = 7 where id = 'p1'");
    expect((await revisionOf(alice, "p1")).r).toBeGreaterThan(after.r as number);
    // Other tables keep raising it on every update.
    await t.asUser(alice, "insert into public.albums (id, record) values ('a1', '{}')");
    const album = (await t.asUser(alice, "select revision::int as r from public.albums")).rows[0].r as number;
    await t.asUser(alice, "update public.albums set record = '{}'");
    expect((await t.asUser(alice, "select revision::int as r from public.albums")).rows[0].r).toBeGreaterThan(album);
  });

  it("lists which of the user's photos have their original stored, the plan's room and orphans", async () => {
    await subscribe(alice, "professional");
    await t.asService("update public.plans set storage_bytes = $1 where id = 'professional'", [10 * MB]);
    await addPhoto(alice, "p1", { original: true });
    await addPhoto(alice, "p2", { original: true });
    await addPhoto(alice, "p3");
    await upload(alice, `${alice}/p1`, 3 * MB);
    const states = async (uid: string) => (await t.asUser(uid, "select photo_id, stored from public.original_states() order by photo_id")).rows;
    expect(await states(alice)).toEqual([
      { photo_id: "p1", stored: true },
      { photo_id: "p2", stored: false },
      { photo_id: "p3", stored: false },
    ]);
    expect((await t.asUser(alice, "select limit_bytes::int as l, used_bytes::int as u from public.original_storage()")).rows).toEqual([{ l: 10 * MB, u: 3 * MB }]);
    // Bob sees none of it; on the free plan his limit is 0.
    expect(await states(bob)).toEqual([]);
    expect((await t.asUser(bob, "select limit_bytes::int as l, used_bytes::int as u from public.original_storage()")).rows).toEqual([{ l: 0, u: 0 }]);
    expect((await t.asUser(bob, "select * from public.orphaned_originals()")).rows).toEqual([]);
    // The photo row goes: its stored file is an orphan (for Alice only) until deleted.
    expect((await t.asUser(alice, "select * from public.orphaned_originals()")).rows).toEqual([]);
    await t.asUser(alice, "delete from public.photos where id = 'p1'");
    expect((await t.asUser(alice, "select * from public.orphaned_originals()")).rows).toEqual([{ name: `${alice}/p1` }]);
    expect((await t.asUser(bob, "select * from public.orphaned_originals()")).rows).toEqual([]);
    expect((await t.asUser(alice, "delete from storage.objects where name = $1", [`${alice}/p1`])).affectedRows).toBe(1);
    expect((await t.asUser(alice, "select used_bytes::int as u from public.original_storage()")).rows).toEqual([{ u: 0 }]);
    // A virtual copy keeps its master's file when the master's row is deleted.
    await addPhoto(alice, "p2-copy");
    await t.asUser(alice, "update public.photos set record = $1 where id = 'p2-copy'", [{ id: "p2-copy", virtualCopyOf: "p2" }]);
    await upload(alice, `${alice}/p2`, MB);
    await t.asUser(alice, "delete from public.photos where id = 'p2'");
    expect((await t.asUser(alice, "select * from public.orphaned_originals()")).rows).toEqual([]);
    await t.asUser(alice, "delete from public.photos where id = 'p2-copy'");
    expect((await t.asUser(alice, "select * from public.orphaned_originals()")).rows).toEqual([{ name: `${alice}/p2` }]);
    // Bob's copy naming Alice's photo id keeps nothing of hers.
    await addPhoto(bob, "c");
    await t.asUser(bob, "update public.photos set record = $1 where id = 'c'", [{ id: "c", virtualCopyOf: "p2" }]);
    expect((await t.asUser(alice, "select * from public.orphaned_originals()")).rows).toEqual([{ name: `${alice}/p2` }]);
    // Unlimited plans report no limit; anonymous callers may not ask.
    await t.asService("update public.plans set storage_bytes = null where id = 'professional'");
    expect((await t.asUser(alice, "select limit_bytes from public.original_storage()")).rows).toEqual([{ limit_bytes: null }]);
    for (const fn of ["original_states", "original_storage", "orphaned_originals"]) {
      await expect(t.asAnon(`select * from public.${fn}()`)).rejects.toThrow(/permission denied/);
    }
  });
});
