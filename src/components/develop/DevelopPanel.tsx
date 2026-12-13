"use client";

import { useRef, useState } from "react";
import { CROP_ASPECTS, cropToAspect, RANGES, straightenCrop } from "@/modules/develop";
import { PROFILES } from "@/modules/develop";
import { COLOR_BANDS, cloneSettings, type ColorBand, type CropAspect, type DevelopSettings, type WhiteBalanceMode } from "@/modules/develop";
import { useDevelop } from "@/state/developStore";
import { useCropEdit } from "@/state/cropEditStore";
import { Button } from "../ui/Button";
import { Section } from "../ui/Section";
import { Segmented } from "../ui/Segmented";
import { Slider } from "../ui/Slider";
import { ColorWheel } from "./ColorWheel";
import { Histogram } from "./Histogram";
import { HealingSection } from "./HealingPanel";
import { MaskingSection } from "./MaskPanel";
import { PointColorPanel } from "./PointColorPanel";
import { BackgroundSection } from "./BackgroundPanel";
import { SuggestionsSection } from "./SuggestionsPanel";
import { CreativeSection } from "./CreativePanel";
import { SettingSlider, TRACKS } from "./SettingSlider";
import { ToneCurveEditor } from "./ToneCurveEditor";

/** All develop sections, top to bottom (the mobile Adjust sheet). */
export function DevelopPanel() {
  const ready = useDevelop((s) => s.settings !== null);
  if (!ready) return <NoPhotoToEdit />;
  return (
    <div data-testid="develop-panel">
      <HistogramSection />
      <SuggestionsSection />
      <BasicSection />
      <ToneCurveSection />
      <ColorMixerSection />
      <ColorGradingSection />
      <DetailSection />
      <EffectsSection />
      <CreativeSection />
      <BackgroundSection />
      <OpticsSection />
      <GeometrySection />
      <CropSection />
      <MaskingSection />
      <HealingSection />
      <CalibrationSection />
    </div>
  );
}

export function NoPhotoToEdit() {
  return <p className="p-4 text-xs text-dim">Select a photo to edit.</p>;
}

export function HistogramSection() {
  const histogram = useDevelop((s) => s.histogram);
  return (
    <Section title="Histogram" id="histogram">
      <Histogram data={histogram} />
    </Section>
  );
}

function Sub({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="pt-2">
      <h4 className="pb-1 text-[10px] font-semibold uppercase tracking-wider text-faint">{title}</h4>
      {children}
    </div>
  );
}

export function BasicSection() {
  const settings = useDevelop((s) => s.settings!);
  const apply = useDevelop((s) => s.apply);
  const autoTone = useDevelop((s) => s.autoTone);
  const hasAnalysis = useDevelop((s) => s.analysis !== null);

  const setProfile = (profile: string) => {
    const next = cloneSettings(settings);
    next.profile = profile;
    void apply(next, "Profile");
  };
  const setWbMode = (mode: WhiteBalanceMode) => {
    const next = cloneSettings(settings);
    next.whiteBalance.mode = mode;
    if (mode !== "custom") {
      next.whiteBalance.temperature = 0;
      next.whiteBalance.tint = 0;
    }
    void apply(next, "White balance");
  };

  return (
    <Section title="Basic" id="basic" testId="section-basic">
      <Sub title="Profile">
        <select className="input" value={settings.profile} onChange={(e) => setProfile(e.target.value)} aria-label="Profile">
          {PROFILES.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {p.kind === "creative" ? " (creative)" : ""}
            </option>
          ))}
        </select>
        <SettingSlider path="profileAmount" label="Amount" />
      </Sub>
      <Sub title="White balance">
        <select className="input" value={settings.whiteBalance.mode} onChange={(e) => setWbMode(e.target.value as WhiteBalanceMode)} aria-label="White balance mode">
          <option value="asShot">As Shot</option>
          <option value="auto" disabled={!hasAnalysis}>
            Auto
          </option>
          <option value="custom">Custom</option>
        </select>
        <SettingSlider path="whiteBalance.temperature" label="Temperature" track={TRACKS.temperature} />
        <SettingSlider path="whiteBalance.tint" label="Tint" track={TRACKS.tint} />
      </Sub>
      <Sub title="Light">
        <div className="flex justify-end pb-1">
          <Button onClick={() => void autoTone()} disabled={!hasAnalysis} icon="wand" title="Set exposure and tone from this photo">
            Auto
          </Button>
        </div>
        <SettingSlider path="light.exposure" label="Exposure" track={TRACKS.exposure} />
        <SettingSlider path="light.contrast" label="Contrast" />
        <SettingSlider path="light.highlights" label="Highlights" />
        <SettingSlider path="light.shadows" label="Shadows" />
        <SettingSlider path="light.whites" label="Whites" />
        <SettingSlider path="light.blacks" label="Blacks" />
      </Sub>
      <Sub title="Presence">
        <SettingSlider path="effects.texture" label="Texture" />
        <SettingSlider path="effects.clarity" label="Clarity" />
        <SettingSlider path="effects.dehaze" label="Dehaze" />
        <SettingSlider path="color.vibrance" label="Vibrance" track={TRACKS.saturation} />
        <SettingSlider path="color.saturation" label="Saturation" track={TRACKS.saturation} />
      </Sub>
    </Section>
  );
}

