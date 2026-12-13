import { describe, expect, it } from "vitest";
import { collectFromDataTransfer, collectFromFileList, MAX_FILES } from "./collectFiles";

// Stand-ins for the browser's FileSystemEntry API, which a dropped folder is read through.
// Directories hand out their children in small batches, as Chromium does (100 at a time).
function fileEntry(name: string, opts: { unreadable?: boolean } = {}): FileSystemEntry {
  return {
    isFile: true,
    isDirectory: false,
    name,
    file: (resolve: (f: File) => void, reject: (e: Error) => void) =>
      setTimeout(() => (opts.unreadable ? reject(new Error("NotFoundError")) : resolve(new File(["x"], name)))),
  } as unknown as FileSystemEntry;
}

function dirEntry(name: string, children: FileSystemEntry[], opts: { batch?: number; failAfter?: number } = {}): FileSystemEntry {
  const batch = opts.batch ?? 2;
  return {
    isFile: false,
    isDirectory: true,
    name,
    createReader: () => {
      let next = 0;
      return {
        readEntries: (resolve: (e: FileSystemEntry[]) => void, reject: (e: Error) => void) =>
          setTimeout(() => {
            if (opts.failAfter !== undefined && next >= opts.failAfter) return reject(new Error("NotReadableError"));
            const part = children.slice(next, next + batch);
            next += part.length;
            resolve(part);
          }),
      };
    },
  } as unknown as FileSystemEntry;
}

function drop(entries: (FileSystemEntry | null)[], files: File[] = []): DataTransfer {
  return { items: entries.map((e) => ({ webkitGetAsEntry: () => e })), files } as unknown as DataTransfer;
}

describe("collectFromDataTransfer", () => {
  it("walks dropped folders recursively, across every batch, keeping relative paths", async () => {
    const trip = dirEntry("Trip", [
      fileEntry("a.jpg"),
      fileEntry("b.CR2"),
      fileEntry("notes.txt"),
      dirEntry("Day 2", [fileEntry("c.png"), fileEntry("clip.mov"), fileEntry("d.tif"), dirEntry("empty", [])]),
      fileEntry("e.nef"),
    ]);
    const result = await collectFromDataTransfer(drop([trip, fileEntry("loose.jpeg")]));
    expect(result.files.map((f) => f.name)).toEqual(["Trip/a.jpg", "Trip/b.CR2", "Trip/Day 2/c.png", "Trip/Day 2/d.tif", "Trip/e.nef", "loose.jpeg"]);
    expect(result.skipped).toEqual(["Trip/notes.txt", "Trip/Day 2/clip.mov"]);
    expect(result.files[0].blob).toBeInstanceOf(File);
  });

  it("skips what cannot be read instead of failing the whole drop", async () => {
    const result = await collectFromDataTransfer(
      drop([dirEntry("Card", [fileEntry("a.jpg"), fileEntry("gone.jpg", { unreadable: true }), fileEntry("b.jpg"), fileEntry("c.jpg")], { failAfter: 2 })]),
    );
    // The first batch (a, gone) reads; the folder's second batch fails, so b and c are never reached.
    expect(result.files.map((f) => f.name)).toEqual(["Card/a.jpg"]);
    expect(result.skipped).toEqual(["Card/gone.jpg", "Card/"]);
  });

  it(`takes at most ${MAX_FILES} files and reports the rest as skipped`, async () => {
    const many = Array.from({ length: MAX_FILES + 3 }, (_, i) => fileEntry(`img${i}.jpg`));
    const result = await collectFromDataTransfer(drop([dirEntry("Big", many, { batch: 100 })]));
    expect(result.files).toHaveLength(MAX_FILES);
    expect(result.skipped).toEqual([`Big/img${MAX_FILES}.jpg`, `Big/img${MAX_FILES + 1}.jpg`, `Big/img${MAX_FILES + 2}.jpg`]);
  }, 30_000);

  it("falls back to the plain file list when the drop has no entries", async () => {
    const result = await collectFromDataTransfer(drop([null], [new File(["x"], "a.jpg"), new File(["x"], "b.doc")]));
    expect(result.files.map((f) => f.name)).toEqual(["a.jpg"]);
    expect(result.skipped).toEqual(["b.doc"]);
  });
});

describe("collectFromFileList", () => {
  it("keeps a picked folder's relative paths and ignores other files", () => {
    const withPath = (name: string, path: string) => Object.assign(new File(["x"], name), { webkitRelativePath: path });
    const result = collectFromFileList([withPath("a.jpg", "Shoot/a.jpg"), withPath("b.xmp", "Shoot/b.xmp"), new File(["x"], "c.arw")]);
    expect(result.files.map((f) => f.name)).toEqual(["Shoot/a.jpg", "c.arw"]);
    expect(result.skipped).toEqual(["Shoot/b.xmp"]);
  });
});
