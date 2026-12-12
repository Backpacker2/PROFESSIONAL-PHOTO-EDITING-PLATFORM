import type { ColorLabel, PickFlag } from "@/modules/catalog/types";
import { useCatalog } from "@/state/catalogStore";
import { useExport } from "@/state/exportStore";
import { useHdrDialog } from "@/state/hdrMerge";
import { usePanoramaDialog } from "@/state/panoramaMerge";
import { useView } from "@/state/viewStore";
import { useRename } from "../library/RenameDialog";

/**
 * Photo commands shared by keyboard shortcuts, menus and the mobile UI.
 * They act on the current selection (or the active photo when nothing is selected).
 */

export function targetIds(): string[] {
  const { selection, activeId } = useView.getState();
  if (selection.length > 0) return selection;
  return activeId ? [activeId] : [];
}

export const setRating = (rating: number) => useCatalog.getState().update(targetIds(), () => ({ rating }));
export const setFlag = (flag: PickFlag) => useCatalog.getState().update(targetIds(), () => ({ flag }));
export const setLabel = (label: ColorLabel) =>
  // Pressing the key of the label a photo already has removes it (as in Lightroom).
  useCatalog.getState().update(targetIds(), (p) => ({ colorLabel: p.colorLabel === label ? null : label }));

/** Opens the batch rename dialog for the selection. */
export const renameSelection = () => useRename.getState().open(targetIds());

/** Opens the Merge to HDR dialog for the selection. */
export const mergeSelectionToHdr = () => useHdrDialog.getState().open(targetIds());
export const mergeSelectionToPanorama = () => usePanoramaDialog.getState().open(targetIds());

/** Opens Export Studio for the selection. */
export const exportSelection = () => useExport.getState().openDialog(targetIds());

/** Moves the selection to the trash, or (inside the trash view) restores it. */
export async function trashOrRestore(): Promise<void> {
  const ids = targetIds();
  if (ids.length === 0) return;
  const inTrash = useView.getState().source.kind === "trash";
  if (inTrash) await useCatalog.getState().restore(ids);
  else await useCatalog.getState().trash(ids);
  useView.setState({ selection: [], activeId: null });
}

export async function deletePermanently(): Promise<void> {
  const ids = targetIds();
  if (ids.length === 0) return;
  const ok = window.confirm(`Permanently delete ${ids.length} photo${ids.length === 1 ? "" : "s"}? The originals and edits are removed from the catalog. This cannot be undone.`);
  if (!ok) return;
  await useCatalog.getState().deletePermanently(ids);
  useView.setState({ selection: [], activeId: null });
}

export async function virtualCopy(): Promise<void> {
  const id = useView.getState().activeId;
  if (!id) return;
  const copy = await useCatalog.getState().createVirtualCopy(id);
  useView.getState().select(copy.id, "replace");
}

export async function duplicate(): Promise<void> {
  const id = useView.getState().activeId;
  if (!id) return;
  const copy = await useCatalog.getState().duplicate(id);
  useView.getState().select(copy.id, "replace");
}

export async function stackSelection(): Promise<void> {
  const ids = targetIds();
  if (ids.length >= 2) await useCatalog.getState().stack(ids);
}

export async function unstackSelection(): Promise<void> {
  const ids = targetIds();
  if (ids.length > 0) await useCatalog.getState().unstack(ids);
}
