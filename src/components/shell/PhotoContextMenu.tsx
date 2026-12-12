"use client";

import { useEffect, useState } from "react";
import { useCatalog } from "@/state/catalogStore";
import { useView } from "@/state/viewStore";
import { deletePermanently, duplicate, exportSelection, mergeSelectionToHdr, mergeSelectionToPanorama, renameSelection, stackSelection, trashOrRestore, unstackSelection, virtualCopy } from "./photoActions";

interface MenuState {
  x: number;
  y: number;
}

/**
 * Right-click menu for photos. Wrap any area that renders elements with `data-photo-id`;
 * right-clicking such an element selects it (unless it is already selected) and opens the menu.
 */
export function PhotoContextMenu({ children }: { children: React.ReactNode }) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const inTrash = useView((s) => s.source.kind === "trash");
  const albums = useCatalog((s) => s.albums);
  const addToAlbum = useCatalog((s) => s.addToAlbum);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  const onContextMenu = (e: React.MouseEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-photo-id]");
    const id = el?.dataset.photoId;
    if (!id) return;
    e.preventDefault();
    const view = useView.getState();
    if (!view.selection.includes(id)) view.select(id, "replace");
    else useView.setState({ activeId: id });
    setMenu({ x: Math.min(e.clientX, window.innerWidth - 220), y: Math.min(e.clientY, window.innerHeight - 320) });
  };

  const item = (label: string, action: () => unknown, testId?: string, key: string = label) => (
    <button
      key={key}
      type="button"
      className="block w-full px-3 py-1.5 text-left text-xs hover:bg-panel-3"
      // pointerdown would close the menu before the click lands; stop it here.
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => {
        setMenu(null);
        void action();
      }}
      data-testid={testId}
    >
      {label}
    </button>
  );
  const regularAlbums = albums.filter((a) => a.kind !== "smart");

  return (
    <div className="contents" onContextMenu={onContextMenu}>
      {children}
      {menu && (
        <div role="menu" className="fixed z-40 w-52 rounded border border-line bg-panel py-1 shadow-2xl" style={{ left: menu.x, top: menu.y }} data-testid="photo-menu">
          {inTrash ? (
            <>
              {item("Restore", trashOrRestore, "menu-restore")}
              {item("Delete permanently…", deletePermanently, "menu-delete")}
            </>
          ) : (
            <>
              {item("Export…", exportSelection, "menu-export")}
              {item("Rename…", renameSelection, "menu-rename")}
              {item("Merge to HDR…", mergeSelectionToHdr, "menu-hdr")}
              {item("Merge to panorama…", mergeSelectionToPanorama, "menu-panorama")}
              <div className="my-1 border-t border-line" />
              {item("Create virtual copy", virtualCopy, "menu-virtual-copy")}
              {item("Duplicate (new original)", duplicate, "menu-duplicate")}
              {item("Group into stack", stackSelection, "menu-stack")}
              {item("Unstack", unstackSelection, "menu-unstack")}
              {regularAlbums.length > 0 && <div className="my-1 border-t border-line" />}
              {regularAlbums.map((album) => item(`Add to “${album.name}”`, () => addToAlbum(album.id, useView.getState().selection), undefined, album.id))}
              <div className="my-1 border-t border-line" />
              {item("Move to trash", trashOrRestore, "menu-trash")}
            </>
          )}
        </div>
      )}
    </div>
  );
}
