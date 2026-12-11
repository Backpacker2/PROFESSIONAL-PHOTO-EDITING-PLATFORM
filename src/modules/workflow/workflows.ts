import type { ColorLabel, PickFlag, Photo } from "@/modules/catalog/types";

/**
 * Workflows: named lists of steps that run on a set of photos.
 *
 * Manual steps hand control to the user (import, cull, edit) and wait for "Continue".
 * Automatic steps run on the current photo set at once; any of them can be set to ask for
 * confirmation first. Filter steps narrow the photo set for the steps after them.
 */

export type WorkflowStep =
  | { id: string; type: "import" }
  | { id: string; type: "cull"; instruction: string }
  | { id: string; type: "develop"; instruction: string }
  | { id: string; type: "filter"; by: "picked" | "rating" | "label"; rating: number; label: Exclude<ColorLabel, null> }
  | { id: string; type: "applyPreset"; presetId: string; amount: number; confirm?: boolean }
  | { id: string; type: "setRating"; rating: number; confirm?: boolean }
  | { id: string; type: "setFlag"; flag: PickFlag; confirm?: boolean }
  | { id: string; type: "setLabel"; label: ColorLabel; confirm?: boolean }
  | { id: string; type: "addKeywords"; keywords: string[]; confirm?: boolean }
  | { id: string; type: "addToAlbum"; albumName: string; confirm?: boolean }
  | { id: string; type: "export"; exportPresetId: string; confirm?: boolean };

export type StepType = WorkflowStep["type"];

export const STEP_TYPES: Record<StepType, { label: string; manual: boolean }> = {
  import: { label: "Import photos", manual: true },
  cull: { label: "Cull (rate and flag)", manual: true },
  develop: { label: "Edit in Develop", manual: true },
  filter: { label: "Keep only…", manual: false },
  applyPreset: { label: "Apply develop preset", manual: false },
  setRating: { label: "Set rating", manual: false },
  setFlag: { label: "Set flag", manual: false },
  setLabel: { label: "Set colour label", manual: false },
  addKeywords: { label: "Add keywords", manual: false },
  addToAlbum: { label: "Add to album", manual: false },
  export: { label: "Export", manual: false },
};

export interface Workflow {
  id: string;
  name: string;
  description: string;
  builtIn?: boolean;
  steps: WorkflowStep[];
}

/** A new step of a type with sensible parameters. */
export function newStep(type: StepType, id: string): WorkflowStep {
  switch (type) {
    case "import":
      return { id, type };
    case "cull":
      return { id, type, instruction: "Rate and flag the photos, then continue." };
    case "develop":
      return { id, type, instruction: "Edit the photos, then continue." };
    case "filter":
      return { id, type, by: "picked", rating: 3, label: "green" };
    case "applyPreset":
      return { id, type, presetId: "", amount: 1 };
    case "setRating":
      return { id, type, rating: 3 };
    case "setFlag":
      return { id, type, flag: "pick" };
    case "setLabel":
      return { id, type, label: "green" };
    case "addKeywords":
      return { id, type, keywords: [] };
    case "addToAlbum":
      return { id, type, albumName: "Selects" };
    case "export":
      return { id, type, exportPresetId: "builtin:full-jpeg" };
  }
}

const step = (n: number, type: StepType, params: Record<string, unknown> = {}) => ({ ...newStep(type, `s${n}`), ...params }) as WorkflowStep;

export const BUILT_IN_WORKFLOWS: Workflow[] = [
  {
    id: "builtin:cull",
    name: "Quick cull",
    description: "Rate and flag, keep the picks, label them green and collect them in an album.",
    builtIn: true,
    steps: [step(1, "cull"), step(2, "filter", { by: "picked" }), step(3, "setLabel", { label: "green" }), step(4, "addToAlbum", { albumName: "Selects" })],
  },
  {
    id: "builtin:import",
    name: "Import & organise",
    description: "Import new photos, tag them and put them in an album.",
    builtIn: true,
    steps: [step(1, "import"), step(2, "addKeywords", { keywords: ["new"] }), step(3, "addToAlbum", { albumName: "New imports" })],
  },
  {
    id: "builtin:delivery",
    name: "Client delivery",
    description: "Cull, edit the picks, then export full-size and web versions.",
    builtIn: true,
    steps: [
      step(1, "cull"),
      step(2, "filter", { by: "picked" }),
      step(3, "develop"),
      step(4, "export", { exportPresetId: "builtin:full-jpeg", confirm: true }),
      step(5, "export", { exportPresetId: "builtin:web" }),
    ],
  },
  {
    id: "builtin:social",
    name: "Social media",
    description: "Export the 4- and 5-star photos for social media and mark them blue.",
    builtIn: true,
    steps: [step(1, "filter", { by: "rating", rating: 4 }), step(2, "export", { exportPresetId: "builtin:social" }), step(3, "setLabel", { label: "blue" })],
  },
];

/** Applies a filter step to the photo set. */
export function filterPhotos(photos: Photo[], s: Extract<WorkflowStep, { type: "filter" }>): Photo[] {
  switch (s.by) {
    case "picked":
      return photos.filter((p) => p.flag === "pick");
    case "rating":
      return photos.filter((p) => p.rating >= s.rating);
    case "label":
      return photos.filter((p) => p.colorLabel === s.label);
  }
}