export function ToneCurveSection() {
  return (
    <Section title="Tone Curve" id="toneCurve">
      <ToneCurveEditor />
      <Sub title="Regions">
        <SettingSlider path="toneCurve.highlights" label="Highlights" />
        <SettingSlider path="toneCurve.lights" label="Lights" />
        <SettingSlider path="toneCurve.darks" label="Darks" />
        <SettingSlider path="toneCurve.shadows" label="Shadows" />
      </Sub>
      <Sub title="Splits">
        <SettingSlider path="toneCurve.shadowSplit" label="Shadow split" />
        <SettingSlider path="toneCurve.midtoneSplit" label="Midtone split" />
        <SettingSlider path="toneCurve.highlightSplit" label="Highlight split" />
      </Sub>
    </Section>
  );
}

const BAND_LABEL = (b: ColorBand) => b.charAt(0).toUpperCase() + b.slice(1);

export function ColorMixerSection() {
  const [mode, setMode] = useState<"hue" | "saturation" | "luminance">("hue");
  const bw = useDevelop((s) => s.settings!.blackAndWhite.enabled);
  const settings = useDevelop((s) => s.settings!);
  const apply = useDevelop((s) => s.apply);
  const setBw = (enabled: boolean) => {
    const next = cloneSettings(settings);
    next.blackAndWhite.enabled = enabled;
    void apply(next, enabled ? "Black & white" : "Color");
  };
  return (
    <Section title="Color Mixer" id="colorMixer">
      <div className="flex items-center justify-between pb-2">
        <Segmented
          label="Treatment"
          options={[
            { value: "color", label: "Color" },
            { value: "bw", label: "B&W" },
          ]}
          value={bw ? "bw" : "color"}
          onChange={(v) => setBw(v === "bw")}
        />
        {!bw && (
          <Segmented
            label="Adjust"
            options={[
              { value: "hue", label: "Hue" },
              { value: "saturation", label: "Sat" },
              { value: "luminance", label: "Lum" },
            ]}
            value={mode}
            onChange={setMode}
          />
        )}
      </div>
      {bw
        ? COLOR_BANDS.map((band) => <SettingSlider key={band} path={`blackAndWhite.mix.${band}`} label={BAND_LABEL(band)} track={TRACKS.hue(band)} />)
        : COLOR_BANDS.map((band) => (
            <SettingSlider
              key={`${mode}-${band}`}
              path={`colorMixer.${band}.${mode}`}
              label={BAND_LABEL(band)}
              track={mode === "hue" ? TRACKS.hue(band) : undefined}
            />
          ))}
      {!bw && <PointColorPanel />}
    </Section>
  );
}

export function ColorGradingSection() {
  const [wheel, setWheel] = useState<"shadows" | "midtones" | "highlights" | "global">("midtones");
  const grade = useDevelop((s) => s.settings!.colorGrading[wheel]);
  const change = useDevelop((s) => s.change);
  const commit = useDevelop((s) => s.commit);
  return (
    <Section title="Color Grading" id="colorGrading">
      <Segmented
        label="Grading range"
        options={[
          { value: "shadows", label: "Shadows" },
          { value: "midtones", label: "Midtones" },
          { value: "highlights", label: "Highlights" },
          { value: "global", label: "Global" },
        ]}
        value={wheel}
        onChange={setWheel}
      />
      <div className="py-3">
        <ColorWheel
          label={`${wheel} colour`}
          hue={grade.hue}
          saturation={grade.saturation}
          onChange={(h, s) => {
            change(`colorGrading.${wheel}.hue`, h);
            change(`colorGrading.${wheel}.saturation`, s);
          }}
          onCommit={() => void commit(`Color grading ${wheel}`)}
        />
      </div>
      <SettingSlider path={`colorGrading.${wheel}.hue`} label="Hue" unit="°" />
      <SettingSlider path={`colorGrading.${wheel}.saturation`} label="Saturation" />
      <SettingSlider path={`colorGrading.${wheel}.luminance`} label="Luminance" />
      <Sub title="Mix">
        <SettingSlider path="colorGrading.blending" label="Blending" />
        <SettingSlider path="colorGrading.balance" label="Balance" />
      </Sub>
    </Section>
  );
}

