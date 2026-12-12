/**
 * Workspaces: named desktop layouts. A workspace says which panels appear in the left and
 * right column (in order), which are pinned (always expanded, kept at the top), which are
 * expanded when the workspace is applied, and the column and filmstrip visibility and widths.
 *
 * Panels belong to a module; a column only shows the panels of the module on screen, so one
 * workspace describes both the Library and the Develop layout.
 */

export type AppModule = "library" | "develop";

export const PANELS = {
  sources: { title: "Sources", module: "library" },
  info: { title: "Info & metadata", module: "library" },
  presets: { title: "Presets", module: "develop" },
  history: { title: "History & snapshots", module: "develop" },
  copyPaste: { title: "Copy / paste settings", module: "develop" },
  histogram: { title: "Histogram", module: "develop" },
  suggestions: { title: "Suggestions", module: "develop" },
  basic: { title: "Basic", module: "develop" },
  toneCurve: { title: "Tone Curve", module: "develop" },
  colorMixer: { title: "Color Mixer", module: "develop" },
  colorGrading: { title: "Color Grading", module: "develop" },
  detail: { title: "Detail", module: "develop" },
  effects: { title: "Effects", module: "develop" },
  creative: { title: "Creative", module: "develop" },
  background: { title: "Background", module: "develop" },
  optics: { title: "Optics", module: "develop" },
  geometry: { title: "Geometry", module: "develop" },
  crop: { title: "Crop", module: "develop" },
  masking: { title: "Masking", module: "develop" },
  healing: { title: "Healing", module: "develop" },
  calibration: { title: "Calibration", module: "develop" },
} as const satisfies Record<string, { title: string; module: AppModule }>;

export type PanelId = keyof typeof PANELS;

/** The collapsible sections inside a panel, where they differ from the panel id itself. */
const PANEL_SECTIONS: Partial<Record<PanelId, readonly string[]>> = {
  sources: ["sources", "folders", "albums"],
  info: ["info", "metadata"],
  history: ["snapshots", "history"],
  copyPaste: [],
};

/** Section ids of the given panels (pinning or expanding a panel covers all its sections). */
export function sectionsOf(panels: readonly PanelId[]): string[] {
  return panels.flatMap((p) => PANEL_SECTIONS[p] ?? [p]);
}
export type Column = "left" | "right";
export const PANEL_IDS = Object.keys(PANELS) as PanelId[];

export const WIDTH_MIN = 220;
export const WIDTH_MAX = 480;

export interface Workspace {
  id: string;
  name: string;
  builtIn?: boolean;
  left: PanelId[];
  right: PanelId[];
  /** Always expanded and shown first in their column. */
  pinned: PanelId[];
  /** Panels expanded when the workspace is applied (pinned ones are always expanded). */
  expanded: PanelId[];
  leftOpen: boolean;
  rightOpen: boolean;
  filmstripOpen: boolean;
  leftWidth: number;
  rightWidth: number;
}

const ALL_DEVELOP: PanelId[] = ["histogram", "suggestions", "basic", "toneCurve", "colorMixer", "colorGrading", "detail", "effects", "creative", "background", "optics", "geometry", "crop", "masking", "healing", "calibration"];

function builtIn(id: string, name: string, w: Partial<Workspace> & Pick<Workspace, "right">): Workspace {
  return {
    id: `builtin:${id}`,
    name,
    builtIn: true,
    left: ["sources", "presets", "history"],
    pinned: [],
    expanded: ["sources", "info", "presets", "history", "histogram", "suggestions", "basic"],
    leftOpen: true,
    rightOpen: true,
    filmstripOpen: true,
    leftWidth: 260,
    rightWidth: 320,
    ...w,
  };
}

