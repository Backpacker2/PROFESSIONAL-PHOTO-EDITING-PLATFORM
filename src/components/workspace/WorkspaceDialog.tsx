"use client";

import { useState } from "react";
import {
  hiddenPanels,
  PANELS,
  placePanel,
  removePanel,
  shiftPanel,
  togglePin,
  WIDTH_MAX,
  WIDTH_MIN,
  type Column,
  type PanelId,
  type Workspace,
} from "@/modules/workspace";
import { captureLayout, useActiveWorkspace, useWorkspaces } from "@/state/workspaceStore";
import { Button, IconButton } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";

/**
 * Edits the active workspace: panel order and columns (drag a panel, or use its arrows), pins, visibility of the columns and
 * filmstrip, widths. Built-in workspaces are never changed; saving one creates a copy.
 */
export function WorkspaceDialog({ onClose }: { onClose(): void }) {
  const active = useActiveWorkspace();
  const save = useWorkspaces((s) => s.save);
  const remove = useWorkspaces((s) => s.remove);
  // Start from what is on screen, so widths and collapsed panels are kept.
  const [draft, setDraft] = useState<Workspace>(() => {
    const current = captureLayout(active);
    return active.builtIn ? { ...current, name: `${active.name} (custom)` } : current;
  });

  /** The panel being dragged to another place (in its column or the other one). */
  const [dragging, setDragging] = useState<PanelId | null>(null);
  /** Drops the dragged panel at `index` of `column` (in the place of the panel there). */
  const dropAt = (column: Column, index: number) => {
    if (dragging) setDraft(placePanel(draft, dragging, column, index));
    setDragging(null);
  };

  const finish = (asNew: boolean) => {
    save(asNew ? { ...draft, builtIn: true } : draft); // builtIn makes save() create a new id
    onClose();
  };

  const row = (id: PanelId, column: Column, index: number, length: number) => (
    <li
      key={id}
      draggable
      onDragStart={(e) => {
        setDragging(id);
        e.dataTransfer.effectAllowed = "move";
        // Firefox starts a drag only when it carries data; a type of our own is dropped nowhere else.
        e.dataTransfer.setData("application/x-workspace-panel", id);
      }}
      onDragOver={(e) => dragging && e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation(); // not also dropped at the end of the column
        dropAt(column, index);
      }}
      onDragEnd={() => setDragging(null)}
      className={`flex items-center gap-1 rounded px-1 py-0.5 hover:bg-panel-2 ${dragging === id ? "opacity-60 ring-1 ring-accent" : ""}`}
      data-testid={`ws-panel-${id}`}
    >
      <span className="cursor-grab select-none text-faint" aria-hidden>
        ⋮⋮
      </span>
      <span className="flex-1 truncate" data-panel-title>
        {PANELS[id].title}
      </span>
      <span className="text-[10px] text-faint">{PANELS[id].module === "library" ? "Library" : "Develop"}</span>
      <IconButton icon="chevronDown" className="rotate-180" size={12} label={`Move ${PANELS[id].title} up`} disabled={index === 0} onClick={() => setDraft(shiftPanel(draft, id, -1))} />
      <IconButton icon="chevronDown" size={12} label={`Move ${PANELS[id].title} down`} disabled={index === length - 1} onClick={() => setDraft(shiftPanel(draft, id, 1))} />
      <IconButton
        icon={column === "left" ? "chevronRight" : "chevronLeft"}
        size={12}
        label={`Move ${PANELS[id].title} to the ${column === "left" ? "right" : "left"} column`}
        onClick={() => setDraft(placePanel(draft, id, column === "left" ? "right" : "left", Infinity))}
      />
      <button
        type="button"
        aria-pressed={draft.pinned.includes(id)}
        className={`rounded px-1 text-[10px] ${draft.pinned.includes(id) ? "bg-accent/20 text-accent" : "text-faint hover:text-text"}`}
        onClick={() => setDraft(togglePin(draft, id))}
        aria-label={`Pin ${PANELS[id].title}`}
      >
        pin
      </button>
      <IconButton icon="close" size={12} label={`Hide ${PANELS[id].title}`} onClick={() => setDraft(removePanel(draft, id))} />
    </li>
  );

  const column = (c: Column) => (
    <section aria-label={`${c === "left" ? "Left" : "Right"} column`} className="space-y-1">
      <h3 className="text-[10px] font-semibold uppercase tracking-wider text-faint">{c === "left" ? "Left" : "Right"} column</h3>
      {/* Dropped below the panels (or in an empty column): placed last. */}
      <ul
        className="min-h-10 space-y-0.5 rounded border border-line p-1"
        onDragOver={(e) => dragging && e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          dropAt(c, Infinity);
        }}
      >
        {draft[c].map((id, i) => row(id, c, i, draft[c].length))}
      </ul>
    </section>
  );

  const hidden = hiddenPanels(draft);
  return (
    <Dialog
      title="Customize workspace"
      onClose={onClose}
      wide
      footer={
        <>
          {!active.builtIn && (
            <Button
              variant="danger"
              className="mr-auto"
              onClick={() => {
                if (window.confirm(`Delete the workspace “${active.name}”?`)) {
                  remove(active.id);
                  onClose();
                }
              }}
            >
              Delete
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          {!active.builtIn && <Button onClick={() => finish(true)}>Save as new</Button>}
          <Button variant="primary" onClick={() => finish(active.builtIn === true)} data-testid="save-workspace">
            {active.builtIn ? "Save as new workspace" : "Save"}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-xs">
        <Field label="Name">
          <input className="input" aria-label="Workspace name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </Field>
        {active.builtIn && <p className="text-faint">Built-in workspaces stay as they are; your changes are saved as a new workspace.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          {column("left")}
          {column("right")}
        </div>
        {hidden.length > 0 && (
          <section aria-label="Hidden panels" className="space-y-1">
            <h3 className="text-[10px] font-semibold uppercase tracking-wider text-faint">Hidden panels</h3>
            <ul className="space-y-0.5">
              {hidden.map((id) => (
                <li key={id} className="flex items-center gap-2">
                  <span className="flex-1">{PANELS[id].title}</span>
                  <Button onClick={() => setDraft(placePanel(draft, id, "left", Infinity))}>Add left</Button>
                  <Button onClick={() => setDraft(placePanel(draft, id, "right", Infinity))}>Add right</Button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section aria-label="Layout" className="space-y-2">
          <div className="flex flex-wrap gap-4">
            {(["leftOpen", "rightOpen", "filmstripOpen"] as const).map((key) => (
              <label key={key} className="flex items-center gap-2">
                <input type="checkbox" checked={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.checked })} />
                {key === "leftOpen" ? "Left column" : key === "rightOpen" ? "Right column" : "Filmstrip"}
              </label>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            {(["leftWidth", "rightWidth"] as const).map((key) => (
              <Field key={key} label={`${key === "leftWidth" ? "Left" : "Right"} width (px)`}>
                <input
                  className="input"
                  type="number"
                  min={WIDTH_MIN}
                  max={WIDTH_MAX}
                  value={draft[key]}
                  onChange={(e) => setDraft({ ...draft, [key]: Number(e.target.value) })}
                />
              </Field>
            ))}
          </div>
        </section>
        <p className="text-faint">
          Pinned panels stay at the top of their column and cannot be collapsed. Each panel appears in the module it belongs to.
        </p>
      </div>
    </Dialog>
  );
}