export function DetailSection() {
  return (
    <Section title="Detail" id="detail">
      <Sub title="Sharpening">
        <SettingSlider path="detail.sharpening.amount" label="Amount" />
        <SettingSlider path="detail.sharpening.radius" label="Radius" />
        <SettingSlider path="detail.sharpening.detail" label="Detail" />
        <SettingSlider path="detail.sharpening.masking" label="Masking" />
      </Sub>
      <Sub title="Noise reduction">
        <SettingSlider path="detail.noiseReduction.luminance" label="Luminance" />
        <SettingSlider path="detail.noiseReduction.luminanceDetail" label="Detail" />
        <SettingSlider path="detail.noiseReduction.luminanceContrast" label="Contrast" />
        <SettingSlider path="detail.noiseReduction.color" label="Color" />
        <SettingSlider path="detail.noiseReduction.colorDetail" label="Color detail" />
        <SettingSlider path="detail.noiseReduction.colorSmoothness" label="Color smoothness" />
      </Sub>
    </Section>
  );
}

export function EffectsSection() {
  return (
    <Section title="Effects" id="effects">
      <Sub title="Post-crop vignetting">
        <SettingSlider path="effects.vignette.amount" label="Amount" />
        <SettingSlider path="effects.vignette.midpoint" label="Midpoint" />
        <SettingSlider path="effects.vignette.roundness" label="Roundness" />
        <SettingSlider path="effects.vignette.feather" label="Feather" />
        <SettingSlider path="effects.vignette.highlights" label="Highlights" />
      </Sub>
      <Sub title="Grain">
        <SettingSlider path="effects.grain.amount" label="Amount" />
        <SettingSlider path="effects.grain.size" label="Size" />
        <SettingSlider path="effects.grain.roughness" label="Roughness" />
      </Sub>
    </Section>
  );
}

export function OpticsSection() {
  const ca = useDevelop((s) => s.settings!.optics.chromaticAberration);
  const settings = useDevelop((s) => s.settings!);
  const apply = useDevelop((s) => s.apply);
  const hasAnalysis = useDevelop((s) => s.analysis !== null);
  return (
    <Section title="Optics" id="optics">
      <label className="flex items-center gap-2 py-1 text-xs">
        <input
          type="checkbox"
          checked={ca > 0}
          disabled={!hasAnalysis}
          onChange={(e) => {
            const next = cloneSettings(settings);
            next.optics.chromaticAberration = e.target.checked ? 100 : 0;
            void apply(next, e.target.checked ? "Remove chromatic aberration" : "Keep chromatic aberration");
          }}
        />
        Remove chromatic aberration (measured from this photo)
      </label>
      <SettingSlider path="optics.distortion" label="Distortion" />
      <SettingSlider path="optics.vignetting" label="Vignetting" />
      <Sub title="Manual fringe correction">
        <SettingSlider path="optics.caRedCyan" label="Red / Cyan" />
        <SettingSlider path="optics.caBlueYellow" label="Blue / Yellow" />
      </Sub>
    </Section>
  );
}

export function GeometrySection() {
  return (
    <Section title="Geometry" id="geometry">
      <SettingSlider path="geometry.vertical" label="Vertical" />
      <SettingSlider path="geometry.horizontal" label="Horizontal" />
      <SettingSlider path="geometry.rotate" label="Rotate" unit="°" />
      <SettingSlider path="geometry.aspect" label="Aspect" />
      <SettingSlider path="geometry.scale" label="Scale" />
      <SettingSlider path="geometry.offsetX" label="Offset X" />
      <SettingSlider path="geometry.offsetY" label="Offset Y" />
    </Section>
  );
}