/** The ten default workspaces. */
export const BUILT_IN_WORKSPACES: Workspace[] = [
  builtIn("essentials", "Essentials", { right: ["info", "copyPaste", ...ALL_DEVELOP] }),
  builtIn("library", "Library & organising", {
    left: ["sources", "presets", "history"],
    right: ["info", "histogram", "basic"],
    leftWidth: 300,
    rightWidth: 340,
    expanded: ["sources", "info", "histogram"],
  }),
  builtIn("culling", "Culling", {
    left: ["sources"],
    right: ["info", "histogram"],
    leftOpen: false,
    pinned: ["histogram"],
    expanded: ["info"],
  }),
  builtIn("portrait", "Portrait", {
    right: ["info", "histogram", "suggestions", "basic", "masking", "healing", "colorMixer", "colorGrading", "detail", "effects", "creative", "background", "crop"],
    expanded: ["sources", "info", "presets", "histogram", "basic", "colorMixer"],
  }),
  builtIn("landscape", "Landscape", {
    right: ["info", "histogram", "suggestions", "basic", "toneCurve", "masking", "healing", "colorMixer", "effects", "detail", "optics", "geometry", "crop"],
    expanded: ["sources", "info", "presets", "histogram", "basic", "toneCurve"],
  }),
  builtIn("wedding", "Wedding & events", {
    left: ["sources", "presets", "history"],
    right: ["info", "copyPaste", "histogram", "basic", "colorGrading", "colorMixer", "masking", "healing", "crop"],
    expanded: ["sources", "info", "presets", "histogram", "basic"],
  }),
  builtIn("blackWhite", "Black & white", {
    right: ["info", "histogram", "basic", "colorMixer", "toneCurve", "masking", "effects", "detail"],
    expanded: ["sources", "info", "presets", "histogram", "basic", "colorMixer", "toneCurve"],
  }),
  builtIn("colorGrading", "Colour grading", {
    right: ["info", "histogram", "colorGrading", "toneCurve", "colorMixer", "creative", "masking", "calibration", "basic"],
    pinned: ["histogram"],
    expanded: ["sources", "info", "presets", "colorGrading", "toneCurve"],
    rightWidth: 360,
  }),
  builtIn("batch", "Batch & presets", {
    left: ["sources", "presets", "history"],
    right: ["info", "copyPaste", "histogram", "basic"],
    leftWidth: 340,
    expanded: ["sources", "info", "presets", "copyPaste", "basic"],
  }),
  builtIn("focus", "Focus (minimal)", {
    left: ["sources", "history"],
    right: ["info", "histogram", "basic"],
    leftOpen: false,
    filmstripOpen: false,
    pinned: ["basic"],
    expanded: ["info", "histogram"],
  }),
];

export const DEFAULT_WORKSPACE_ID = BUILT_IN_WORKSPACES[0].id;

const isPanel = (id: unknown): id is PanelId => typeof id === "string" && id in PANELS;
const clampWidth = (w: unknown, fallback: number) => (typeof w === "number" && Number.isFinite(w) ? Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, Math.round(w))) : fallback);

/** Repairs a stored or imported workspace: known panels only, each in at most one column. */
export function normalizeWorkspace(input: Partial<Workspace> & { id: string }): Workspace {
  const seen = new Set<PanelId>();
  const column = (list: unknown) =>
    (Array.isArray(list) ? list : []).filter((id): id is PanelId => isPanel(id) && !seen.has(id) && (seen.add(id), true));
  const left = column(input.left);
  const right = column(input.right);
  const placed = new Set([...left, ...right]);
  const subset = (list: unknown) => [...new Set((Array.isArray(list) ? list : []).filter(isPanel))].filter((id) => placed.has(id));
  return {
    id: input.id,
    name: typeof input.name === "string" && input.name.trim() ? input.name.trim() : "Workspace",
    builtIn: input.builtIn === true ? true : undefined,
    left,
    right,
    pinned: subset(input.pinned),
    expanded: subset(input.expanded),
    leftOpen: input.leftOpen !== false,
    rightOpen: input.rightOpen !== false,
    filmstripOpen: input.filmstripOpen !== false,
    leftWidth: clampWidth(input.leftWidth, 260),
    rightWidth: clampWidth(input.rightWidth, 320),
  };
}

/** Column a panel is in, or null when it is hidden. */
export function columnOf(w: Workspace, id: PanelId): Column | null {
  if (w.left.includes(id)) return "left";
  if (w.right.includes(id)) return "right";
  return null;
}

/** Moves (or adds) a panel to a position in a column. */
export function placePanel(w: Workspace, id: PanelId, column: Column, index: number): Workspace {
  const left = w.left.filter((p) => p !== id);
  const right = w.right.filter((p) => p !== id);
  const target = column === "left" ? left : right;
  target.splice(Math.max(0, Math.min(index, target.length)), 0, id);
  return { ...w, left, right };
}

/** Moves a panel one place up (-1) or down (+1) within its column. */
export function shiftPanel(w: Workspace, id: PanelId, delta: -1 | 1): Workspace {
  const column = columnOf(w, id);
  if (!column) return w;
  const list = w[column];
  return placePanel(w, id, column, list.indexOf(id) + delta);
}

/** Hides a panel (removes it from its column, its pin and expanded state). */
export function removePanel(w: Workspace, id: PanelId): Workspace {
  return {
    ...w,
    left: w.left.filter((p) => p !== id),
    right: w.right.filter((p) => p !== id),
    pinned: w.pinned.filter((p) => p !== id),
    expanded: w.expanded.filter((p) => p !== id),
  };
}

export function togglePin(w: Workspace, id: PanelId): Workspace {
  if (!columnOf(w, id)) return w;
  return { ...w, pinned: w.pinned.includes(id) ? w.pinned.filter((p) => p !== id) : [...w.pinned, id] };
}

/** Panels of a column for the module on screen: pinned ones first, then the rest in order. */
export function visiblePanels(w: Workspace, column: Column, module: AppModule): PanelId[] {
  const list = w[column].filter((id) => PANELS[id].module === module);
  return [...list.filter((id) => w.pinned.includes(id)), ...list.filter((id) => !w.pinned.includes(id))];
}

/** Panels not shown in either column. */
export function hiddenPanels(w: Workspace): PanelId[] {
  return PANEL_IDS.filter((id) => !columnOf(w, id));
}
