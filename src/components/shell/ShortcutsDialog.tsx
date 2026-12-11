"use client";

import { Dialog } from "../ui/Dialog";
import { SHORTCUTS } from "./useShortcuts";

/** Lists the keyboard shortcuts (opened with "?" or the keyboard button in the top bar). */
export function ShortcutsDialog({ onClose }: { onClose(): void }) {
  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-xs" data-testid="shortcuts">
        {SHORTCUTS.map(([keys, action]) => (
          <div key={keys} className="contents">
            <dt>
              <kbd className="rounded border border-line bg-panel-2 px-1.5 py-0.5 font-mono text-[11px]">{keys}</kbd>
            </dt>
            <dd className="text-dim">{action}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}
