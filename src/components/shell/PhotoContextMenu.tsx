"use client";

import { useEffect, useRef, useState } from "react";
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
 * The menu takes focus: arrow keys, Home and End move between items, Enter or Space runs one,
 * Escape closes it and returns focus to where it was.
 */
export function PhotoContextMenu({ children }: { children: React.ReactNode }) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const inTrash = useView((s) => s.source.kind === "trash");
  const albums = useCatalog((s) => s.albums);
  const addToAlbum = useCatalog((s) => s.addToAlbum);
  const menuRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const close = () => setMenu(null);
    // A key the menu does not handle (Tab, a shortcut) closes it and gives focus back first.
    const closeByKey = () => {
      returnFocus.current?.focus();
      setMenu(null);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", closeByKey);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", closeByKey);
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
    returnFocus.current = document.activeElement as HTMLElement | null;
    setMenu({ x: Math.min(e.clientX, window.innerWidth - 220), y: Math.min(e.clientY, window.innerHeight - 320) });
  };

  /** Keys the menu handles itself; any other key reaches the window listener, which closes the menu. */
  const onMenuKeyDown = (e: React.KeyboardEvent) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    const focus = (i: number) => items[(i + items.length) % items.length]?.focus();
    if (e.key === "ArrowDown") focus(at + 1);
    else if (e.key === "ArrowUp") focus(at - 1);
    else if (e.key === "Home") focus(0);
    else if (e.key === "End") focus(items.length - 1);
    else if (e.key === "Escape") {
      setMenu(null);
      returnFocus.current?.focus();
    } else if (e.key !== "Enter" && e.key !== " ") return;
    // Enter and Space activate the focused button through its click handler.
    if (e.key !== "Enter" && e.key !== " ") e.preventDefault();
    e.stopPropagation();
  };

  const item = (label: string, action: () => unknown, testId?: string, key: string = label) => (
    <button
      key={key}
      type="button"
      role="menuitem"
      tabIndex={-1}
      className="block w-full px-3 py-1.5 text-left text-xs outline-none hover:bg-panel-3 focus:bg-panel-3"
      // pointerdown would close the menu before the click lands; stop it here.
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => {
        // Focus goes back before the action runs, so a dialog it opens can take focus itself.
        returnFocus.current?.focus();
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
        <div
          ref={menuRef}
          role="menu"
          aria-label="Photo actions"
          className="fixed z-40 w-52 rounded border border-line bg-panel py-1 shadow-2xl"
          style={{ left: menu.x, top: menu.y }}
          onKeyDown={onMenuKeyDown}
          data-testid="photo-menu"
        >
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
              <div role="separator" className="my-1 border-t border-line" />
              {item("Create virtual copy", virtualCopy, "menu-virtual-copy")}
              {item("Duplicate (new original)", duplicate, "menu-duplicate")}
              {item("Group into stack", stackSelection, "menu-stack")}
              {item("Unstack", unstackSelection, "menu-unstack")}
              {regularAlbums.length > 0 && <div role="separator" className="my-1 border-t border-line" />}
              {regularAlbums.map((album) => item(`Add to “${album.name}”`, () => addToAlbum(album.id, useView.getState().selection), undefined, album.id))}
              <div role="separator" className="my-1 border-t border-line" />
              {item("Move to trash", trashOrRestore, "menu-trash")}
            </>
          )}
        </div>
      )}
    </div>
  );
}
