"use client";

import { Section } from "../ui/Section";
import { SettingSlider } from "./SettingSlider";

/** Full hue circle (0–360°) as a slider track. */
const HUE_CIRCLE = "linear-gradient(90deg, #e03a3a, #e8c73a 17%, #3fae4c 33%, #35b8c8 50%, #3d6fd8 67%, #c447b8 83%, #e03a3a)";

function Sub({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="pt-2">
      <h4 className="pb-1 text-[10px] font-semibold uppercase tracking-wider text-faint">{title}</h4>
      {children}
    </div>
  );
}

/**
 * Creative Studio looks: light that spreads (glow, halation, soft focus), light added by position
 * (light leak, flare), two-colour toning (duotone) and a tilt-shift blur. See pipeline/creative.ts.
 */
export function CreativeSection() {
  return (
    <Section title="Creative" id="creative" testId="creative-section">
      <Sub title="Glow">
        <SettingSlider path="creative.glow.amount" label="Glow amount" />
        <SettingSlider path="creative.glow.threshold" label="Glow threshold" />
        <SettingSlider path="creative.glow.size" label="Glow size" />
      </Sub>
      <Sub title="Halation">
        <SettingSlider path="creative.halation.amount" label="Halation amount" />
        <SettingSlider path="creative.halation.size" label="Halation size" />
      </Sub>
      <Sub title="Soft focus">
        <SettingSlider path="creative.softFocus.amount" label="Soft focus amount" />
        <SettingSlider path="creative.softFocus.size" label="Soft focus size" />
      </Sub>
      <Sub title="Light leak">
        <SettingSlider path="creative.lightLeak.amount" label="Light leak amount" />
        <SettingSlider path="creative.lightLeak.hue" label="Light leak hue" track={HUE_CIRCLE} unit="°" />
        <SettingSlider path="creative.lightLeak.angle" label="Light leak from" unit="°" />
      </Sub>
      <Sub title="Lens flare">
        <SettingSlider path="creative.flare.amount" label="Flare amount" />
        <SettingSlider path="creative.flare.x" label="Flare position X" unit=" %" />
        <SettingSlider path="creative.flare.y" label="Flare position Y" unit=" %" />
      </Sub>
      <Sub title="Duotone">
        <SettingSlider path="creative.duotone.amount" label="Duotone amount" />
        <SettingSlider path="creative.duotone.shadowHue" label="Duotone shadows hue" track={HUE_CIRCLE} unit="°" />
        <SettingSlider path="creative.duotone.highlightHue" label="Duotone highlights hue" track={HUE_CIRCLE} unit="°" />
      </Sub>
      <Sub title="Tilt-shift">
        <SettingSlider path="creative.tiltShift.amount" label="Tilt-shift blur" />
        <SettingSlider path="creative.tiltShift.position" label="Tilt-shift focus position" unit=" %" />
        <SettingSlider path="creative.tiltShift.angle" label="Tilt-shift angle" unit="°" />
        <SettingSlider path="creative.tiltShift.width" label="Tilt-shift focus width" />
      </Sub>
    </Section>
  );
}
