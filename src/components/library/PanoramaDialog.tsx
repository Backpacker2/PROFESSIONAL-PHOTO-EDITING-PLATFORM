"use client";

import { useMemo, useRef, useState } from "react";
import type { Projection } from "@/modules/panorama/stitch";
import { useCatalog } from "@/state/catalogStore";
import { PANORAMA_FRAME_SIZE, mergeToPanorama, panoramaSelectionProblem } from "@/state/panoramaMerge";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

const PROJECTIONS: Array<{ value: Projection; label: string }> = [
  { value: "cylindrical", label: "Cylindrical (wide, horizontal sweeps)" },
  { value: "perspective", label: "Perspective (straight lines stay straight)" },
];

/**
 * Merge to panorama: stitches overlapping photos into one wide photo (a floating-point TIFF added
 * to the catalog, editable like any photo).
 */
export function PanoramaDialog({ photoIds, onClose }: { photoIds: string[]; onClose(): void }) {
  const allPhotos = useCatalog((s) => s.photos);
  const photos = useMemo(() => {
    const byId = new Map(allPhotos.map((p) => [p.id, p]));
    return photoIds.map((id) => byId.get(id)).filter((p) => p !== undefined);
  }, [allPhotos, photoIds]);
  const [projection, setProjection] = useState<Projection>("cylindrical");
  const [autoCrop, setAutoCrop] = useState(true);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leftOut, setLeftOut] = useState<string[] | null>(null);
  const problem = panoramaSelectionProblem(photos.length);
  const running = useRef<AbortController | null>(null);

  const merge = async () => {
    setError(null);
    setStep("Starting…");
    const controller = new AbortController();
    running.current = controller;
    try {
      const outcome = await mergeToPanorama(photos, { projection, autoCrop }, setStep, controller.signal);
      if (outcome.leftOut.length === 0) onClose();
      else {
        // Keep the dialog open so the user sees which photos are not in the panorama.
        setLeftOut(outcome.leftOut);
        setStep(null);
      }
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
      setStep(null);
    } finally {
      running.current = null;
    }
  };
  /** Closes the dialog, stopping a merge that is running. */
  const cancel = () => {
    running.current?.abort(new DOMException("The panorama merge was cancelled.", "AbortError"));
    onClose();
  };

  if (leftOut) {
    return (
      <Dialog
        title="Panorama added"
        onClose={onClose}
        footer={
          <Button variant="primary" onClick={onClose} data-testid="panorama-done">
            Done
          </Button>
        }
      >
        <p className="text-xs" data-testid="panorama-left-out">
          The panorama was added, but {leftOut.join(", ")} did not overlap the other photos enough and {leftOut.length === 1 ? "was" : "were"}{" "}
          left out.
        </p>
      </Dialog>
    );
  }

  return (
    <Dialog
      title="Merge to panorama"
      onClose={cancel}
      footer={
        <>
          <Button onClick={cancel}>Cancel</Button>
          <Button variant="primary" disabled={!!step || !!problem} onClick={() => void merge()} data-testid="panorama-merge">
            Merge
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-xs">
        <p className="text-dim">
          {photos.length} photo{photos.length === 1 ? "" : "s"}: {photos.map((p) => p.fileName).join(", ")}
        </p>
        <label className="block space-y-1">
          <span className="text-dim">Projection</span>
          <select
            className="input w-full"
            value={projection}
            onChange={(e) => setProjection(e.target.value as Projection)}
            aria-label="Projection"
            disabled={!!step}
          >
            {PROJECTIONS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={autoCrop} onChange={(e) => setAutoCrop(e.target.checked)} disabled={!!step} />
          Auto crop (cut away the empty edges)
        </label>
        <p className="text-faint">
          Photos are matched from their pixels, in any order. They should overlap by about a third and be shot from one spot with the
          same camera and zoom setting, turning the camera. Differences in brightness between frames are evened out. Each frame is
          used at up to {PANORAMA_FRAME_SIZE} px on the long side (less with many frames). The result is a new 16-bit floating-point
          TIFF next to the first photo; RAW frames give a panorama that develops like a RAW file.
        </p>
        {problem && <p className="text-danger">{problem}</p>}
        {step && (
          <p className="text-dim" role="status" data-testid="panorama-progress">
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
