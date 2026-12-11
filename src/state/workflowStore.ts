"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createId } from "@/lib/id";
import { applyKeywordChange } from "@/modules/catalog/keywords";
import { BUILT_IN_EXPORT_PRESETS } from "@/modules/export/settings";
import {
  BUILT_IN_WORKFLOWS,
  describeStep,
  filterPhotos,
  normalizeWorkflow,
  STEP_TYPES,
  type Workflow,
  type WorkflowStep,
} from "@/modules/workflow/workflows";
import { useCatalog } from "./catalogStore";
import { applyPresetToPhotos } from "./developStore";
import { useExport } from "./exportStore";
import { useUi } from "./uiStore";
import { useView } from "./viewStore";

/**
 * Workflow library (built-ins, the user's own, and edited built-ins stored under the same id)
 * and the runner. One workflow runs at a time; manual and confirm steps wait for the user.
 */

export interface WorkflowRun {
  workflow: Workflow;
  /** Index of the current step. */
  index: number;
  photoIds: string[];
  status: "running" | "waiting" | "done" | "cancelled" | "failed";
  /** Why the run waits: a manual step, or an automatic step that asks first. */
  waitingFor?: "manual" | "confirm";
  confirmed?: boolean;
  /** Photo ids present when an import step started. */
  importBaseline?: string[];
  log: string[];
  error?: string;
}

interface WorkflowState {
  /** User workflows, and built-ins the user edited (same id as the built-in). */
  custom: Workflow[];
  run: WorkflowRun | null;
  dialogOpen: boolean;
  openDialog(): void;
  closeDialog(): void;
  save(workflow: Workflow): Workflow;
  /** Deletes a user workflow, or resets an edited built-in. */
  remove(id: string): void;
  start(workflowId: string, photoIds: string[]): void;
  continueRun(): void;
  skipStep(): void;
  cancelRun(): void;
  dismissRun(): void;
}

/** Built-ins (or their edited versions) followed by the user's own workflows. */
export function listWorkflows(custom: Workflow[]): Workflow[] {
  const byId = new Map(custom.map((w) => [w.id, w]));
  const builtIns = BUILT_IN_WORKFLOWS.map((w) => {
    const edited = byId.get(w.id);
    return edited ? { ...edited, builtIn: true } : w;
  });
  return [...builtIns, ...custom.filter((w) => !w.id.startsWith("builtin:"))];
}

export function isEditedBuiltIn(custom: Workflow[], id: string): boolean {
  return id.startsWith("builtin:") && custom.some((w) => w.id === id);
}

export function exportPresetName(id: string): string | undefined {
  return [...BUILT_IN_EXPORT_PRESETS, ...useExport.getState().userPresets].find((p) => p.id === id)?.name;
}

export function presetName(id: string): string | undefined {
  return useCatalog.getState().presets.find((p) => p.id === id)?.name;
}

export const describe = (s: WorkflowStep) => describeStep(s, { preset: presetName, exportPreset: exportPresetName });

const count = (n: number) => `${n} photo${n === 1 ? "" : "s"}`;

/** Runs one automatic step. Returns the new photo set and a log line. */
async function execute(step: WorkflowStep, photoIds: string[]): Promise<{ photoIds: string[]; result: string }> {
  const catalog = useCatalog.getState();
  if (step.type !== "filter" && photoIds.length === 0) return { photoIds, result: "skipped: no photos" };
  switch (step.type) {
    case "filter": {
      const ids = new Set(photoIds);
      const kept = filterPhotos(catalog.photos.filter((p) => ids.has(p.id)), step).map((p) => p.id);
      return { photoIds: kept, result: `${count(kept.length)} of ${photoIds.length} kept` };
    }
    case "applyPreset": {
      const preset = catalog.presets.find((p) => p.id === step.presetId);
      if (!preset) throw new Error("The develop preset of this step no longer exists. Edit the workflow and choose another.");
      const changed = await applyPresetToPhotos(photoIds, preset, step.amount);
      return { photoIds, result: `applied to ${count(changed)}` };
    }
    case "setRating":
      await catalog.update(photoIds, () => ({ rating: step.rating }));
      return { photoIds, result: `${count(photoIds.length)} rated` };
    case "setFlag":
      await catalog.update(photoIds, () => ({ flag: step.flag }));
      return { photoIds, result: `${count(photoIds.length)} flagged` };
    case "setLabel":
      await catalog.update(photoIds, () => ({ colorLabel: step.label }));
      return { photoIds, result: `${count(photoIds.length)} labelled` };
    case "addKeywords":
      await catalog.update(photoIds, (p) => ({ metadata: { ...p.metadata, keywords: applyKeywordChange(p.metadata.keywords ?? [], step.keywords, []) } }));
      return { photoIds, result: `keywords added to ${count(photoIds.length)}` };
    case "addToAlbum": {
      let album = catalog.albums.find((a) => a.kind === "album" && a.name === step.albumName);
      if (!album) {
        album = { id: createId(), name: step.albumName, kind: "album", createdAt: Date.now() };
        await catalog.saveAlbum(album);
      }
      await useCatalog.getState().addToAlbum(album.id, photoIds);
      return { photoIds, result: `${count(photoIds.length)} added to “${album.name}”` };
    }
    case "export": {
      const exporter = useExport.getState();
      if (!exporter.loaded) await exporter.load();
      const preset = [...BUILT_IN_EXPORT_PRESETS, ...useExport.getState().userPresets].find((p) => p.id === step.exportPresetId);
      if (!preset) throw new Error("The export preset of this step no longer exists. Edit the workflow and choose another.");
      useExport.getState().start(photoIds, preset.settings, { kind: "download" });
      return { photoIds, result: `export of ${count(photoIds.length)} queued` };
    }
    default:
      throw new Error(`“${STEP_TYPES[step.type].label}” is a manual step.`);
  }
}

