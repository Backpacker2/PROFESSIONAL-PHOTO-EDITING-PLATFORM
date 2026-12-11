"use client";

import type { ReactNode } from "react";
import { Icon } from "./Icon";

/** Collapsible panel section with a header row (Lightroom-style). */
export function Section({
  title,
  open,
  onToggle,
  actions,
  children,
  testId,
}: {
  title: string;
  open: boolean;
  onToggle(): void;
  actions?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section className="border-b border-line" data-testid={testId}>
      <div className="flex h-8 items-center gap-1 pl-2 pr-1">
        <button
          type="button"
          className="flex flex-1 items-center gap-1.5 text-left text-xs font-semibold uppercase tracking-wider text-dim hover:text-text"
          onClick={onToggle}
          aria-expanded={open}
        >
          <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
          {title}
        </button>
        {actions}
      </div>
      {open && <div className="px-3 pb-3">{children}</div>}
    </section>
  );
}
