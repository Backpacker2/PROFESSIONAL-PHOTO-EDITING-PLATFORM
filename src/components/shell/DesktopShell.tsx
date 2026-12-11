"use client";

import { useCatalog } from "@/state/catalogStore";
import { useView } from "@/state/viewStore";
import { DevelopPanel } from "../develop/DevelopPanel";
import { CopyPasteSettings, HistoryPanel } from "../develop/HistoryPanel";
import { Viewport } from "../develop/Viewport";
import { InfoPanel } from "../library/InfoPanel";
import { LibraryView } from "../library/LibraryView";
import { SourcesPanel } from "../library/SourcesPanel";
import { PresetPanel } from "../presets/PresetPanel";
import type { ShellProps } from "./AppShell";
import { Filmstrip } from "./Filmstrip";
import { PhotoContextMenu } from "./PhotoContextMenu";
import { ResizeHandle } from "./ResizeHandle";
import { TopBar } from "./TopBar";

/** Lightroom-style desktop layout: top bar, left panel, centre view, right panel, filmstrip. */
export function DesktopShell({ photos, stackSizes, onOpen, onImport, onHelp }: ShellProps) {
  const activeModule = useView((s) => s.module);
  const leftOpen = useView((s) => s.leftOpen);
  const rightOpen = useView((s) => s.rightOpen);
  const filmstripOpen = useView((s) => s.filmstripOpen);
  const leftWidth = useView((s) => s.leftWidth);
  const rightWidth = useView((s) => s.rightWidth);
  const setPanelWidth = useView((s) => s.setPanelWidth);
  const activeId = useView((s) => s.activeId);
  const selection = useView((s) => s.selection);
  // From the whole catalog: the active photo may be hidden by a filter but is still shown.
  const active = useCatalog((s) => s.photos.find((p) => p.id === activeId));

  return (
    <div className="flex h-full flex-col" data-testid="desktop-shell">
      <TopBar onImport={onImport} onHelp={onHelp} />
      <div className="flex min-h-0 flex-1">
        {leftOpen && (
          <>
            <aside className="shrink-0 overflow-y-auto border-r border-line bg-panel" style={{ width: leftWidth }} data-testid="left-panel">
              {activeModule === "library" ? (
                <SourcesPanel />
              ) : (
                <>
                  <PresetPanel />
                  <HistoryPanel />
                </>
              )}
            </aside>
            <ResizeHandle side="left" width={leftWidth} onResize={(w) => setPanelWidth("left", w)} />
          </>
        )}
        <main className="min-w-0 flex-1">
          {activeModule === "library" ? <LibraryView photos={photos} stackSizes={stackSizes} onOpen={onOpen} onImport={onImport} /> : <Viewport />}
        </main>
        {rightOpen && (
          <>
            <ResizeHandle side="right" width={rightWidth} onResize={(w) => setPanelWidth("right", w)} />
            <aside className="shrink-0 overflow-y-auto border-l border-line bg-panel" style={{ width: rightWidth }} data-testid="right-panel">
              {activeModule === "library" ? (
                <InfoPanel photo={active} selection={selection} />
              ) : (
                <>
                  <CopyPasteSettings />
                  <DevelopPanel />
                </>
              )}
            </aside>
          </>
        )}
      </div>
      {filmstripOpen && (
        <div className="h-[100px] shrink-0 border-t border-line bg-panel">
          <PhotoContextMenu>
            <Filmstrip photos={photos} onOpen={onOpen} />
          </PhotoContextMenu>
        </div>
      )}
    </div>
  );
}
