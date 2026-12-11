"use client";

import { canRedo, canUndo } from "@/modules/develop/editDocument";
import { useDevelop } from "@/state/developStore";
import { useView } from "@/state/viewStore";
import { Button, IconButton } from "../ui/Button";
import { exportSelection } from "./photoActions";

/** Application bar: module switch, import, undo/redo and panel toggles. */
export function TopBar({ onImport, onHelp }: { onImport(): void; onHelp(): void }) {
  const activeModule = useView((s) => s.module);
  const setModule = useView((s) => s.setModule);
  const activeId = useView((s) => s.activeId);
  const leftOpen = useView((s) => s.leftOpen);
  const rightOpen = useView((s) => s.rightOpen);
  const filmstripOpen = useView((s) => s.filmstripOpen);
  const togglePanel = useView((s) => s.togglePanel);
  const doc = useDevelop((s) => s.doc);
  const undo = useDevelop((s) => s.undo);
  const redo = useDevelop((s) => s.redo);

  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
      <span className="mr-2 select-none text-xs font-semibold tracking-[0.18em] text-dim">PHOTO EDITING PLATFORM</span>
      <nav className="flex items-center gap-0.5 rounded bg-panel-2 p-0.5" aria-label="Modules">
        {(["library", "develop"] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-current={activeModule === m ? "page" : undefined}
            disabled={m === "develop" && !activeId}
            onClick={() => setModule(m)}
            className={`rounded px-3 py-1 text-xs capitalize disabled:opacity-40 ${activeModule === m ? "bg-panel-3 text-text" : "text-dim hover:text-text"}`}
            data-testid={`module-${m}`}
          >
            {m}
          </button>
        ))}
      </nav>
      <Button icon="import" onClick={onImport} data-testid="open-import">
        Import
      </Button>
      <Button icon="export" onClick={exportSelection} disabled={!activeId} data-testid="open-export" title="Export (Ctrl+Shift+E)">
        Export
      </Button>
      <div className="ml-auto flex items-center gap-0.5">
        {activeModule === "develop" && (
          <>
            <IconButton icon="undo" label="Undo (Ctrl+Z)" disabled={!doc || !canUndo(doc)} onClick={() => void undo()} />
            <IconButton icon="redo" label="Redo (Ctrl+Shift+Z)" disabled={!doc || !canRedo(doc)} onClick={() => void redo()} />
            <span className="mx-1 h-4 w-px bg-line" />
          </>
        )}
        <IconButton icon="info" label="Keyboard shortcuts (?)" onClick={onHelp} />
        <IconButton icon="panelLeft" label="Left panel" active={leftOpen} onClick={() => togglePanel("left")} />
        <IconButton icon="filmstrip" label="Filmstrip" active={filmstripOpen} onClick={() => togglePanel("filmstrip")} />
        <IconButton icon="panelRight" label="Right panel" active={rightOpen} onClick={() => togglePanel("right")} />
      </div>
    </header>
  );
}
