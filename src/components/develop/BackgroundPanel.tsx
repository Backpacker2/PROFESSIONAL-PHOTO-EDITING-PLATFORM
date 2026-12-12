"use client";

import { useEffect, useRef } from "react";
import { cloneSettings, type BackgroundMode, type BackgroundSubject, type DevelopSettings } from "@/modules/develop/settings";
import { useDevelop } from "@/state/developStore";
import { Section } from "../ui/Section";
import { Segmented } from "../ui/Segmented";
import { SettingSlider } from "./SettingSlider";

const MODES: ReadonlyArray<{ value: BackgroundMode; label: string }> = [
  { value: "keep", label: "Keep" },
  { value: "remove", label: "Remove" },
  { value: "color", label: "Colour" },
  { value: "blur", label: "Blur" },
];

const SUBJECTS: ReadonlyArray<{ value: BackgroundSubject; label: string }> = [
  { value: "subject", label: "Main subject (people, animals, objects)" },
  { value: "person", label: "People (best for portraits)" },
];

const SWATCHES = [
  { color: "#ffffff", label: "White" },
  { color: "#e6e6e6", label: "Light grey" },
  { color: "#808080", label: "Grey" },
  { color: "#000000", label: "Black" },
];

/**
 * Background: removes, recolours or blurs what is behind the subject the AI selects
 * (pipeline/background.ts). The selection is computed on this device, like AI mask parts.
 */
export function BackgroundSection() {
  const bg = useDevelop((s) => s.settings!.background);
  const settings = useDevelop((s) => s.settings!);
  const apply = useDevelop((s) => s.apply);
  const change = useDevelop((s) => s.change);
  const commit = useDevelop((s) => s.commit);

  const update = (patch: Partial<DevelopSettings["background"]>, label: string) => {
    const next = cloneSettings(settings);
    Object.assign(next.background, patch);
    void apply(next, label);
  };

  return (
    <Section title="Background" id="background" testId="background-section">
      <div className="space-y-2 pb-2 text-xs">
        <p className="text-dim">Keeps the subject the AI finds and changes what is behind it.</p>
        <Segmented
          label="Background"
          options={MODES}
          value={bg.mode}
          onChange={(mode) => update({ mode }, `Background: ${MODES.find((m) => m.value === mode)!.label}`)}
        />
        {bg.mode !== "keep" && (
          <label className="flex items-center gap-2 text-dim">
            Keep
            <select
              className="input min-w-0 flex-1"
              aria-label="Background subject"
              value={bg.subject}
              onChange={(e) => update({ subject: e.target.value as BackgroundSubject }, "Background: subject")}
            >
              {SUBJECTS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {bg.mode === "color" && (
          <div className="flex items-center gap-1.5">
            {SWATCHES.map((s) => (
              <button
                key={s.color}
                type="button"
                title={s.label}
                aria-label={`Background ${s.label.toLowerCase()}`}
                aria-pressed={bg.color === s.color}
                onClick={() => update({ color: s.color }, "Background colour")}
                className={`h-6 w-6 rounded border ${bg.color === s.color ? "border-accent" : "border-line"}`}
                style={{ background: s.color }}
              />
            ))}
            <ColorInput
              value={bg.color}
              label="Background colour"
              onInput={(color) => change("background.color", color)}
              onCommit={() => void commit("Background colour")}
            />
          </div>
        )}
        {bg.mode === "blur" && <SettingSlider path="background.blur" label="Background blur" />}
        {bg.mode === "remove" && (
          <p className="text-faint">Transparent in PNG, TIFF and WebP exports. JPEG has no transparency: the background becomes white there.</p>
        )}
      </div>
    </Section>
  );
}

/**
 * Colour picker: follows the picker live and adds one history step when the choice is made
 * (the native "change" event; React's onChange fires on every movement).
 */
function ColorInput({ value, label, onInput, onCommit }: { value: string; label: string; onInput(color: string): void; onCommit(): void }) {
  const ref = useRef<HTMLInputElement>(null);
  const commitRef = useRef(onCommit);
  useEffect(() => {
    commitRef.current = onCommit;
  });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const done = () => commitRef.current();
    el.addEventListener("change", done);
    return () => el.removeEventListener("change", done);
  }, []);
  return (
    <input
      ref={ref}
      type="color"
      aria-label={label}
      value={value}
      onChange={(e) => onInput(e.target.value)}
      className="h-6 w-8 cursor-pointer rounded border border-line bg-transparent"
    />
  );
}
