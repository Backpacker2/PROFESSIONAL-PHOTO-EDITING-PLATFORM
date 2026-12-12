"use client";

import { useState } from "react";
import { AI_TARGET_LABELS, AI_TARGETS, type AiTarget } from "@/modules/ai/targets";
import {
  COMPONENT_LABELS,
  LOCAL_SLIDERS,
  type ComponentMode,
  type ComponentType,
  type Mask,
  type MaskComponent,
} from "@/modules/develop/masks";
import { useDevelop } from "@/state/developStore";
import {
  addComponent,
  addMask,
  changeMasks,
  commitMasks,
  duplicateMask,
  removeComponent,
  removeMask,
  updateComponent,
  updateMask,
  useMaskEdit,
} from "@/state/maskEditStore";
import { Button, IconButton } from "../ui/Button";
import { Section } from "../ui/Section";
import { Segmented } from "../ui/Segmented";
import { Slider } from "../ui/Slider";
import { TRACKS } from "./SettingSlider";

const TYPES = Object.keys(COMPONENT_LABELS) as ComponentType[];
const MODE_LABELS: Record<ComponentMode, string> = { add: "Add", subtract: "Subtract", intersect: "Intersect" };

/** Hint shown under a component: how it is edited on the photo. */
const HOW_TO: Record<ComponentType, string> = {
  linear: "Drag the two handles on the photo: full effect at the solid line, none at the dashed line.",
  radial: "Drag the centre to move, the side handles to resize and rotate.",
  brush: "Paint on the photo. Alt (Option) or the Erase switch removes.",
  color: "Click “Pick colour”, then click a colour on the photo.",
  luminance: "Selects the tones between the two values.",
  ai: "Found automatically on this device. Works best when the subject or person is large in the frame.",
};

/** Name of a part in the list: the AI target for AI selections. */
function partLabel(c: MaskComponent): string {
  return c.type === "ai" ? `AI: ${AI_TARGET_LABELS[c.target]}` : COMPONENT_LABELS[c.type];
}

/** Masking: local adjustments with linear/radial gradients, brush, colour and luminance ranges. */
export function MaskingSection() {
  const masks = useDevelop((s) => s.settings?.masks ?? []);
  const maskId = useMaskEdit((s) => s.maskId);
  const select = useMaskEdit((s) => s.select);
  const overlay = useMaskEdit((s) => s.overlay);
  const setOverlay = useMaskEdit((s) => s.setOverlay);
  const [adding, setAdding] = useState<ComponentType>("radial");
  const selected = masks.find((m) => m.id === maskId) ?? null;

  return (
    <Section title="Masking" id="masking" testId="masking-section">
      <div className="space-y-2 px-3 pb-3 text-xs">
        <div className="flex gap-1">
          <select className="input flex-1" aria-label="New mask type" value={adding} onChange={(e) => setAdding(e.target.value as ComponentType)}>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {COMPONENT_LABELS[t]}
              </option>
            ))}
          </select>
          <Button icon="plus" onClick={() => void addMask(adding)} data-testid="add-mask">
            New mask
          </Button>
        </div>

        {masks.length > 0 && (
          <ul className="space-y-0.5" aria-label="Masks">
            {masks.map((m) => (
              <li key={m.id} className={`flex items-center gap-1 rounded px-1 ${m.id === maskId ? "bg-panel-3" : "hover:bg-panel-2"}`}>
                <button
                  type="button"
                  className={`min-w-0 flex-1 truncate py-1 text-left ${m.visible ? "" : "text-faint line-through"}`}
                  aria-pressed={m.id === maskId}
                  onClick={() => select(m.id === maskId ? null : m.id)}
                >
                  {m.name}
                </button>
                <IconButton
                  icon="eye"
                  size={12}
                  label={m.visible ? `Hide ${m.name}` : `Show ${m.name}`}
                  active={m.visible}
                  onClick={() => void commitMasks(updateMask(m.id, (x) => ({ ...x, visible: !x.visible })), m.visible ? "Hide mask" : "Show mask")}
                />
                <IconButton icon="copy" size={12} label={`Duplicate ${m.name}`} onClick={() => void duplicateMask(m.id)} />
                <IconButton icon="trash" size={12} label={`Delete ${m.name}`} onClick={() => void removeMask(m.id)} />
              </li>
            ))}
          </ul>
        )}
        {masks.length === 0 && <p className="text-faint">No masks. Add one to adjust part of the photo.</p>}
        {masks.length > 0 && (
          <label className="flex items-center gap-2 text-dim">
            <input type="checkbox" checked={overlay} onChange={(e) => setOverlay(e.target.checked)} />
            Show the selected mask in red
          </label>
        )}

        {selected && <MaskEditor mask={selected} />}
      </div>
    </Section>
  );
}

