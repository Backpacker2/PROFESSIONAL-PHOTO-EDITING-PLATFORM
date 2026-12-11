"use client";

import type { CompatibilityReport as Report, SupportLevel } from "@/modules/presets/types";

export const LEVEL_LABELS: Record<SupportLevel, string> = {
  full: "Fully supported",
  partial: "Partially supported",
  unsupported: "Not supported (kept)",
  requiresProfile: "Needs camera profile",
  requiresProfileFile: "Needs profile/LUT file",
  requiresLightroomFeature: "Lightroom-only feature",
  metadata: "Descriptive data",
};

const LEVEL_TONE: Record<SupportLevel, string> = {
  full: "text-ok",
  partial: "text-warn",
  unsupported: "text-danger",
  requiresProfile: "text-warn",
  requiresProfileFile: "text-warn",
  requiresLightroomFeature: "text-danger",
  metadata: "text-faint",
};

export function OverallBadge({ overall }: { overall: Report["overall"] }) {
  const text = overall === "full" ? "Full" : overall === "partial" ? "Partial" : "Unsupported";
  const tone = overall === "full" ? "bg-ok/15 text-ok" : overall === "partial" ? "bg-warn/15 text-warn" : "bg-danger/15 text-danger";
  return <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${tone}`}>{text}</span>;
}

/** Validation report: every Lightroom setting with how it was handled. Nothing is hidden. */
export function CompatibilityReport({ report }: { report: Report }) {
  const levels = (Object.keys(LEVEL_LABELS) as SupportLevel[]).filter((l) => report.counts[l] > 0);
  return (
    <div className="space-y-2 text-xs" data-testid="compatibility-report">
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {levels.map((l) => (
          <span key={l} className={LEVEL_TONE[l]}>
            {report.counts[l]} {LEVEL_LABELS[l].toLowerCase()}
          </span>
        ))}
      </div>
      {levels
        .filter((l) => l !== "full" && l !== "metadata")
        .map((level) => (
          <details key={level} open={level !== "partial"}>
            <summary className={`cursor-pointer ${LEVEL_TONE[level]}`}>{LEVEL_LABELS[level]}</summary>
            <ul className="mt-1 space-y-0.5 pl-3">
              {report.entries
                .filter((e) => e.level === level)
                .map((e) => (
                  <li key={e.key}>
                    <span className="font-mono text-[11px]">{e.key}</span>
                    <span className="text-faint"> = {e.value}</span>
                    {e.note && <span className="block text-dim">{e.note}</span>}
                  </li>
                ))}
            </ul>
          </details>
        ))}
      <details>
        <summary className="cursor-pointer text-dim">All {report.entries.length} settings</summary>
        <ul className="mt-1 max-h-48 space-y-0.5 overflow-auto pl-3">
          {report.entries.map((e) => (
            <li key={e.key} className="flex gap-2">
              <span className={`w-2 shrink-0 ${LEVEL_TONE[e.level]}`}>●</span>
              <span className="font-mono text-[11px]">{e.key}</span>
              <span className="truncate text-faint">{e.value}</span>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
