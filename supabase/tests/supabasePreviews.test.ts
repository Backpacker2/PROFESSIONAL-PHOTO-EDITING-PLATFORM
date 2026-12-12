import "fake-indexeddb/auto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openCatalog } from "@/modules/catalog/db";
import { addPhoto, getPreviews, putEdit, putPreviews } from "@/modules/catalog/repository";
import type { Photo } from "@/modules/catalog/types";
import { commitEdit, createEditDocument } from "@/modules/develop/editDocument";
import { cloneSettings } from "@/modules/develop/settings";
import { syncAs } from "@/modules/sync/engine";
import { idbLocal } from "@/modules/sync/idbLocal";
import { idbPreviews } from "@/modules/sync/idbPreviews";
import { syncPreviews } from "@/modules/sync/previews";
import { supabasePreviews } from "@/modules/sync/supabasePreviews";
import { supabaseRemote } from "@/modules/sync/supabaseRemote";
import { available, startLocalApi, type LocalApi } from "./postgrest";

/**
 * The preview transfer through the real client library: the database side through PostgREST on
 * PostgreSQL with the migrations, Storage through a stand-in that writes `storage.objects` as
 * the user, so the bucket's policies decide (storageStub.ts; not the real Storage server).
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

const jpeg = (text: string) => new Blob([text], { type: "image/jpeg" });
let n = 0;

describe.skipIf(!available())("previews through Supabase (PostgREST + Storage stand-in)", () => {
  let api: LocalApi;
  beforeAll(async () => {
    api = await startLocalApi();
  }, 60_000);
  afterAll(async () => {
    await api?.stop();
  });

  it("an imported photo shows on the account's other device, and its edit's previews follow", async () => {
    const email = `owner${++n}@example.test`;
    const uid = api.createUser(email);
    const account = { id: uid, email };
    const client = api.clientFor(uid);
    const [a, b] = await Promise.all([openCatalog(`sp-a-${n}`), openCatalog(`sp-b-${n}`)]);
    await addPhoto(a, photo("p1"), new Blob([new Uint8Array([1])]), { thumbnail: jpeg("thumb-a"), preview: jpeg("preview-a") });

    for (const db of [a, b]) await syncAs(idbLocal(db), supabaseRemote(client), account, () => true);
    expect(await syncPreviews(idbPreviews(a), supabasePreviews(client, uid))).toEqual({ uploaded: 1, downloaded: 0, removed: 0, errors: [] });
    expect(await syncPreviews(idbPreviews(b), supabasePreviews(client, uid))).toMatchObject({ downloaded: 1, errors: [] });
    expect(await (await getPreviews(b, "p1"))!.thumbnail.text()).toBe("thumb-a");
    expect((await getPreviews(b, "p1"))!.preview.type).toBe("image/jpeg");
    expect(await syncPreviews(idbPreviews(b), supabasePreviews(client, uid))).toEqual({ uploaded: 0, downloaded: 0, removed: 0, errors: [] });

    // A edits and renders; the edit and then its previews reach B.
    const doc = createEditDocument("p1", false);
    const settings = cloneSettings(doc.settings);
    settings.light.exposure = 1;
    const edit = commitEdit(doc, settings, "Exposure");
    await putEdit(a, edit);
    await putPreviews(a, { photoId: "p1", thumbnail: jpeg("thumb-edit"), preview: jpeg("preview-edit"), renderedFrom: edit.updatedAt });
    for (const db of [a, b]) await syncAs(idbLocal(db), supabaseRemote(client), account, () => true);
    expect(await syncPreviews(idbPreviews(a), supabasePreviews(client, uid))).toMatchObject({ uploaded: 1, errors: [] });
    expect(await syncPreviews(idbPreviews(b), supabasePreviews(client, uid))).toMatchObject({ downloaded: 1, errors: [] });
    expect(await (await getPreviews(b, "p1"))!.preview.text()).toBe("preview-edit");
    expect((await getPreviews(b, "p1"))!.renderedFrom).toBe(edit.updatedAt);
  });

  it("lists every version page by page, and deletes the files of photos deleted in the cloud", async () => {
    const email = `pages${++n}@example.test`;
    const uid = api.createUser(email);
    const client = api.clientFor(uid);
    const remote = supabaseRemote(client);
    const previews = supabasePreviews(client, uid, 2);
    const ids = ["p1", "p2", "p3", "p4", "p5", "p6", "p7"];
    for (const id of ids) {
      await remote.insert("photos", id, photo(id));
      await previews.upload(id, { thumbnail: jpeg(`${id}-t`), preview: jpeg(`${id}-p`) }, 0);
    }
    expect([...(await previews.versions()).keys()]).toEqual(ids);
    // The server returns at most MAX_ROWS (5) rows per request, fewer than asked for.
    expect([...(await supabasePreviews(client, uid).versions()).keys()]).toEqual(ids);
    expect(await previews.orphans()).toEqual([]);
    // A row deleted while the pages are read does not make the list skip another one.
    let deleted = false;
    const deleting = supabasePreviews(
      api.clientFor(uid, (url) => {
        if (!deleted && url.includes("/photo_previews")) {
          deleted = true;
          api.sql(`delete from public.photo_previews where user_id = '${uid}' and photo_id = 'p1'`);
        }
      }),
      uid,
      2,
    );
    expect([...(await deleting.versions()).keys()]).toEqual(ids);
    expect([...(await previews.versions()).keys()]).toEqual(ids.slice(1));
    await previews.upload("p1", { thumbnail: jpeg("p1-t"), preview: jpeg("p1-p") }, 0);
    const revision = (await remote.revisions("photos")).get("p2")!;
    expect(await remote.remove("photos", "p2", revision)).toBe("ok");
    expect(await previews.orphans()).toEqual(["p2"]);
    expect(await syncPreviews({ list: async () => [], read: async () => null, write: async () => false }, previews)).toMatchObject({ removed: 1, errors: [] });
    expect(await previews.download("p2")).toBeNull();
    expect(await previews.orphans()).toEqual([]);
    expect(api.sql(`select count(*) from storage.objects where name like '${uid}/p2/%'`).trim()).toBe("0");
    expect(await (await previews.download("p3"))!.thumbnail.text()).toBe("p3-t");
  });

  it("previews are private, for the user's own photos, small JPEGs only", async () => {
    const alice = api.createUser(`alice${++n}@example.test`);
    const bob = api.createUser(`bob${n}@example.test`);
    const asAlice = api.clientFor(alice);
    const asBob = api.clientFor(bob);
    await supabaseRemote(asAlice).insert("photos", "p1", photo("p1"));
    await supabasePreviews(asAlice, alice).upload("p1", { thumbnail: jpeg("t"), preview: jpeg("p") }, 0);
    // Bob reads nothing of Alice's and cannot write into her folder (nor into his own without a photo).
    expect(await supabasePreviews(asBob, alice).download("p1")).toBeNull();
    expect(await supabasePreviews(asBob, bob).versions()).toEqual(new Map());
    await expect(supabasePreviews(asBob, alice).upload("p1", { thumbnail: jpeg("x"), preview: jpeg("x") }, 0)).rejects.toThrow(/Uploading the thumbnail/);
    await expect(supabasePreviews(asBob, bob).upload("p1", { thumbnail: jpeg("x"), preview: jpeg("x") }, 0)).rejects.toThrow(/row-level security/);
    // The bucket's limits.
    const big = new Blob([new Uint8Array(3 * 1024 * 1024 + 1)], { type: "image/jpeg" });
    const { error: tooBig } = await asAlice.storage.from("previews").upload(`${alice}/p1/preview.jpg`, big, { upsert: true });
    expect(tooBig?.message).toMatch(/maximum allowed size/);
    const png = new Blob(["png"], { type: "image/png" });
    const { error: wrongType } = await asAlice.storage.from("previews").upload(`${alice}/p1/thumbnail.jpg`, png, { upsert: true });
    expect(wrongType?.message).toMatch(/mime type/);
    const { error: otherName } = await asAlice.storage.from("previews").upload(`${alice}/p1/other.jpg`, jpeg("x"));
    expect(otherName?.message).toMatch(/row-level security/);
    // A rejected token reads nothing and fails loudly.
    await expect(supabasePreviews(api.clientWithToken("not-a-valid-token"), alice).versions()).rejects.toThrow(/Listing previews/);
  });
});
