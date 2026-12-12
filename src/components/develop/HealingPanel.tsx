"use client";

import { hasSource, SPOT_LABELS, type SpotKind } from "@/modules/develop/retouch";
import { useDevelop } from "@/state/developStore";
import {
  changeSpots,
  clearSpots,
  commitSpots,
  findNewSource,
  maxRadiusFor,
  removeSpot,
  updateSpot,
  useRetouchEdit,
} from "@/state/retouchEditStore";
import { Button } from "../ui/Button";
import { Section } from "../ui/Section";
import { Segmented } from "../ui/Segmented";
import { Slider } from "../ui/Slider";

const HOW_TO: Record<SpotKind, string> = {
  heal: "Click a blemish on the photo. Its texture is replaced from a nearby area, blended into the surrounding tone.",
  clone: "Click on the photo to copy a nearby area over that spot unchanged.",
  remove: "Click on a blemish or small object. The spot is filled with texture that continues its surroundings (no source area).",
  redEye: "Click on each red pupil.",
};

/**
 * Spot removal: heal and clone spots with an automatically chosen source (drag the dashed
 * circle to choose another), content-aware remove spots, and red-eye correction.
 */
export function HealingSection() {
  const spots = useDevelop((s) => s.settings?.retouch ?? []);
  const active = useRetouchEdit((s) => s.active);
  const setActive = useRetouchEdit((s) => s.setActive);
  const tool = useRetouchEdit((s) => s.tool);
  const setTool = useRetouchEdit((s) => s.setTool);
  const selectedId = useRetouchEdit((s) => s.selectedId);
  const selected = spots.find((s) => s.id === selectedId) ?? null;
  const limit = useRetouchEdit((s) => s.limit);

  /** Slider for the selected spot (live while dragging, one history step on release), else for new spots. */
  const slider = (label: string, key: "radius" | "feather" | "opacity" | "darken", min: number, max: number, scale = 1, unit = "") => {
    const value = selected ? selected[key] : key === "darken" ? 50 : tool[key];
    return (
      <Slider
        label={label}
        value={Math.round(value * scale * 10) / 10}
        min={min}
        max={max}
        step={scale === 1 ? 1 : 0.1}
        unit={unit}
        defaultValue={key === "radius" ? 2 : key === "feather" ? 30 : key === "opacity" ? 100 : 50}
        onChange={(v) => {
          if (selected) changeSpots(updateSpot(selected.id, { [key]: v / scale }));
          else if (key !== "darken") setTool({ [key]: v / scale });
        }}
        onCommit={(v) => {
          if (selected) void commitSpots(updateSpot(selected.id, { [key]: v / scale }), `Spot removal: ${label.toLowerCase()}`);
          else if (key !== "darken") setTool({ [key]: v / scale });
        }}
      />
    );
  };

  return (
    <Section title="Healing" id="healing" testId="healing-section">
      <div className="space-y-2 text-xs">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} data-testid="spot-tool" />
          Spot removal tool
        </label>
        <Segmented
          label="Spot type"
          options={(Object.keys(SPOT_LABELS) as SpotKind[]).map((k) => ({ value: k, label: SPOT_LABELS[k] }))}
          value={selected?.kind ?? tool.kind}
          onChange={(v) => {
            const kind = v as SpotKind;
            setTool({ kind });
            if (!active) setActive(true);
            else if (selected && selected.kind !== kind) useRetouchEdit.getState().select(null);
          }}
        />
        {active && <p className="text-faint">{HOW_TO[tool.kind]} Drag a circle to move it; Delete removes the selected spot.</p>}

        <p className="text-dim" data-testid="spot-summary">
          {selected ? `Selected: ${SPOT_LABELS[selected.kind]}` : "New spots"} · {spots.length} spot{spots.length === 1 ? "" : "s"} on this photo
        </p>
        {slider("Size", "radius", 0.2, selected ? Math.max(0.2, Math.min(25, Math.floor(maxRadiusFor(selected) * 1000) / 10)) : 25, 100, " %")}
        {slider("Feather", "feather", 0, 100)}
        {slider("Opacity", "opacity", 0, 100)}
        {selected?.kind === "redEye" && slider("Darken", "darken", 0, 100)}

        {limit && (
          <p className="text-danger" role="alert">
            This photo has reached the spot limit. Delete spots or make them smaller to add more (remove spots take more of the limit: at most 40 fit).
          </p>
        )}
        <div className="flex flex-wrap gap-1">
          {selected && hasSource(selected.kind) && (
            <Button onClick={() => void findNewSource(selected.id)} data-testid="new-source">
              New source
            </Button>
          )}
          {selected && (
            <Button icon="trash" onClick={() => void removeSpot(selected.id)}>
              Delete spot
            </Button>
          )}
          {spots.length > 0 && (
            <Button onClick={() => void clearSpots()} data-testid="clear-spots">
              Clear all
            </Button>
          )}
        </div>
      </div>
    </Section>
  );
}