/** One-line description of a step, as shown in the builder and the runner. */
export function describeStep(s: WorkflowStep, names: { preset?: (id: string) => string | undefined; exportPreset?: (id: string) => string | undefined } = {}): string {
  switch (s.type) {
    case "import":
      return "Import photos; the imported photos become the photo set";
    case "cull":
    case "develop":
      return s.instruction;
    case "filter":
      return s.by === "picked" ? "Keep only picked photos" : s.by === "rating" ? `Keep only photos rated ${s.rating}★ or more` : `Keep only photos labelled ${s.label}`;
    case "applyPreset":
      return `Apply preset “${names.preset?.(s.presetId) ?? "?"}”${s.amount !== 1 ? ` at ${Math.round(s.amount * 100)} %` : ""}`;
    case "setRating":
      return s.rating === 0 ? "Clear the rating" : `Rate ${s.rating}★`;
    case "setFlag":
      return s.flag === "pick" ? "Flag as picked" : s.flag === "reject" ? "Flag as rejected" : "Remove the flag";
    case "setLabel":
      return s.label ? `Label ${s.label}` : "Remove the colour label";
    case "addKeywords":
      return `Add keywords: ${s.keywords.join(", ") || "(none)"}`;
    case "addToAlbum":
      return `Add to album “${s.albumName}”`;
    case "export":
      return `Export with “${names.exportPreset?.(s.exportPresetId) ?? "?"}”`;
  }
}

export function moveStep(steps: WorkflowStep[], from: number, to: number): WorkflowStep[] {
  if (from === to || from < 0 || from >= steps.length) return steps;
  const next = [...steps];
  const [moved] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, moved);
  return next;
}

const LABELS = ["red", "yellow", "green", "blue", "purple"] as const;
const isLabel = (v: unknown): v is Exclude<ColorLabel, null> => LABELS.includes(v as never);
const str = (v: unknown, fallback: string) => (typeof v === "string" ? v : fallback);
const num = (v: unknown, min: number, max: number, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);

/** Validates one step from stored or imported data; unknown step types are dropped. */
export function normalizeStep(input: unknown, id: string): WorkflowStep | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  const type = raw.type;
  if (typeof type !== "string" || !Object.hasOwn(STEP_TYPES, type)) return null;
  const base = newStep(type as StepType, typeof raw.id === "string" && raw.id ? raw.id : id) as WorkflowStep & Record<string, unknown>;
  const confirm = raw.confirm === true ? { confirm: true } : {};
  switch (base.type) {
    case "import":
      return base;
    case "cull":
    case "develop":
      return { ...base, instruction: str(raw.instruction, base.instruction) };
    case "filter":
      return {
        ...base,
        by: raw.by === "rating" || raw.by === "label" ? raw.by : "picked",
        rating: Math.round(num(raw.rating, 0, 5, 3)),
        label: isLabel(raw.label) ? raw.label : "green",
      };
    case "applyPreset":
      return { ...base, presetId: str(raw.presetId, ""), amount: num(raw.amount, 0, 2, 1), ...confirm };
    case "setRating":
      return { ...base, rating: Math.round(num(raw.rating, 0, 5, 3)), ...confirm };
    case "setFlag":
      return { ...base, flag: raw.flag === "reject" ? "reject" : raw.flag === null ? null : "pick", ...confirm };
    case "setLabel":
      return { ...base, label: isLabel(raw.label) ? raw.label : null, ...confirm };
    case "addKeywords":
      return {
        ...base,
        keywords: Array.isArray(raw.keywords) ? [...new Set(raw.keywords.filter((k): k is string => typeof k === "string" && k.trim() !== "").map((k) => k.trim()))] : [],
        ...confirm,
      };
    case "addToAlbum":
      return { ...base, albumName: str(raw.albumName, base.albumName).trim() || base.albumName, ...confirm };
    case "export":
      return { ...base, exportPresetId: str(raw.exportPresetId, base.exportPresetId), ...confirm };
  }
}

/** Validates a stored or imported workflow. */
export function normalizeWorkflow(input: unknown, id: string): Workflow | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  const steps = (Array.isArray(raw.steps) ? raw.steps : []).map((s, i) => normalizeStep(s, `s${i + 1}`)).filter((s): s is WorkflowStep => s !== null);
  // Step ids must be unique within a workflow (they are list keys and drag targets).
  const seen = new Set<string>();
  for (const [i, s] of steps.entries()) {
    if (seen.has(s.id)) s.id = `${s.id}-${i}`;
    seen.add(s.id);
  }
  return {
    id,
    name: str(raw.name, "").trim() || "Workflow",
    description: str(raw.description, ""),
    steps,
  };
}

/** File format for sharing workflows (.peworkflow, JSON). */
export const WORKFLOW_FILE_FORMAT = "photo-editing-platform/workflow";

export function serializeWorkflow(w: Workflow): string {
  return JSON.stringify({ format: WORKFLOW_FILE_FORMAT, version: 1, name: w.name, description: w.description, steps: w.steps }, null, 2);
}

/** Parses a .peworkflow file; throws with a readable message when it is not one. */
export function parseWorkflowFile(text: string, id: string): Workflow {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("The file is not valid JSON.");
  }
  if (!data || typeof data !== "object" || (data as { format?: unknown }).format !== WORKFLOW_FILE_FORMAT) {
    throw new Error("The file is not a workflow exported from this app.");
  }
  return normalizeWorkflow(data, id)!;
}