function MaskEditor({ mask }: { mask: Mask }) {
  const componentId = useMaskEdit((s) => s.componentId);
  const select = useMaskEdit((s) => s.select);
  const [adding, setAdding] = useState<ComponentType>("brush");
  const [mode, setMode] = useState<ComponentMode>("add");
  const component = mask.components.find((c) => c.id === componentId) ?? null;

  return (
    <div className="space-y-2 rounded border border-line p-2" data-testid="mask-editor">
      <input
        className="input w-full"
        aria-label="Mask name"
        defaultValue={mask.name}
        // A new key resets the field when the name changes elsewhere (undo, history).
        key={`${mask.id}:${mask.name}`}
        onBlur={(e) => {
          const name = e.target.value.trim();
          if (name && name !== mask.name) void commitMasks(updateMask(mask.id, (m) => ({ ...m, name })), "Rename mask");
        }}
      />
      <ol className="space-y-0.5" aria-label="Mask parts">
        {mask.components.map((c, i) => (
          <li key={c.id} className={`flex items-center gap-1 rounded px-1 ${c.id === componentId ? "bg-panel-3" : "hover:bg-panel-2"}`}>
            <button type="button" className="min-w-0 flex-1 truncate py-1 text-left" aria-pressed={c.id === componentId} onClick={() => select(mask.id, c.id === componentId ? null : c.id)}>
              {i === 0 ? "" : `${MODE_LABELS[c.mode]}: `}
              {partLabel(c)}
              {c.invert ? " (inverted)" : ""}
            </button>
            <IconButton icon="close" size={12} label={`Remove ${partLabel(c)}`} onClick={() => void removeComponent(mask.id, c.id)} />
          </li>
        ))}
      </ol>
      <p className="text-[11px] text-dim">Add a part to this mask</p>
      <div className="flex flex-wrap gap-1">
        <select className="input" aria-label="Combine mode" value={mode} onChange={(e) => setMode(e.target.value as ComponentMode)}>
          {(Object.keys(MODE_LABELS) as ComponentMode[]).map((m) => (
            <option key={m} value={m}>
              {MODE_LABELS[m]}
            </option>
          ))}
        </select>
        <select className="input min-w-0 flex-1" aria-label="Part type" value={adding} onChange={(e) => setAdding(e.target.value as ComponentType)}>
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {COMPONENT_LABELS[t]}
            </option>
          ))}
        </select>
        <Button icon="plus" onClick={() => void addComponent(mask.id, adding, mode)}>
          Add
        </Button>
      </div>

      {component && <ComponentEditor mask={mask} component={component} first={mask.components[0]?.id === component.id} />}

      <div className="flex items-center gap-3 text-dim">
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={mask.invert}
            onChange={(e) => void commitMasks(updateMask(mask.id, (m) => ({ ...m, invert: e.target.checked })), "Invert mask")}
          />
          Invert mask
        </label>
      </div>
      <MaskSlider
        label="Amount"
        value={mask.opacity}
        min={0}
        max={100}
        defaultValue={100}
        unit=" %"
        apply={(v) => updateMask(mask.id, (m) => ({ ...m, opacity: v }))}
        historyLabel="Mask amount"
      />
      <div className="space-y-1 border-t border-line pt-2" aria-label="Mask adjustments">
        {LOCAL_SLIDERS.map(({ key, label, min, max, step }) => (
          <MaskSlider
            key={key}
            label={label}
            value={mask.adjust[key]}
            min={min}
            max={max}
            step={step}
            track={key === "temperature" ? TRACKS.temperature : key === "tint" ? TRACKS.tint : key === "saturation" ? TRACKS.saturation : undefined}
            apply={(v) => updateMask(mask.id, (m) => ({ ...m, adjust: { ...m.adjust, [key]: v } }))}
            historyLabel={`Mask ${label.toLowerCase()}`}
          />
        ))}
      </div>
    </div>
  );
}