/** Hands control to the user for a manual step. */
function enterManual(step: WorkflowStep, photoIds: string[]): Partial<WorkflowRun> {
  const view = useView.getState();
  switch (step.type) {
    case "import":
      useUi.getState().requestImport();
      return { importBaseline: useCatalog.getState().photos.map((p) => p.id) };
    case "cull":
      // Only the first photo is selected, so rating/flag keys act on the photo on screen.
      if (photoIds.length) useView.setState({ selection: [photoIds[0]], activeId: photoIds[0] });
      view.setModule("library");
      view.setLibraryView("loupe");
      return {};
    case "develop":
      if (photoIds.length) {
        useView.setState({ selection: [photoIds[0]], activeId: photoIds[0] });
        view.setModule("develop");
      }
      return {};
    default:
      return {};
  }
}

export const useWorkflows = create<WorkflowState>()(
  persist(
    (set, get) => {
      const patchRun = (patch: Partial<WorkflowRun>) => set((s) => (s.run ? { run: { ...s.run, ...patch } } : s));

      async function advance(): Promise<void> {
        for (;;) {
          const run = get().run;
          if (!run || run.status !== "running") return;
          const step = run.workflow.steps[run.index];
          if (!step) {
            patchRun({ status: "done", log: [...run.log, `Finished with ${count(run.photoIds.length)}.`] });
            return;
          }
          if (STEP_TYPES[step.type].manual) {
            patchRun({ status: "waiting", waitingFor: "manual", ...enterManual(step, run.photoIds) });
            return;
          }
          if ("confirm" in step && step.confirm && !run.confirmed) {
            patchRun({ status: "waiting", waitingFor: "confirm" });
            return;
          }
          try {
            const { photoIds, result } = await execute(step, run.photoIds);
            // Stop when this run was cancelled (or replaced by a new one) while the step ran.
            const current = get().run;
            if (current?.status !== "running" || current.workflow !== run.workflow) return;
            patchRun({ index: run.index + 1, photoIds, confirmed: false, log: [...run.log, `${describe(step)}: ${result}`] });
          } catch (error) {
            patchRun({ status: "failed", error: `${describe(step)}: ${(error as Error).message || String(error)}` });
            return;
          }
        }
      }

      return {
        custom: [],
        run: null,
        dialogOpen: false,
        openDialog: () => set({ dialogOpen: true }),
        closeDialog: () => set({ dialogOpen: false }),

        save(workflow) {
          const id = workflow.id || createId();
          const saved = normalizeWorkflow(workflow, id)!;
          set((s) => ({ custom: s.custom.some((w) => w.id === id) ? s.custom.map((w) => (w.id === id ? saved : w)) : [...s.custom, saved] }));
          return saved;
        },

        remove: (id) => set((s) => ({ custom: s.custom.filter((w) => w.id !== id) })),

        start(workflowId, photoIds) {
          const workflow = listWorkflows(get().custom).find((w) => w.id === workflowId);
          if (!workflow || (get().run && ["running", "waiting"].includes(get().run!.status))) return;
          set({ run: { workflow: structuredClone(workflow), index: 0, photoIds, status: "running", log: [] }, dialogOpen: false });
          void advance();
        },

        continueRun() {
          const run = get().run;
          if (!run || run.status !== "waiting") return;
          const step = run.workflow.steps[run.index];
          if (run.waitingFor === "confirm") {
            patchRun({ status: "running", waitingFor: undefined, confirmed: true });
          } else {
            let { photoIds } = run;
            let note = "done";
            if (step.type === "import") {
              const before = new Set(run.importBaseline ?? []);
              const imported = useCatalog.getState().photos.filter((p) => !before.has(p.id)).map((p) => p.id);
              if (imported.length) {
                photoIds = imported;
                note = `${count(imported.length)} imported`;
              } else note = `nothing imported; continuing with ${count(photoIds.length)}`;
            }
            patchRun({ status: "running", waitingFor: undefined, index: run.index + 1, photoIds, importBaseline: undefined, log: [...run.log, `${STEP_TYPES[step.type].label}: ${note}`] });
          }
          void advance();
        },

        skipStep() {
          const run = get().run;
          if (!run || run.status !== "waiting") return;
          const step = run.workflow.steps[run.index];
          patchRun({ status: "running", waitingFor: undefined, index: run.index + 1, confirmed: false, log: [...run.log, `${STEP_TYPES[step.type].label}: skipped`] });
          void advance();
        },

        cancelRun: () => patchRun({ status: "cancelled", waitingFor: undefined }),
        dismissRun: () => set((s) => (s.run && ["running", "waiting"].includes(s.run.status) ? s : { run: null })),
      };
    },
    {
      name: "pep-workflows",
      version: 1,
      partialize: (s) => ({ custom: s.custom }),
      merge: (persisted, current) => {
        const list = (persisted as { custom?: unknown } | undefined)?.custom;
        const custom = (Array.isArray(list) ? list : [])
          .map((w) => normalizeWorkflow(w, typeof w?.id === "string" ? w.id : createId()))
          .filter((w): w is Workflow => w !== null);
        return { ...current, custom };
      },
    },
  ),
);
