import type { ScoredLabel } from "./labels";

/** Message to the label worker: the photo to label (it takes ownership of the bitmap). */
export interface LabelRequest {
  image: ImageBitmap;
}

/**
 * Everything the detector found (one class per object) and the classifier's top classes, or why
 * it failed; `fatal` when the models themselves cannot be used (no photo can be labelled).
 */
export type LabelResponse = { ok: true; detections: ScoredLabel[]; classes: ScoredLabel[] } | { ok: false; error: string; fatal?: boolean };
