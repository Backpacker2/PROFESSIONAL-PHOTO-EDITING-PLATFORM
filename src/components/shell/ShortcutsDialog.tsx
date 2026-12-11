"use client";

import { useEffect, useMemo, useState } from "react";
import { comboFromEvent, formatCombo, SHORTCUT_ACTIONS, SHORTCUT_IDS, type ShortcutId } from "@/modules/shortcuts/keymap";
import { useShortcutMap } from "@/state/shortcutStore";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * Keyboard shortcuts: lists every command with its keys and lets the user add, remove and
 * reset them. Opened with "?" or the keyboard button in the top bar.
 */
export function ShortcutsDialog({ onClose }: { onClose(): void }) {
  const keymap = useShortcutMap((s) => s.keymap);
  const overrides = useShortcutMap((s) => s.overrides);
  const assign = useShortcutMap((s) => s.assign);
  const remove = useShortcutMap((s) => s.remove);
  const resetCommand = useShortcutMap((s) => s.resetCommand);
  const resetAll = useShortcutMap((s) => s.resetAll);
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<ShortcutId | null>(null);
  const [notice, setNotice] = useState("");
  const mac = useMemo(() => isMac(), []);

  // While recording, the next key press becomes the new combination. This listener runs in
  // the capture phase, before the dialog's own Escape/Tab handling.
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "Escape" || e.key === "Tab") {
        setRecording(null);
        return;
      }
      const combo = comboFromEvent(e);
      if (!combo) return; // a modifier on its own: wait for the key
      const taken = assign(recording, combo);
      setNotice(
        taken
          ? `${formatCombo(combo, mac)} assigned to “${SHORTCUT_ACTIONS[recording].label}” and removed from “${SHORTCUT_ACTIONS[taken].label}”.`
          : `${formatCombo(combo, mac)} added to “${SHORTCUT_ACTIONS[recording].label}”.`,
      );
      setRecording(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording, assign, mac]);

  const q = query.trim().toLowerCase();
  const ids = SHORTCUT_IDS.filter(
    (id) => !q || SHORTCUT_ACTIONS[id].label.toLowerCase().includes(q) || keymap[id].some((c) => formatCombo(c, mac).toLowerCase().includes(q)),
  );

  return (
    <Dialog
      title="Keyboard shortcuts"
      onClose={onClose}
      wide
      footer={
        <>
          <Button className="mr-auto" onClick={() => (resetAll(), setNotice("All shortcuts reset to the defaults."))}>
            Reset all
          </Button>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-xs">
        <input className="input" placeholder="Search commands or keys" aria-label="Search shortcuts" value={query} onChange={(e) => setQuery(e.target.value)} />
        <p className="min-h-4 text-dim" role="status">
          {recording ? `Press the new keys for “${SHORTCUT_ACTIONS[recording].label}” (Escape cancels).` : notice}
        </p>
        <table className="w-full" data-testid="shortcuts">
          <tbody>
            {ids.map((id) => (
              <tr key={id} className="border-b border-line/50" data-command={id}>
                <td className="py-1 pr-3">{SHORTCUT_ACTIONS[id].label}</td>
                <td className="py-1">
                  <div className="flex flex-wrap items-center gap-1">
                    {keymap[id].map((combo) => (
                      <span key={combo} className="inline-flex items-center rounded border border-line bg-panel-2 font-mono text-[11px]">
                        <kbd className="px-1.5 py-0.5">{formatCombo(combo, mac)}</kbd>
                        <button
                          type="button"
                          className="px-1 text-faint hover:text-danger"
                          aria-label={`Remove ${formatCombo(combo, mac)} from ${SHORTCUT_ACTIONS[id].label}`}
                          onClick={() => remove(id, combo)}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                    {keymap[id].length === 0 && <span className="text-faint">No shortcut</span>}
                  </div>
                </td>
                <td className="w-0 whitespace-nowrap py-1 pl-2 text-right">
                  <Button
                    variant="ghost"
                    aria-pressed={recording === id}
                    aria-label={`Add shortcut for ${SHORTCUT_ACTIONS[id].label}`}
                    onClick={() => setRecording(recording === id ? null : id)}
                  >
                    {recording === id ? "Press keys…" : "Add"}
                  </Button>
                  {overrides[id] && (
                    <Button variant="ghost" aria-label={`Reset ${SHORTCUT_ACTIONS[id].label}`} onClick={() => resetCommand(id)}>
                      Reset
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Dialog>
  );
}
