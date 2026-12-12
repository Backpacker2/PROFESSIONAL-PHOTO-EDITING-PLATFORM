import type { Plane } from "@/modules/develop/pipeline/image";
import type { RgbaImage } from "./refine";
import type { AiSource, AiTarget } from "./targets";

/** Message to the AI worker: compute the planes of one source for one image. */
export interface SegmentRequest {
  source: AiSource;
  image: RgbaImage;
}

/** The worker's reply: one plane per target of the source, each the size of the image. */
export type SegmentResponse = { ok: true; planes: Partial<Record<AiTarget, Float32Array>> } | { ok: false; error: string };

/** A computed AI mask plane and the identity of its contents (renderer texture caches key on it). */
export interface AiPlane {
  plane: Plane;
  version: string;
}

/** The planes computed so far for one photo: null while a target is not computed yet. */
export type AiPlaneLookup = (target: AiTarget) => AiPlane | null;
