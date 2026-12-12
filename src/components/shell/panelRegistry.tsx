"use client";

import type { ReactNode } from "react";
import type { PanelId } from "@/modules/workspace/workspaces";
import { useCatalog } from "@/state/catalogStore";
import { useDevelop } from "@/state/developStore";
import { useView } from "@/state/viewStore";
import {
  BasicSection,
  CalibrationSection,
  ColorGradingSection,
  ColorMixerSection,
  CropSection,
  DetailSection,
  EffectsSection,
  GeometrySection,
  HistogramSection,
  NoPhotoToEdit,
  OpticsSection,
  ToneCurveSection,
} from "../develop/DevelopPanel";
import { BackgroundSection } from "../develop/BackgroundPanel";
import { SuggestionsSection } from "../develop/SuggestionsPanel";
import { CreativeSection } from "../develop/CreativePanel";
import { CopyPasteSettings, HistoryPanel } from "../develop/HistoryPanel";
import { HealingSection } from "../develop/HealingPanel";
import { MaskingSection } from "../develop/MaskPanel";
import { InfoPanel } from "../library/InfoPanel";
import { SourcesPanel } from "../library/SourcesPanel";
import { PresetPanel } from "../presets/PresetPanel";

function ActiveInfoPanel() {
  const activeId = useView((s) => s.activeId);
  const selection = useView((s) => s.selection);
  // From the whole catalog: the active photo may be hidden by a filter but is still shown.
  const active = useCatalog((s) => s.photos.find((p) => p.id === activeId));
  return <InfoPanel photo={active} selection={selection} />;
}

/** Adjustment sections need the open photo's settings. */
const ADJUSTMENTS: Partial<Record<PanelId, () => ReactNode>> = {
  histogram: HistogramSection,
  suggestions: SuggestionsSection,
  basic: BasicSection,
  toneCurve: ToneCurveSection,
  colorMixer: ColorMixerSection,
  colorGrading: ColorGradingSection,
  detail: DetailSection,
  effects: EffectsSection,
  creative: CreativeSection,
  background: BackgroundSection,
  optics: OpticsSection,
  geometry: GeometrySection,
  crop: CropSection,
  masking: MaskingSection,
  healing: HealingSection,
  calibration: CalibrationSection,
};

const OTHERS: Partial<Record<PanelId, () => ReactNode>> = {
  sources: SourcesPanel,
  info: ActiveInfoPanel,
  presets: PresetPanel,
  history: HistoryPanel,
  copyPaste: CopyPasteSettings,
};

/** Renders the panels of one column in order. */
export function PanelColumn({ panels }: { panels: PanelId[] }) {
  const ready = useDevelop((s) => s.settings !== null);
  const firstAdjustment = panels.findIndex((id) => ADJUSTMENTS[id]);
  return (
    <>
      {panels.map((id, index) => {
        const Adjustment = ADJUSTMENTS[id];
        if (Adjustment) {
          if (ready) return <Adjustment key={id} />;
          return index === firstAdjustment ? <NoPhotoToEdit key={id} /> : null;
        }
        const Other = OTHERS[id]!;
        return <Other key={id} />;
      })}
    </>
  );
}