export function CropSection() {
  const settings = useDevelop((s) => s.settings!);
  const source = useDevelop((s) => s.source);
  const apply = useDevelop((s) => s.apply);
  const cropTool = useCropEdit((s) => s.active);
  const setCropTool = useCropEdit((s) => s.setActive);
  const setAspect = (aspect: CropAspect) => {
    if (!source) return;
    const next = cloneSettings(settings);
    // Start from the full frame so changing the aspect never shrinks the crop step by step.
    const full = { ...settings.crop, left: 0, top: 0, right: 1, bottom: 1 };
    // A straightened crop then shrinks as far as needed to show no empty corners.
    next.crop = straightenCrop(cropToAspect(full, aspect, source.fullWidth, source.fullHeight), settings.crop.angle, source.fullWidth, source.fullHeight);
    void apply(next, `Crop ${aspect}`);
  };
  const resetCrop = () => {
    const next = cloneSettings(settings);
    next.crop = { left: 0, top: 0, right: 1, bottom: 1, angle: 0, aspect: "original" };
    void apply(next, "Reset crop");
  };
  return (
    <Section title="Crop & Straighten" id="crop">
      <div className="flex items-center gap-2 pb-1">
        <select className="input" value={settings.crop.aspect} onChange={(e) => setAspect(e.target.value as CropAspect)} aria-label="Crop aspect" disabled={!source}>
          {CROP_ASPECTS.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
        <Button onClick={resetCrop}>Reset</Button>
      </div>
      <Button
        variant={cropTool ? "primary" : "default"}
        icon="crop"
        className="mb-1 w-full"
        aria-pressed={cropTool}
        disabled={!source}
        onClick={() => setCropTool(!cropTool)}
        title="Drag the sides, corners or the whole crop on the photo (R). Enter or Escape finishes."
        data-testid="crop-tool"
      >
        {cropTool ? "Done cropping" : "Crop on photo"}
      </Button>
      <StraightenSlider />
      <Sub title="Edges">
        <SettingSlider path="crop.left" label="Left" />
        <SettingSlider path="crop.right" label="Right" />
        <SettingSlider path="crop.top" label="Top" />
        <SettingSlider path="crop.bottom" label="Bottom" />
      </Sub>
    </Section>
  );
}

/**
 * Straighten: the crop follows the angle, keeping its centre and shape and shrinking only as far
 * as needed to show no empty corners. It is fitted from the crop a run of straightening started
 * from, so turning back (in one drag or step by step with the keyboard) grows it again. Any other
 * change to the crop (edges, aspect, the crop tool, undo) starts a new run from that crop.
 */
type Crop = DevelopSettings["crop"];

function StraightenSlider() {
  const angle = useDevelop((s) => s.settings!.crop.angle);
  const source = useDevelop((s) => s.source);
  const range = RANGES["crop.angle"];
  /** The crop the current run started from, and the crop it last committed. */
  const run = useRef<{ photoId: string; base: Crop; last: Crop } | null>(null);
  const baseCrop = (): Crop => {
    const { doc, settings, photo } = useDevelop.getState();
    const committed = doc?.settings.crop ?? settings!.crop;
    const current = run.current;
    if (current && photo && current.photoId === photo.id && sameCrop(current.last, committed)) return current.base;
    return committed;
  };
  const cropFor = (degrees: number) => {
    const base = baseCrop();
    return source ? straightenCrop(base, degrees, source.fullWidth, source.fullHeight) : { ...base, angle: degrees };
  };
  return (
    <Slider
      label="Straighten"
      unit="°"
      value={angle}
      min={range.min}
      max={range.max}
      step={range.step}
      defaultValue={0}
      onChange={(v) => useDevelop.getState().change("crop", cropFor(v))}
      onCommit={(v) => {
        const base = baseCrop();
        const crop = cropFor(v);
        const photo = useDevelop.getState().photo;
        useDevelop.getState().change("crop", crop);
        run.current = photo ? { photoId: photo.id, base, last: crop } : null;
        void useDevelop.getState().commit("Straighten");
      }}
    />
  );
}

function sameCrop(a: Crop, b: Crop): boolean {
  return (Object.keys(a) as (keyof Crop)[]).every((k) => a[k] === b[k]) && Object.keys(a).length === Object.keys(b).length;
}

export function CalibrationSection() {
  return (
    <Section title="Calibration" id="calibration">
      <SettingSlider path="calibration.shadowTint" label="Shadows tint" track={TRACKS.tint} />
      {(["red", "green", "blue"] as const).map((c) => (
        <Sub key={c} title={`${c} primary`}>
          <SettingSlider path={`calibration.${c}Hue`} label="Hue" />
          <SettingSlider path={`calibration.${c}Saturation`} label="Saturation" />
        </Sub>
      ))}
    </Section>
  );
}
