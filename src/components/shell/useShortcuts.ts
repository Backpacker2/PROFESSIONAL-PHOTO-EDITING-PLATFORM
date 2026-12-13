"use client";

import { useEffect, useRef } from "react";
import type { Photo } from "@/modules/catalog";
import { PHOTO_SPECIFIC_GROUPS, SETTINGS_GROUPS } from "@/modules/develop";
import { pasteSettings, useDevelop } from "@/state/developStore";
import { comboFromEvent, commandFor, type ShortcutId } from "@/modules/shortcuts";
import { useShortcutMap } from "@/state/shortcutStore";
import { useCropEdit } from "@/state/cropEditStore";
import { useView } from "@/state/viewStore";
import { exportSelection, mergeSelectionToHdr, mergeSelectionToPanorama, renameSelection, setFlag, setLabel, setRating, trashOrRestore, virtualCopy } from "./photoActions";

/** Groups copied by Ctrl+Shift+C: everything except the photo-specific crop and geometry. */
const QUICK_COPY_GROUPS = SETTINGS_GROUPS.map((g) => g.id).filter((id) => !PHOTO_SPECIFIC_GROUPS.includes(id));

const NON_TEXT_INPUTS = new Set(["range", "checkbox", "radio", "button", "color", "file"]);

/**
 * True when the focused control handles this key itself. Text fields own every key; sliders
 * and checkboxes own plain keys (arrows, digits) but leave Ctrl/Cmd shortcuts to the app.
 */
function controlOwnsKey(target: EventTarget | null, e: KeyboardEvent): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.tagName === "TEXTAREA" || target.tagName === "SELECT") return true;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUTS.has(target.type) || !(e.ctrlKey || e.metaKey);
  return false;
}

/** Installs the global keyboard shortcuts. `photos` is the current visible photo list. */
export function useShortcuts(photos: Photo[], onOpen: (photo: Photo) => void, onHelp: () => void): void {
  // Read the latest values from a ref so the listener is installed once.
  const latest = useRef({ photos, onOpen, onHelp });
  useEffect(() => {
    latest.current = { photos, onOpen, onHelp };
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || controlOwnsKey(e.target, e)) return;
      // Modal dialogs own the keyboard.
      if (document.querySelector('[role="dialog"]')) return;
      const combo = comboFromEvent(e);
      const command = combo ? commandFor(useShortcutMap.getState().keymap, combo) : null;
      if (!command) return;
      e.preventDefault();
      runCommand(command, latest.current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

interface CommandContext {
  photos: Photo[];
  onOpen(photo: Photo): void;
  onHelp(): void;
}

function step(photos: Photo[], delta: 1 | -1): void {
  const view = useView.getState();
  if (photos.length === 0) return;
  const index = photos.findIndex((p) => p.id === view.activeId);
  const next = index < 0 ? 0 : Math.min(photos.length - 1, Math.max(0, index + delta));
  view.select(photos[next].id, "replace");
}

/** What each command does. */
function runCommand(command: ShortcutId, { photos, onOpen, onHelp }: CommandContext): void {
  const view = useView.getState();
  const develop = useDevelop.getState();
  const inDevelop = view.module === "develop";
  switch (command) {
    case "library.grid":
      view.setModule("library");
      view.setLibraryView("grid");
      return;
    case "library.loupe":
      view.setModule("library");
      view.setLibraryView("loupe");
      return;
    case "develop.open": {
      const active = photos.find((p) => p.id === view.activeId);
      if (active) onOpen(active);
      return;
    }
    case "library.compare": {
      const [a, b] = view.selection;
      if (a && b) {
        view.setModule("library");
        useView.setState({ activeId: a, compareId: b, libraryView: "compare" });
      }
      return;
    }
    case "view.fullscreen":
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.documentElement.requestFullscreen?.().catch(() => undefined);
      return;
    case "rating.0":
    case "rating.1":
    case "rating.2":
    case "rating.3":
    case "rating.4":
    case "rating.5":
      void setRating(Number(command.slice(-1)));
      return;
    case "label.red":
    case "label.yellow":
    case "label.green":
    case "label.blue":
      void setLabel(command.slice("label.".length) as "red" | "yellow" | "green" | "blue");
      return;
    case "flag.pick":
      void setFlag("pick");
      return;
    case "flag.reject":
      void setFlag("reject");
      return;
    case "flag.none":
      void setFlag(null);
      return;
    case "photo.previous":
      step(photos, -1);
      return;
    case "photo.next":
      step(photos, 1);
      return;
    case "select.all":
      view.selectAll(photos.map((p) => p.id));
      return;
    case "photo.trash":
      void trashOrRestore();
      return;
    case "photo.virtualCopy":
      void virtualCopy();
      return;
    case "edit.undo":
      if (inDevelop) void develop.undo();
      return;
    case "edit.redo":
      if (inDevelop) void develop.redo();
      return;
    case "develop.beforeAfter":
      if (inDevelop) view.setShowBefore(!view.showBefore);
      return;
    case "develop.splitView":
      if (inDevelop) view.setSplitView(!view.splitView);
      return;
    case "develop.crop":
      if (inDevelop && develop.source) useCropEdit.getState().setActive(!useCropEdit.getState().active);
      return;
    case "settings.copy":
      // Copies the photo open in Develop; in the Library it would not be the selected photo.
      if (inDevelop) develop.copySettings(QUICK_COPY_GROUPS);
      return;
    case "settings.paste":
      pasteSettings(view.selection).catch((error) => console.error("Pasting settings failed:", error));
      return;
    case "photo.export":
      exportSelection();
      return;
    case "photo.rename":
      renameSelection();
      return;
    case "photo.hdr":
      mergeSelectionToHdr();
      return;
    case "photo.panorama":
      mergeSelectionToPanorama();
      return;
    case "app.help":
      onHelp();
      return;
  }
}
