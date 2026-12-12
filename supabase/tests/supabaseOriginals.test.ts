import "fake-indexeddb/auto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openCatalog } from "@/modules/catalog/db";
import { addPhoto, getOriginal } from "@/modules/catalog/repository";
import type { Photo } from "@/modules/catalog/types";
import { syncAs } from "@/modules/sync/engine";
import { idbLocal } from "@/modules/sync/idbLocal";
import { idbOriginals, storeDownloadedOriginal } from "@/modules/sync/idbOriginals";
import { syncOriginals } from "@/modules/sync/originals";
import { supabaseOriginals } from "@/modules/sync/supabaseOriginals";
import { supabaseRemote } from "@/modules/sync/supabaseRemote";
import { available, startLocalApi, type LocalApi } from "./postgrest";

/**
 * Original files through the real client library: the database side through PostgREST on
 * PostgreSQL with the migrations, Storage through a stand-in that writes `storage.objects` as
 * the user, so the bucket's policies and the plan's limit decide (storageStub.ts; not the real
 * Storage server).
 */

function photo(id: string): Photo {
  return {
    id,
    fileName: `${id}.jpg`,
    kind: "jpeg",
    mimeType: "image/jpeg",
    fileSize: 10,
    hash: "e".repeat(64),
    importedAt: 1,
    folder: "",
    metadata: {},
    width: 1,
    height: 1,
    rating: 0,
    flag: null,
    colorLabel: null,
    favorite: false,
    albumIds: [],
  };
}

const previews = { thumbnail: new Blob(["t"], { type: "image/jpeg" }), preview: new Blob(["p"], { type: "image/jpeg" }) };
let n = 0;

