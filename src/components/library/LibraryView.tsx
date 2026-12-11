"use client";

import type { Photo } from "@/modules/catalog/types";
import { useCatalog } from "@/state/catalogStore";
import { useView, type LibraryView as ViewMode } from "@/state/viewStore";
import { PhotoContextMenu } from "../shell/PhotoContextMenu";
import { Button } from "../ui/Button";
import { Segmented } from "../ui/Segmented";
import { FilterBar } from "./FilterBar";
import { CompareView, Loupe } from "./Loupe";
import { PhotoGrid } from "./PhotoGrid";
import { PhotoList } from "./PhotoList";

const VIEWS = [
  { value: "grid", label: "Grid" },
  { value: "list", label: "List" },
  { value: "loupe", label: "Loupe" },
  { value: "compare", label: "Compare" },
] as const satisfies ReadonlyArray<{ value: ViewMode; label: string }>;

/** Library centre area: filter bar, the photo view and a toolbar to switch views. */
export function LibraryView({ photos, stackSizes, onOpen, onImport }: {
  photos: Photo[];
  stackSizes: Map<string, number>;
  onOpen(photo: Photo): void;
  onImport(): void;
}) {
  const view = useView((s) => s.libraryView);
  const setView = useView((s) => s.setLibraryView);
  const activeId = useView((s) => s.activeId);
  const compareId = useView((s) => s.compareId);
  const selection = useView((s) => s.selection);
  const catalogEmpty = useCatalog((s) => s.photos.length === 0);
  const byId = (id: string | null) => (id ? photos.find((p) => p.id === id) : undefined);

  const changeView = (next: ViewMode) => {
    if (next === "compare") {
      // Compare the active photo with the next selected one (or the next photo in the list).
      const a = activeId ?? photos[0]?.id ?? null;
      const b = selection.find((id) => id !== a) ?? photos[photos.findIndex((p) => p.id === a) + 1]?.id ?? null;
      useView.setState({ activeId: a, compareId: b });
    }
    setView(next);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <FilterBar count={photos.length} />
      <div className="min-h-0 flex-1 bg-app" data-testid="library-view">
        {catalogEmpty ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <p className="text-sm text-dim">Your catalog is empty.</p>
            <Button variant="primary" icon="import" onClick={onImport}>
              Import photos
            </Button>
            <p className="max-w-sm text-xs text-faint">JPEG, PNG, TIFF, WebP and RAW (DNG, CR2, CR3, ARW, NEF, RAF, RW2, ORF). Originals are never modified.</p>
          </div>
        ) : (
          <PhotoContextMenu>
            {view === "grid" && <PhotoGrid photos={photos} stackSizes={stackSizes} onOpen={onOpen} />}
            {view === "list" && <PhotoList photos={photos} onOpen={onOpen} />}
            {view === "loupe" && <Loupe photo={byId(activeId) ?? photos[0]} />}
            {view === "compare" && <CompareView left={byId(activeId)} right={byId(compareId)} />}
          </PhotoContextMenu>
        )}
      </div>
      <div className="flex h-9 shrink-0 items-center gap-2 border-t border-line bg-panel px-2 text-xs text-dim">
        <Segmented label="Library view" options={VIEWS} value={view} onChange={changeView} />
        {selection.length > 1 && <span>{selection.length} selected</span>}
      </div>
    </div>
  );
}
