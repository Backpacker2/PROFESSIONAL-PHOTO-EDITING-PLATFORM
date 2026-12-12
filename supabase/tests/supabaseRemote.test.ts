import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Photo } from "@/modules/catalog/types";
import { sync } from "@/modules/sync/engine";
import { MemoryLocal } from "@/modules/sync/memoryLocal";
import { FETCH_CHUNK_EDITS, supabaseRemote } from "@/modules/sync/supabaseRemote";
import { MAX_ROWS, available, startLocalApi, type LocalApi } from "./postgrest";

/**
 * The Supabase adapter through the real client library and PostgREST (the API server Supabase
 * runs) against PostgreSQL with the migrations. Skipped when PostgreSQL's server binaries or
 * PostgREST are not installed (see postgrest.ts).
 */

function photo(id: string, rating = 0): Photo {
  return {
    id,
    fileName: `${id}.jpg`,
    kind: "jpeg",
    mimeType: "image/jpeg",
    fileSize: 10,
    hash: "d".repeat(64),
    importedAt: 1,
    folder: "",
    metadata: {},
    width: 1,
    height: 1,
    rating,
    flag: null,
    colorLabel: null,
    favorite: false,
    albumIds: [],
  };
}

describe.skipIf(!available())("Supabase adapter (PostgREST + PostgreSQL)", () => {
  let api: LocalApi;
  beforeAll(async () => {
    api = await startLocalApi();
  }, 60_000);
  afterAll(async () => {
    await api?.stop();
  });

  it("syncs two devices through the API, with conditional writes", async () => {
    const uid = api.createUser("owner@example.test");
    const remote = supabaseRemote(api.clientFor(uid));
    const a = new MemoryLocal();
    const b = new MemoryLocal();
    a.set("photos", "p1", photo("p1"));
    a.set("albums", "al1", { id: "al1", name: "Trip" });
    expect(await sync(a, remote)).toMatchObject({ uploaded: 2, errors: [] });
    expect(await sync(b, remote)).toMatchObject({ downloaded: 2, errors: [] });
    expect(b.get("photos", "p1")).toEqual(photo("p1"));

    // Revisions: a stale write is refused, a current one raises the revision.
    const seen = (await remote.revisions("photos")).get("p1")!;
    expect(await remote.update("photos", "p1", photo("p1", 5), seen + 1000)).toBe("conflict");
    expect(await remote.update("photos", "p1", photo("p1", 5), seen)).toBeGreaterThan(seen);
    expect(await remote.insert("photos", "p1", photo("p1"))).toBe("exists");
    expect(await sync(b, remote)).toMatchObject({ downloaded: 1 });
    expect((b.get("photos", "p1") as Photo).rating).toBe(5);

    // Deletes, conditional as well.
    expect(await remote.remove("albums", "al1", (await remote.revisions("albums")).get("al1")! + 1000)).toBe("conflict");
    b.delete("albums", "al1");
    expect(await sync(b, remote)).toMatchObject({ deletedThere: 1 });
    expect(await sync(a, remote)).toMatchObject({ deletedHere: 1 });
  });

  it("lists every record, page by page", async () => {
    const uid = api.createUser("pages@example.test");
    const remote = supabaseRemote(api.clientFor(uid), 3);
    const device = new MemoryLocal();
    for (let i = 0; i < 8; i++) device.set("albums", `al${i}`, { id: `al${i}` });
    await sync(device, remote);
    const listed = await remote.revisions("albums");
    expect([...listed.keys()].sort()).toEqual(["al0", "al1", "al2", "al3", "al4", "al5", "al6", "al7"]);
    expect((await remote.fetch("albums", ["al1", "al7", "missing"])).size).toBe(2);
  });

  it("completes listings and reads the server cuts short", async () => {
    const uid = api.createUser("capped@example.test");
    // Asks for 1000 rows at a time; the server returns at most MAX_ROWS.
    const remote = supabaseRemote(api.clientFor(uid));
    const keys = Array.from({ length: MAX_ROWS * 2 + 2 }, (_, i) => `al${String(i).padStart(2, "0")}`);
    for (const key of keys) await remote.insert("albums", key, { id: key });
    expect([...(await remote.revisions("albums")).keys()]).toEqual(keys);
    const fetched = await remote.fetch("albums", [...keys, "missing"]);
    expect([...fetched.keys()].sort()).toEqual(keys);
    expect(fetched.get("al03")?.value).toEqual({ id: "al03" });
  });

  it("misses no record when another device deletes one between pages", async () => {
    const uid = api.createUser("moving@example.test");
    const setup = supabaseRemote(api.clientFor(uid));
    for (let i = 0; i < 8; i++) await setup.insert("albums", `al${i}`, { id: `al${i}` });
    // After the first page (al0..al2) arrives, another device deletes al0.
    let requests = 0;
    const remote = supabaseRemote(
      api.clientFor(uid, () => {
        if (++requests === 1) api.sql(`delete from public.albums where user_id = '${uid}' and id = 'al0'`);
      }),
      3,
    );
    const listed = await remote.revisions("albums");
    // al0 may or may not be listed (it existed when the first page was read); al3 must be.
    expect([...listed.keys()].filter((k) => k !== "al0").sort()).toEqual(["al1", "al2", "al3", "al4", "al5", "al6", "al7"]);
  });

  it("reads edit documents a few at a time (they can be large)", async () => {
    const uid = api.createUser("edits@example.test");
    const ids = Array.from({ length: FETCH_CHUNK_EDITS + 3 }, (_, i) => `e${i}`);
    const setup = supabaseRemote(api.clientFor(uid));
    for (const id of ids) {
      await setup.insert("photos", id, photo(id));
      await setup.insert("edits", id, { photoId: id, settings: {} });
    }
    const asked: number[] = [];
    const remote = supabaseRemote(
      api.clientFor(uid, (url) => {
        const list = /photo_id=in\.\(([^)]*)\)/.exec(url);
        if (list) asked.push(list[1].split(",").length);
      }),
    );
    expect((await remote.fetch("edits", ids)).size).toBe(ids.length);
    expect(Math.max(...asked)).toBe(FETCH_CHUNK_EDITS);
  });

  it("fails rather than return a partial listing", async () => {
    // A rejected token: the listing must throw, never look like an empty cloud (which the engine
    // would read as "everything was deleted").
    const broken = supabaseRemote(api.clientWithToken("not-a-valid-token"));
    await expect(broken.revisions("photos")).rejects.toThrow(/Listing photos/);
    await expect(broken.fetch("photos", ["p1"])).rejects.toThrow(/Reading photos/);
  });

  it("sees only the signed-in user's records and reports the server's errors", async () => {
    const alice = api.createUser("alice@example.test");
    const bob = api.createUser("bob@example.test");
    const asAlice = supabaseRemote(api.clientFor(alice));
    const asBob = supabaseRemote(api.clientFor(bob));
    const revision = await asAlice.insert("photos", "secret", photo("secret"));
    if (typeof revision !== "number") throw new Error("insert failed");
    expect(await asBob.revisions("photos")).toEqual(new Map());
    expect(await asBob.fetch("photos", ["secret"])).toEqual(new Map());
    expect(await asBob.update("photos", "secret", photo("secret", 1), revision)).toBe("conflict");
    expect(await asBob.remove("photos", "secret", revision)).toBe("conflict");
    // A plan limit raised in the database reaches the engine as the error's message.
    api.sql("update public.plans set max_photos = 1 where id = 'free'");
    await expect(asAlice.insert("photos", "second", photo("second"))).rejects.toThrow(/at most 1 photos/);
    api.sql("update public.plans set max_photos = 500 where id = 'free'");
  });
});