describe.skipIf(!available())("originals through Supabase (PostgREST + Storage stand-in)", () => {
  let api: LocalApi;
  beforeAll(async () => {
    api = await startLocalApi();
  }, 60_000);
  afterAll(async () => {
    await api?.stop();
  });

  const subscribe = (uid: string, plan: string) => api.sql(`insert into public.subscriptions (user_id, plan_id, status) values ('${uid}', '${plan}', 'active')`);

  it("a paid plan's originals are uploaded by one device and downloaded by another, without a record change", async () => {
    const email = `owner${++n}@example.test`;
    const uid = api.createUser(email);
    subscribe(uid, "professional");
    const account = { id: uid, email };
    const client = api.clientFor(uid);
    const [a, b] = await Promise.all([openCatalog(`so-a-${n}`), openCatalog(`so-b-${n}`)]);
    await addPhoto(a, photo("p1"), new Blob(["raw bytes of p1"], { type: "image/jpeg" }), previews);
    await addPhoto(a, photo("p2"), new Blob(["p2"], { type: "image/jpeg" }), previews);
    for (const db of [a, b]) await syncAs(idbLocal(db), supabaseRemote(client), account, () => true);
    const revisions = await supabaseRemote(client).revisions("photos");

    const remote = supabaseOriginals(client, uid);
    expect(await syncOriginals(idbOriginals(a), remote, { upload: true })).toEqual({
      uploaded: 2,
      bytes: 17,
      removed: 0,
      notUploaded: 0,
      planStoresNone: false,
      errors: [],
    });
    expect(await syncOriginals(idbOriginals(a), remote, { upload: true })).toMatchObject({ uploaded: 0, errors: [] });
    expect(await remote.storage()).toEqual({ limit: 200 * 1024 ** 3, used: 17 });
    // Setting original_path left the records' revisions alone: B's next sync has nothing to do.
    expect(await supabaseRemote(client).revisions("photos")).toEqual(revisions);
    expect(await syncAs(idbLocal(b), supabaseRemote(client), account, () => true)).toMatchObject({ uploaded: 0, downloaded: 0, merged: 0 });

    // B has the record without the file; it downloads it when needed.
    const p1 = (await b.get("photos", "p1"))!;
    expect(await getOriginal(b, p1)).toBeUndefined();
    const file = await remote.download("p1");
    expect(await file!.text()).toBe("raw bytes of p1");
    await storeDownloadedOriginal(b, p1, file!);
    expect(await (await getOriginal(b, p1))!.text()).toBe("raw bytes of p1");
    expect(await remote.download("nothing-here")).toBeNull();
    // B has the original now, and does not upload it again.
    expect(await syncOriginals(idbOriginals(b), remote, { upload: true })).toMatchObject({ uploaded: 0, errors: [] });
  });

  it("lists states page by page, and deletes the files of photos deleted in the cloud", async () => {
    const uid = api.createUser(`pages${++n}@example.test`);
    subscribe(uid, "premium");
    const client = api.clientFor(uid);
    const records = supabaseRemote(client);
    const remote = supabaseOriginals(client, uid, 2);
    const ids = ["p1", "p2", "p3", "p4", "p5", "p6", "p7"];
    for (const id of ids) {
      await records.insert("photos", id, photo(id));
      if (id !== "p4") expect(await remote.upload(id, new Blob([id]), "image/jpeg")).toBe("ok");
    }
    const expected = new Map(ids.map((id) => [id, id !== "p4"]));
    expect(await remote.states()).toEqual(expected);
    // The server returns at most MAX_ROWS (5) rows per request, fewer than asked for.
    expect(await supabaseOriginals(client, uid).states()).toEqual(expected);
    // A photo deleted while the pages are read does not make the list skip another one.
    let deleted = false;
    const deleting = supabaseOriginals(
      api.clientFor(uid, (url) => {
        if (!deleted && url.includes("/rpc/original_states")) {
          deleted = true;
          api.sql(`delete from public.photos where user_id = '${uid}' and id = 'p1'`);
        }
      }),
      uid,
      2,
    );
    expect(await deleting.states()).toEqual(expected);
    await records.insert("photos", "p1", photo("p1"));
    api.sql(`update public.photos set original_path = '${uid}/p1' where id = 'p1' and user_id = '${uid}'`);
    // A second upload of a stored file is "exists", not an error, and changes nothing.
    expect(await remote.upload("p1", new Blob(["other"]), "image/jpeg")).toBe("exists");
    expect(await (await remote.download("p1"))!.text()).toBe("p1");
    // Deleted in the cloud: the file is an orphan until the next sync deletes it.
    for (const id of ["p2", "p3", "p5"]) expect(await records.remove("photos", id, (await records.revisions("photos")).get(id)!)).toBe("ok");
    expect((await remote.orphans()).sort()).toEqual([`${uid}/p2`, `${uid}/p3`, `${uid}/p5`]);
    expect(await syncOriginals({ list: async () => [], read: async () => null }, remote, { upload: false })).toMatchObject({ removed: 3, errors: [] });
    expect(await remote.orphans()).toEqual([]);
    expect(api.sql(`select count(*) from storage.objects where bucket_id = 'originals' and name like '${uid}/%'`).trim()).toBe("3");
  });

  it("the plan decides: no uploads on the free plan, the limit refuses what does not fit, others' files are private", async () => {
    const alice = api.createUser(`alice${++n}@example.test`);
    const bob = api.createUser(`bob${n}@example.test`);
    const asAlice = api.clientFor(alice);
    await supabaseRemote(asAlice).insert("photos", "p1", photo("p1"));
    const remote = supabaseOriginals(asAlice, alice);
    expect(await remote.storage()).toEqual({ limit: 0, used: 0 });
    const free = await openCatalog(`so-free-${n}`);
    await addPhoto(free, photo("p1"), new Blob(["x"]), previews);
    expect(await syncOriginals(idbOriginals(free), remote, { upload: true })).toMatchObject({ uploaded: 0, planStoresNone: true, errors: [] });
    // Uploading anyway is refused by the database.
    await expect(remote.upload("p1", new Blob(["x"]), "image/jpeg")).rejects.toThrow(/Uploading the original: .*Free plan stores at most 0 bytes/);
    subscribe(alice, "professional");
    expect(await remote.upload("p1", new Blob(["x"]), "image/jpeg")).toBe("ok");
    // Bob neither reads Alice's file nor writes into her folder.
    expect(await supabaseOriginals(api.clientFor(bob), alice).download("p1")).toBeNull();
    await expect(supabaseOriginals(api.clientFor(bob), alice).upload("p1", new Blob(["y"]), "image/jpeg")).rejects.toThrow();
    expect(await supabaseOriginals(api.clientFor(bob), bob).states()).toEqual(new Map());
  });
});
