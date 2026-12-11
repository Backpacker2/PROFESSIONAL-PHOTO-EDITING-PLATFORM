"use client";

import { useEffect, useRef } from "react";
import type { Photo } from "@/modules/catalog/types";
import { SETTINGS_GROUPS } from "@/modules/develop/settings";
import { pasteSettings, useDevelop } from "@/state/developStore";
import { useView } from "@/state/viewStore";
import { exportSelection, setFlag, setLabel, setRating, trashOrRestore, virtualCopy } from "./photoActions";

const LABEL_KEYS = { "6": "red", "7": "yellow", "8": "green", "9": "blue" } as const;

/** Groups copied by Ctrl+Shift+C: everything except the photo-specific crop and geometry. */
const QUICK_COPY_GROUPS = SETTINGS_GROUPS.map((g) => g.id).filter((id) => id !== "crop" && id !== "geometry");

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

/** The keyboard shortcuts, as listed in the shortcuts dialog. Keep in sync with the handler below. */
export const SHORTCUTS: ReadonlyArray<[string, string]> = [
  ["G", "Library grid"],
  ["E", "Library loupe"],
  ["D", "Develop the active photo"],
  ["C", "Compare the two selected photos"],
  ["F", "Toggle fullscreen"],
  ["0–5", "Set rating"],
  ["6–9", "Toggle red / yellow / green / blue label"],
  ["P / X / U", "Pick / reject / unflag"],
  ["← / →", "Previous / next photo"],
  ["Ctrl+A", "Select all"],
  ["Delete", "Move to trash (restore inside the trash)"],
  ["Ctrl+'", "Create virtual copy"],
  ["Ctrl+Z / Ctrl+Shift+Z", "Undo / redo (Develop)"],
  ["\\", "Before / after (Develop)"],
  ["Ctrl+Shift+C / Ctrl+Shift+V", "Copy settings (Develop) / paste onto the selection"],
  ["Ctrl+Shift+E", "Export the selection"],
  ["?", "Show this list"],
];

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
      const { photos, onOpen, onHelp } = latest.current;
      const view = useView.getState();
      const develop = useDevelop.getState();
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const active = photos.find((p) => p.id === view.activeId);
      let handled = true;

      if (mod && key === "z" && !e.shiftKey) {
        if (view.module === "develop") void develop.undo();
      } else if ((mod && key === "z" && e.shiftKey) || (mod && key === "y")) {
        if (view.module === "develop") void develop.redo();
      } else if (mod && e.shiftKey && key === "c") {
        // Copies the photo open in Develop; in the Library it would not be the selected photo.
        if (view.module === "develop") develop.copySettings(QUICK_COPY_GROUPS);
      } else if (mod && e.shiftKey && key === "v") {
        pasteSettings(view.selection).catch((error) => console.error("Pasting settings failed:", error));
      } else if (mod && e.shiftKey && key === "e") {
        exportSelection();
      } else if (mod && key === "a") {
        view.selectAll(photos.map((p) => p.id));
      } else if (mod && key === "'") {
        void virtualCopy();
      } else if (mod || e.altKey) {
        handled = false;
      } else if (key === "?") {
        onHelp();
      } else if (key === "g") {
        view.setModule("library");
        view.setLibraryView("grid");
      } else if (key === "e") {
        view.setModule("library");
        view.setLibraryView("loupe");
      } else if (key === "d") {
        if (active) onOpen(active);
      } else if (key === "c") {
        const [a, b] = view.selection;
        if (a && b) {
          view.setModule("library");
          useView.setState({ activeId: a, compareId: b, libraryView: "compare" });
        }
      } else if (key === "f") {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen?.().catch(() => undefined);
      } else if (/^[0-5]$/.test(key)) {
        void setRating(Number(key));
      } else if (key in LABEL_KEYS) {
        void setLabel(LABEL_KEYS[key as keyof typeof LABEL_KEYS]);
      } else if (key === "p") {
        void setFlag("pick");
      } else if (key === "x") {
        void setFlag("reject");
      } else if (key === "u") {
        void setFlag(null);
      } else if (key === "\\") {
        if (view.module === "develop") view.setShowBefore(!view.showBefore);
      } else if (key === "ArrowLeft" || key === "ArrowRight") {
        if (photos.length === 0) return;
        const index = photos.findIndex((p) => p.id === view.activeId);
        const next = index < 0 ? 0 : Math.min(photos.length - 1, Math.max(0, index + (key === "ArrowRight" ? 1 : -1)));
        view.select(photos[next].id, "replace");
      } else if (key === "Delete" || key === "Backspace") {
        void trashOrRestore();
      } else {
        handled = false;
      }
      if (handled) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
