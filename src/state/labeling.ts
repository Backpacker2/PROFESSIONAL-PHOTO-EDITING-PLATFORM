"use client";

import { create } from "zustand";
import { Labeler } from "@/modules/ai/labeler";
import { LABELS_VERSION } from "@/modules/ai/labels";
import type { LabelRequest, LabelResponse } from "@/modules/ai/labelTypes";
import { getPreviews } from "@/modules/catalog/repository";
import { WorkerChannel } from "@/lib/workerJob";
import { useCatalog } from "./catalogStore";
import { getDb } from "./db";

/** Progress of the background labelling of photos for search (shown in the library). */
export const useLabeling = create<{ remaining: number; error: string | null }>(() => ({ remaining: 0, error: null }));

/** A label request that takes longer (from when the worker receives it) is stopped. */
const LABEL_TIMEOUT_MS = 60_000;

const channel = new WorkerChannel<LabelRequest, LabelResponse>(
  () => new Worker(new URL("../modules/ai/label.worker.ts", import.meta.url), { type: "module" }),
  () => ({ ok: false, error: "Labelling photos needs web workers, which are not available here." }),
);

const labeler = new Labeler({
  photos: () => useCatalog.getState().photos,
  async image(photo) {
    const previews = await getPreviews(await getDb(), photo.id);
    return previews ? createImageBitmap(previews.thumbnail) : null;
  },
  label: (image) => channel.run({ image }, [image], undefined, LABEL_TIMEOUT_MS),
  save: (photoId, labels) => useCatalog.getState().update([photoId], () => ({ aiLabels: labels, aiLabelsVersion: LABELS_VERSION })),
  status: (remaining, error) => useLabeling.setState({ remaining, error }),
});

/** Labels the photos that need it, in the background (safe to call often). */
export function labelPhotos(): void {
  void labeler.run();
}
