import type { ScoredLabel } from "./labels";

/** Message to the label worker: the photo to label (it takes ownership of the bitmap). */
export interface LabelRequest {
  image: ImageBitmap;
}

/** Everything the detector found (one class per object) and the classifier's top classes. */
export type LabelResponse = { ok: true; detections: ScoredLabel[]; classes: ScoredLabel[] } | { ok: false; error: string };
