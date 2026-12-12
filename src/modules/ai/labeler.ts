import type { Photo } from "@/modules/catalog/types";
import { labelsFrom, LABELS_VERSION } from "./labels";
import type { LabelResponse } from "./labelTypes";

/**
 * Labels the catalog's photos for search in the background, one at a time, from their stored
 * thumbnails. Photos are labelled once (again when LABELS_VERSION changes). When the models
 * cannot be used, labelling stops with the reason until the page is loaded again.
 */

export interface LabelerDeps {
  /** The catalog's photos right now. */
  photos(): readonly Photo[];
  /** The image to label (the stored thumbnail), or null when there is none yet. */
  image(photo: Photo): Promise<ImageBitmap | null>;
  label(image: ImageBitmap): Promise<LabelResponse>;
  save(photoId: string, labels: string[]): Promise<void>;
  /** Progress: photos still to label, and why labelling stopped (null while all is well). */
  status(remaining: number, error: string | null): void;
}

/** Whether a photo still needs (new) labels. */
export function needsLabels(photo: Photo): boolean {
  return !photo.deletedAt && photo.aiLabelsVersion !== LABELS_VERSION;
}

export class Labeler {
  private running = false;
  private again = false;
  private error: string | null = null;
  /**
   * Photos handled in this run (and the passes it was extended by): labelled, or without a
   * thumbnail yet (tried again in a later run). Each photo is tried once per run, even if saving
   * does not show up in `photos()`.
   */
  private handled = new Set<string>();

  constructor(private readonly deps: LabelerDeps) {}

  /** Labels every photo that needs it. Calls while a run is going on extend that run. */
  async run(): Promise<void> {
    if (this.error) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    this.handled.clear();
    try {
      do {
        this.again = false;
        for (;;) {
          const pending = this.deps.photos().filter((p) => needsLabels(p) && !this.handled.has(p.id));
          this.deps.status(pending.length, null);
          const photo = pending[0];
          if (!photo) break;
          this.handled.add(photo.id);
          const image = await this.deps.image(photo).catch(() => null);
          if (!image) continue;
          try {
            const reply = await this.deps.label(image);
            if (!reply.ok) throw new Error(reply.error);
            await this.deps.save(photo.id, labelsFrom(reply.detections, reply.classes));
          } catch (e) {
            this.error = (e as Error).message || String(e);
            this.deps.status(pending.length, this.error);
            return;
          }
        }
      } while (this.again);
    } finally {
      this.running = false;
    }
  }
}
