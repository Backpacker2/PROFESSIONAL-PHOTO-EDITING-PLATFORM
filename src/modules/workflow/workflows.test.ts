import { describe, expect, it } from "vitest";
import type { Photo } from "@/modules/catalog/types";
import {
  BUILT_IN_WORKFLOWS,
  describeStep,
  filterPhotos,
  moveStep,
  newStep,
  normalizeWorkflow,
  parseWorkflowFile,
  serializeWorkflow,
  STEP_TYPES,
  type StepType,
} from "./workflows";

const photo = (id: string, p: Partial<Photo>) => ({ id, rating: 0, flag: null, colorLabel: null, ...p }) as Photo;

describe("built-in workflows", () => {
  it("survive normalisation unchanged", () => {
    for (const w of BUILT_IN_WORKFLOWS) {
      const { builtIn, ...rest } = w;
      expect(builtIn).toBe(true);
      expect(normalizeWorkflow(w, w.id)).toEqual(rest);
    }
  });
});

describe("steps", () => {
  it("every type has a default that normalises to itself", () => {
    for (const type of Object.keys(STEP_TYPES) as StepType[]) {
      const s = newStep(type, "x");
      expect(normalizeWorkflow({ steps: [s] }, "w")!.steps[0]).toEqual(s);
    }
  });

  it("filters the photo set", () => {
    const photos = [photo("a", { flag: "pick", rating: 5 }), photo("b", { rating: 3, colorLabel: "green" }), photo("c", { flag: "reject" })];
    expect(filterPhotos(photos, { id: "f", type: "filter", by: "picked", rating: 0, label: "green" }).map((p) => p.id)).toEqual(["a"]);
    expect(filterPhotos(photos, { id: "f", type: "filter", by: "rating", rating: 3, label: "green" }).map((p) => p.id)).toEqual(["a", "b"]);
    expect(filterPhotos(photos, { id: "f", type: "filter", by: "label", rating: 0, label: "green" }).map((p) => p.id)).toEqual(["b"]);
  });

  it("moves steps", () => {
    const steps = ["a", "b", "c"].map((id) => newStep("import", id));
    expect(moveStep(steps, 0, 2).map((s) => s.id)).toEqual(["b", "c", "a"]);
    expect(moveStep(steps, 2, 0).map((s) => s.id)).toEqual(["c", "a", "b"]);
    expect(moveStep(steps, 5, 0)).toBe(steps);
  });

  it("describes steps with preset names", () => {
    expect(describeStep({ id: "e", type: "export", exportPresetId: "p" }, { exportPreset: () => "Web" })).toBe("Export with “Web”");
    expect(describeStep({ id: "r", type: "filter", by: "rating", rating: 4, label: "green" })).toBe("Keep only photos rated 4★ or more");
  });
});

describe("normalizeWorkflow", () => {
  it("repairs bad data, drops unknown steps and de-duplicates step ids", () => {
    const w = normalizeWorkflow(
      {
        name: "  ",
        steps: [
          { type: "setRating", rating: 9, id: "a" },
          { type: "rm -rf" },
          { type: "addKeywords", keywords: [" x ", "x", 3, ""], id: "a" },
          { type: "toString" },
          null,
        ],
      },
      "id",
    )!;
    expect(w.name).toBe("Workflow");
    expect(w.steps).toEqual([
      { id: "a", type: "setRating", rating: 5 },
      { id: "a-1", type: "addKeywords", keywords: ["x"] },
    ]);
  });
});

describe("workflow files", () => {
  it("round-trip", () => {
    const original = BUILT_IN_WORKFLOWS[2];
    const parsed = parseWorkflowFile(serializeWorkflow(original), "new");
    expect(parsed).toEqual({ id: "new", name: original.name, description: original.description, steps: original.steps });
  });

  it("reject other files with a readable message", () => {
    expect(() => parseWorkflowFile("{", "x")).toThrow("not valid JSON");
    expect(() => parseWorkflowFile('{"name":"x"}', "x")).toThrow("not a workflow");
  });
});
