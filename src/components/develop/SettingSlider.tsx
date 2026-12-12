"use client";

import { developsAsRaw } from "@/modules/catalog/types";
import { defaultSettingsFor, getPath, RANGES } from "@/modules/develop/settings";
import { useDevelop } from "@/state/developStore";
import { Slider } from "../ui/Slider";

/**
 * A slider bound to one develop setting path. Range and step come from the settings schema
 * (RANGES), the reset value from the photo's defaults, so panels never repeat those numbers.
 */
export function SettingSlider({
  path,
  label,
  track,
  unit,
  disabled,
}: {
  path: string;
  label: string;
  track?: string;
  unit?: string;
  disabled?: boolean;
}) {
  const value = useDevelop((s) => (s.settings ? (getPath(s.settings, path) as number) : 0));
  const isRaw = useDevelop((s) => !!s.photo && developsAsRaw(s.photo));
  const change = useDevelop((s) => s.change);
  const commit = useDevelop((s) => s.commit);
  const range = RANGES[path];
  if (!range) throw new Error(`No range defined for ${path}`);
  const defaultValue = getPath(defaultSettingsFor(isRaw), path) as number;

  return (
    <Slider
      label={label}
      value={value}
      min={range.min}
      max={range.max}
      step={range.step}
      defaultValue={defaultValue}
      track={track}
      unit={unit}
      disabled={disabled}
      onChange={(v) => change(path, v)}
      onCommit={(v) => {
        change(path, v);
        void commit(label);
      }}
    />
  );
}

/** Track gradients that show what a slider does. */
export const TRACKS = {
  temperature: "linear-gradient(90deg, #3d6fd8, #d9d9d9, #e3b23c)",
  tint: "linear-gradient(90deg, #3fae4c, #d9d9d9, #c447b8)",
  saturation: "linear-gradient(90deg, #8a8a8a, #d1453b 50%, #e8c73a 100%)",
  exposure: "linear-gradient(90deg, #111, #eee)",
  hue: (band: string) => HUE_TRACKS[band] ?? undefined,
} as const;

const HUE_TRACKS: Record<string, string> = {
  red: "linear-gradient(90deg, #d0349a, #e03a3a, #e8792f)",
  orange: "linear-gradient(90deg, #e03a3a, #e8792f, #e8c73a)",
  yellow: "linear-gradient(90deg, #e8792f, #e8c73a, #7cc23f)",
  green: "linear-gradient(90deg, #c8c83a, #3fae4c, #3ab0a8)",
  aqua: "linear-gradient(90deg, #3fae4c, #35b8c8, #3d6fd8)",
  blue: "linear-gradient(90deg, #35b8c8, #3d6fd8, #8a4fd8)",
  purple: "linear-gradient(90deg, #3d6fd8, #8a4fd8, #c447b8)",
  magenta: "linear-gradient(90deg, #8a4fd8, #c447b8, #e03a6a)",
};
