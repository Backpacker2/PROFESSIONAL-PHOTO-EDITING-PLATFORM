"use client";

import { useEffect, useMemo, useState } from "react";
import { autoEnhance, measureForSuggestions, suggestEdits, type PhotoMeasures } from "@/modules/develop/suggestions";
import { useDevelop, type DevelopSource } from "@/state/developStore";
import { Button } from "../ui/Button";
import { Section } from "../ui/Section";

/** Measurements per decoded photo, so remounting the panel (or a second layout) does not measure again. */
const measured = new WeakMap<DevelopSource, PhotoMeasures>();

function measuresOf(source: DevelopSource): PhotoMeasures {
  let m = measured.get(source);
  if (!m) {
    m = measureForSuggestions(source.image, source.isRaw, source.fullWidth);
    measured.set(source, m);
  }
  return m;
}

/**
 * Suggestions: edits proposed from measurements of this photo (exposure, colour cast, tilt,
 * noise, sky) and from what the on-device models found in it (people). Each one can be applied
 * on its own; "Auto enhance" applies all corrections as one history step.
 */
export function SuggestionsSection() {
  const settings = useDevelop((s) => s.settings!);
  const source = useDevelop((s) => s.source);
  const analysis = useDevelop((s) => s.analysis);
  const labels = useDevelop((s) => s.photo?.aiLabels);
  const apply = useDevelop((s) => s.apply);

  // Measured after the photo is on screen (about 0.1 s on a large decode), once per decode.
  const [done, setDone] = useState<{ source: DevelopSource; measures: PhotoMeasures } | null>(null);
  const measures = source ? (measured.get(source) ?? (done?.source === source ? done.measures : null)) : null;
  useEffect(() => {
    if (!source || measured.has(source)) return;
    const timer = setTimeout(() => setDone({ source, measures: measuresOf(source) }), 30);
    return () => clearTimeout(timer);
  }, [source]);
  const suggestions = useMemo(
    () =>
      source && analysis && measures
        ? suggestEdits({ settings, isRaw: source.isRaw, analysis, measures, size: [source.fullWidth, source.fullHeight], labels })
        : null,
    [settings, source, analysis, measures, labels],
  );
  const corrections = suggestions?.filter((s) => s.kind === "correction") ?? [];

  return (
    <Section title="Suggestions" id="suggestions" testId="suggestions-section">
      <div className="space-y-2 pb-2 text-xs">
        {suggestions === null ? (
          <p className="text-dim">Measuring the photo…</p>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              <p className="text-dim">
                {corrections.length === 0 ? "Nothing to correct was measured." : `${corrections.length} correction${corrections.length === 1 ? "" : "s"} measured.`}
              </p>
              <Button
                variant="primary"
                icon="wand"
                disabled={corrections.length === 0}
                onClick={() => void apply(autoEnhance(settings, suggestions), "Auto enhance")}
                title="Apply every correction below as one step"
              >
                Auto enhance
              </Button>
            </div>
            {suggestions.length > 0 && (
              <ul className="space-y-1.5" aria-label="Suggested edits">
                {suggestions.map((s) => (
                  <li key={s.id} data-suggestion={s.id} className="flex items-start gap-2 rounded border border-line p-2">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">
                        {s.title}
                        {s.kind === "creative" && <span className="ml-1.5 text-[10px] uppercase tracking-wider text-faint">Look</span>}
                      </p>
                      <p className="text-dim">{s.reason}</p>
                    </div>
                    <Button onClick={() => void apply(s.apply(settings), s.title)} aria-label={`Apply: ${s.title}`}>
                      Apply
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-faint">Rules on measurements of this photo, made on this device. Suggestions for a setting disappear once you change it.</p>
          </>
        )}
      </div>
    </Section>
  );
}
