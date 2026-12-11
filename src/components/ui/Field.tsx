import type { ReactNode } from "react";

/** Form row: label above a control, with an optional hint below. */
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-dim">{label}</span>
      {children}
      {hint && <span className="block text-[10px] text-faint">{hint}</span>}
    </label>
  );
}
