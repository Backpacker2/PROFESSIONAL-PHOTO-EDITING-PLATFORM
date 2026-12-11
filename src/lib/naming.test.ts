import { describe, expect, it } from "vitest";
import { applyNamingTemplate, sanitizeFileName, uniqueNames } from "./naming";
import { expandFolder } from "@/modules/import/importPhotos";

describe("naming templates", () => {
  const ctx = { fileName: "IMG_0042.CR3", sequence: 7, captureDate: Date.UTC(2024, 5, 9, 14, 3, 5), camera: "Canon EOS R5" };

  it("expands tokens", () => {
    expect(applyNamingTemplate("{date}_{seq:4}.{ext}", ctx)).toBe("20240609_0007.cr3");
    expect(applyNamingTemplate("{date:YYYY-MM-DD hh.mm.ss} {name}", ctx)).toBe("2024-06-09 14.03.05 IMG_0042");
    expect(applyNamingTemplate("{camera}-{seq}", ctx)).toBe("Canon EOS R5-7");
  });

  it("removes characters that are invalid in file names", () => {
    expect(sanitizeFileName('a/b\\c:d*e?"f<g>|h')).toBe("a_b_c_d_e__f_g__h");
    expect(sanitizeFileName("...")).toBe("untitled");
  });

  it("de-duplicates names case-insensitively", () => {
    expect(uniqueNames(["a.jpg", "A.jpg", "b.jpg", "a.jpg"])).toEqual(["a.jpg", "A-2.jpg", "b.jpg", "a-3.jpg"]);
    // A generated name may not take a name that comes later in the batch.
    expect(uniqueNames(["IMG.jpg", "IMG.jpg", "IMG-2.jpg"])).toEqual(["IMG.jpg", "IMG-2.jpg", "IMG-2-2.jpg"]);
  });

  it("expands folder templates per segment", () => {
    expect(expandFolder("{date:YYYY}/{date:MM} Wedding", ctx.captureDate)).toBe("2024/06 Wedding");
    expect(expandFolder("Imports", ctx.captureDate)).toBe("Imports");
  });
});