function ComponentEditor({ mask, component: c, first }: { mask: Mask; component: MaskComponent; first: boolean }) {
  const brush = useMaskEdit((s) => s.brush);
  const setBrush = useMaskEdit((s) => s.setBrush);
  const picking = useMaskEdit((s) => s.picking);
  const brushLimit = useMaskEdit((s) => s.brushLimit);
  const setPicking = useMaskEdit((s) => s.setPicking);
  const set = (patch: Partial<MaskComponent>, label: string) =>
    void commitMasks(updateComponent(mask.id, c.id, (x) => ({ ...x, ...patch }) as MaskComponent), label);
  const slider = (label: string, key: string, value: number, min = 0, max = 100, unit = "") => (
    <MaskSlider
      label={label}
      value={value}
      min={min}
      max={max}
      unit={unit}
      defaultValue={value}
      apply={(v) => updateComponent(mask.id, c.id, (x) => ({ ...x, [key]: v }) as MaskComponent)}
      historyLabel={`Mask ${label.toLowerCase()}`}
    />
  );

  return (
    <div className="space-y-2 rounded bg-panel-2 p-2" data-testid="mask-component-editor">
      <p className="text-faint">{HOW_TO[c.type]}</p>
      <div className="flex flex-wrap items-center gap-2 text-dim">
        {!first && (
          <select className="input" aria-label="Part mode" value={c.mode} onChange={(e) => set({ mode: e.target.value as ComponentMode }, "Mask: combine mode")}>
            {(Object.keys(MODE_LABELS) as ComponentMode[]).map((m) => (
              <option key={m} value={m}>
                {MODE_LABELS[m]}
              </option>
            ))}
          </select>
        )}
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={c.invert} onChange={(e) => set({ invert: e.target.checked }, "Mask: invert part")} />
          Invert part
        </label>
      </div>
      {c.type === "ai" && (
        <label className="flex items-center gap-2 text-dim">
          Select
          <select
            className="input flex-1"
            aria-label="AI selection"
            value={c.target}
            onChange={(e) => set({ target: e.target.value as AiTarget }, "Mask: AI selection")}
          >
            {AI_TARGETS.map((t) => (
              <option key={t} value={t}>
                {AI_TARGET_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
      )}
      {c.type === "radial" && slider("Feather", "feather", c.feather)}
      {c.type === "luminance" && (
        <>
          {slider("Range low", "low", c.low)}
          {slider("Range high", "high", c.high)}
          {slider("Smoothness", "smoothness", c.smoothness)}
        </>
      )}
      {c.type === "color" && (
        <>
          <div className="flex items-center gap-2">
            <span
              className="h-5 w-5 rounded border border-line"
              aria-label="Sampled colour"
              role="img"
              style={{ background: `rgb(${c.sample.map((v) => Math.round(v * 255)).join(",")})` }}
            />
            <Button variant={picking ? "primary" : "default"} onClick={() => setPicking(!picking)} data-testid="pick-colour">
              {picking ? "Click the photo…" : "Pick colour"}
            </Button>
          </div>
          {slider("Range", "range", c.range)}
        </>
      )}
      {c.type === "brush" && (
        <>
          <Segmented
            label="Brush mode"
            options={[
              { value: "paint", label: "Paint" },
              { value: "erase", label: "Erase" },
            ]}
            value={brush.erase ? "erase" : "paint"}
            onChange={(v) => setBrush({ erase: v === "erase" })}
          />
          <Slider label="Size" value={Math.round(brush.size * 1000) / 10} min={0.5} max={30} step={0.5} unit=" %" onChange={(v) => setBrush({ size: v / 100 })} onCommit={(v) => setBrush({ size: v / 100 })} />
          <Slider label="Feather" value={Math.round(brush.feather * 100)} min={0} max={100} onChange={(v) => setBrush({ feather: v / 100 })} onCommit={(v) => setBrush({ feather: v / 100 })} />
          <Slider label="Flow" value={Math.round(brush.flow * 100)} min={1} max={100} onChange={(v) => setBrush({ flow: v / 100 })} onCommit={(v) => setBrush({ flow: v / 100 })} />
          <Slider label="Density" value={Math.round(brush.density * 100)} min={1} max={100} onChange={(v) => setBrush({ density: v / 100 })} onCommit={(v) => setBrush({ density: v / 100 })} />
          <p className="text-faint">{c.strokes.length} stroke{c.strokes.length === 1 ? "" : "s"}</p>
          {brushLimit && (
            <p className="text-danger" role="alert">
              This photo has reached the brush limit. Undo strokes or delete a brush part to paint more.
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** Slider bound to a value inside the mask list: live while dragging, one history step on release. */
function MaskSlider({
  label,
  value,
  min,
  max,
  step = 1,
  defaultValue = 0,
  unit,
  track,
  apply,
  historyLabel,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  unit?: string;
  track?: string;
  apply(value: number): Mask[];
  historyLabel: string;
}) {
  return (
    <Slider
      label={label}
      value={value}
      min={min}
      max={max}
      step={step}
      defaultValue={defaultValue}
      unit={unit}
      track={track}
      onChange={(v) => changeMasks(apply(v))}
      onCommit={(v) => void commitMasks(apply(v), historyLabel)}
    />
  );
}
