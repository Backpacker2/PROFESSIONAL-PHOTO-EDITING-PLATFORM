"use client";

import { useEffect, useRef, type ReactNode } from "react";

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
import { IconButton } from "./Button";

/** Open dialogs, oldest first. */
const openDialogs: (HTMLDivElement | null)[] = [];

/** Modal dialog. Escape and the close button call `onClose`. */
export function Dialog({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: string;
  onClose(): void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });

  // Focus moves into the dialog, Tab stays inside it, and focus returns on close.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const el = panel.current;
    const focusable = () =>
      el ? [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((f) => !f.hasAttribute("disabled") && f.offsetParent !== null) : [];
    // Respect an autoFocus field inside the dialog; otherwise focus the first control after the header.
    if (el && !el.contains(document.activeElement)) (focusable()[1] ?? focusable()[0] ?? el).focus();
    openDialogs.push(el);
    const onKey = (e: KeyboardEvent) => {
      // With stacked dialogs only the topmost one reacts to keys.
      if (openDialogs[openDialogs.length - 1] !== el) return;
      if (e.key === "Escape") close.current();
      if (e.key !== "Tab" || !el) return;
      const items = focusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      } else if (!el.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      openDialogs.splice(openDialogs.lastIndexOf(el), 1);
      previous?.focus?.();
    };
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`flex max-h-full w-full flex-col rounded-lg outline-none border border-line bg-panel shadow-2xl ${wide ? "max-w-3xl" : "max-w-lg"}`}
      >
        <header className="flex h-10 items-center justify-between border-b border-line pl-4 pr-2">
          <h2 className="text-sm font-semibold">{title}</h2>
          <IconButton icon="close" label="Close" onClick={onClose} />
        </header>
        <div className="min-h-0 flex-1 overflow-auto p-4">{children}</div>
        {footer && <footer className="flex justify-end gap-2 border-t border-line px-4 py-3">{footer}</footer>}
      </div>
    </div>
  );
}
