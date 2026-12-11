"use client";

import { visiblePanels } from "@/modules/workspace/workspaces";
import { useView } from "@/state/viewStore";
import { useActiveWorkspace } from "@/state/workspaceStore";
import { Viewport } from "../develop/Viewport";
import { LibraryView } from "../library/LibraryView";
import type { ShellProps } from "./AppShell";
import { Filmstrip } from "./Filmstrip";
import { PanelColumn } from "./panelRegistry";
import { PhotoContextMenu } from "./PhotoContextMenu";
import { ResizeHandle } from "./ResizeHandle";
import { TopBar } from "./TopBar";

/**
 * Lightroom-style desktop layout: top bar, left panel, centre view, right panel, filmstrip.
 * Which panels the columns hold comes from the active workspace.
 */
export function DesktopShell({ photos, stackSizes, onOpen, onImport, onHelp }: ShellProps) {
  const activeModule = useView((s) => s.module);
  const leftOpen = useView((s) => s.leftOpen);
  const rightOpen = useView((s) => s.rightOpen);
  const filmstripOpen = useView((s) => s.filmstripOpen);
  const leftWidth = useView((s) => s.leftWidth);
  const rightWidth = useView((s) => s.rightWidth);
  const setPanelWidth = useView((s) => s.setPanelWidth);
  const workspace = useActiveWorkspace();
  const left = visiblePanels(workspace, "left", activeModule);
  const right = visiblePanels(workspace, "right", activeModule);

  return (
    <div className="flex h-full flex-col" data-testid="desktop-shell">
      <TopBar onImport={onImport} onHelp={onHelp} />
      <div className="flex min-h-0 flex-1">
        {leftOpen && left.length > 0 && (
          <>
            <aside className="shrink-0 overflow-y-auto border-r border-line bg-panel" style={{ width: leftWidth }} data-testid="left-panel">
              <PanelColumn panels={left} />
            </aside>
            <ResizeHandle side="left" width={leftWidth} onResize={(w) => setPanelWidth("left", w)} />
          </>
        )}
        <main className="min-w-0 flex-1">
          {activeModule === "library" ? <LibraryView photos={photos} stackSizes={stackSizes} onOpen={onOpen} onImport={onImport} /> : <Viewport />}
        </main>
        {rightOpen && right.length > 0 && (
          <>
            <ResizeHandle side="right" width={rightWidth} onResize={(w) => setPanelWidth("right", w)} />
            <aside className="shrink-0 overflow-y-auto border-l border-line bg-panel" style={{ width: rightWidth }} data-testid="right-panel">
              <div data-testid={activeModule === "develop" ? "develop-panel" : undefined}>
                <PanelColumn panels={right} />
              </div>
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
