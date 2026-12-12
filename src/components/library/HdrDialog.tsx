"use client";

import { useMemo, useRef, useState } from "react";
import type { DeghostAmount } from "@/modules/hdr/merge";
import { useCatalog } from "@/state/catalogStore";
import { HDR_MAX_SIZE, hdrSelectionProblem, mergeToHdr } from "@/state/hdrMerge";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

const DEGHOST: Array<{ value: DeghostAmount; label: string }> = [
  { value: "off", label: "Off" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

/**
 * Merge to HDR: combines bracketed exposures into one photo with the highlights and shadows of
 * all of them (a floating-point TIFF added to the catalog, editable like any photo).
 */
export function HdrDialog({ photoIds, onClose }: { photoIds: string[]; onClose(): void }) {
  const allPhotos = useCatalog((s) => s.photos);
  const photos = useMemo(() => {
    const byId = new Map(allPhotos.map((p) => [p.id, p]));
    return photoIds.map((id) => byId.get(id)).filter((p) => p !== undefined);
  }, [allPhotos, photoIds]);
  const [align, setAlign] = useState(true);
  const [deghost, setDeghost] = useState<DeghostAmount>("off");
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const problem = hdrSelectionProblem(photos.length);
  const running = useRef<AbortController | null>(null);

  const merge = async () => {
    setError(null);
    setStep("Starting…");
    const controller = new AbortController();
    running.current = controller;
    try {
      await mergeToHdr(photos, { align, deghost }, setStep, controller.signal);
      onClose();
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
      setStep(null);
    } finally {
      running.current = null;
    }
  };
  /** Closes the dialog, stopping a merge that is running. */
  const cancel = () => {
    running.current?.abort(new DOMException("The HDR merge was cancelled.", "AbortError"));
    onClose();
  };

  return (
    <Dialog
      title="Merge to HDR"
      onClose={cancel}
      footer={
        <>
          <Button onClick={cancel}>Cancel</Button>
          <Button variant="primary" disabled={!!step || !!problem} onClick={() => void merge()} data-testid="hdr-merge">
            Merge
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-xs">
        <p className="text-dim">
          {photos.length} exposure{photos.length === 1 ? "" : "s"}: {photos.map((p) => p.fileName).join(", ")}
        </p>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={align} onChange={(e) => setAlign(e.target.checked)} disabled={!!step} />
          Auto align (for hand-held brackets)
        </label>
        <label className="block space-y-1">
          <span className="text-dim">Deghost amount</span>
          <select
            className="input w-full"
            value={deghost}
            onChange={(e) => setDeghost(e.target.value as DeghostAmount)}
            aria-label="Deghost amount"
            disabled={!!step}
          >
            {DEGHOST.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
        <p className="text-faint">
          Exposures are matched from their pixels, so no metadata is needed. RAW files give the best result; JPEGs work, but their
          highlights are less accurate (the camera&apos;s tone curve is not undone). Deghosting keeps things that moved between shots
          from the middle exposure only. The result is a new 16-bit floating-point TIFF of up to {HDR_MAX_SIZE} px on the long side
          (less with many exposures), next to the first photo; recover its highlights and shadows in Develop.
        </p>
        {problem && <p className="text-danger">{problem}</p>}
        {step && (
          <p className="text-dim" role="status" data-testid="hdr-progress">
            {step}
          </p>
        )}
        {error && (
          <p className="text-danger" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
