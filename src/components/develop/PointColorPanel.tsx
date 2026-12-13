"use client";

import { MAX_POINT_COLORS, swatchCss, type PointColor } from "@/modules/develop";
import { useDevelop } from "@/state/developStore";
import { changePointColors, removePointColor, savePointColors, usePointColorEdit, withPointColor } from "@/state/pointColorEditStore";
import { Button } from "../ui/Button";
import { Slider } from "../ui/Slider";

const SLIDERS: ReadonlyArray<{ key: "hueShift" | "saturationShift" | "luminanceShift" | "range"; label: string; min: number; defaultValue: number }> = [
  { key: "hueShift", label: "Hue", min: -100, defaultValue: 0 },
  { key: "saturationShift", label: "Saturation", min: -100, defaultValue: 0 },
  { key: "luminanceShift", label: "Luminance", min: -100, defaultValue: 0 },
  { key: "range", label: "Range", min: 0, defaultValue: 50 },
];

/**
 * Point Color (in the Color Mixer): pick a colour on the photo, then shift its hue, saturation
 * and luminance; Range sets how close a colour must be to the picked one to change with it.
 */
export function PointColorPanel() {
  const swatches = useDevelop((s) => s.settings?.pointColors ?? []);
  const picking = usePointColorEdit((s) => s.picking);
  const setPicking = usePointColorEdit((s) => s.setPicking);
  const selectedId = usePointColorEdit((s) => s.selectedId);
  const select = usePointColorEdit((s) => s.select);
  const selected = swatches.find((s) => s.id === selectedId) ?? null;
  const full = swatches.length >= MAX_POINT_COLORS;

  return (
    <div className="mt-3 border-t border-line pt-2" data-testid="point-color">
      <div className="flex items-center justify-between pb-1">
        <span className="text-xs font-semibold text-dim">Point Color</span>
        <Button
          icon="eyedropper"
          variant={picking ? "primary" : "default"}
          aria-pressed={picking}
          disabled={full && !picking}
          title={full ? `At most ${MAX_POINT_COLORS} colours` : "Click a colour on the photo (Esc cancels)"}
          onClick={() => setPicking(!picking)}
        >
          {picking ? "Click the photo…" : "Pick a colour"}
        </Button>
      </div>
      {swatches.length === 0 ? (
        <p className="text-xs text-faint">Pick a colour on the photo to change just that colour.</p>
      ) : (
        <div className="flex flex-wrap gap-1.5 py-1" role="group" aria-label="Point colors">
          {swatches.map((swatch, i) => (
            <button
              key={swatch.id}
              type="button"
              className={`h-6 w-6 rounded border-2 ${swatch.id === selectedId ? "border-accent" : "border-line"}`}
              style={{ background: swatchCss(swatch) }}
              aria-label={`Point color ${i + 1}`}
              aria-pressed={swatch.id === selectedId}
              onClick={() => select(swatch.id === selectedId ? null : swatch.id)}
            />
          ))}
        </div>
      )}
      {selected && <SwatchEditor swatch={selected} index={swatches.indexOf(selected)} />}
    </div>
  );
}

function SwatchEditor({ swatch, index }: { swatch: PointColor; index: number }) {
  return (
    <div className="pt-1" data-testid="point-color-editor">
      {SLIDERS.map(({ key, label, min, defaultValue }) => (
        <Slider
          key={key}
          label={label}
          value={swatch[key]}
          min={min}
          max={100}
          step={1}
          defaultValue={defaultValue}
          onChange={(v) => changePointColors(withPointColor(swatch.id, { [key]: v }))}
          onCommit={(v) => void savePointColors(withPointColor(swatch.id, { [key]: v }), `Point color ${index + 1}: ${label.toLowerCase()}`)}
        />
      ))}
      <Button variant="danger" className="mt-1" onClick={() => void removePointColor(swatch.id)}>
        Delete colour
      </Button>
    </div>
  );
}
