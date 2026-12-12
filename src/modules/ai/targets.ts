/**
 * What an AI mask component can select, and which on-device source computes it.
 *
 * - "people" targets come from MediaPipe's selfie multiclass model (hair, body skin, face skin,
 *   clothes, other). It was trained on photos where people are large in the frame (portraits,
 *   selfies); small figures in a wide shot are found poorly or not at all.
 * - "objects" targets come from DeepLab v3 (PASCAL VOC: people, animals, vehicles, furniture and a
 *   few other object classes). "Subject" is everything that is not background for that model.
 * - "sky" is not a model: a colour/smoothness heuristic connected to the top edge (see sky.ts).
 */

export type AiTarget = "subject" | "background" | "person" | "hair" | "skin" | "face" | "clothes" | "sky";
export type AiSource = "people" | "objects" | "sky";

export const AI_TARGETS: readonly AiTarget[] = ["subject", "background", "person", "hair", "skin", "face", "clothes", "sky"];

export const AI_TARGET_LABELS: Record<AiTarget, string> = {
  subject: "Subject",
  background: "Background",
  person: "People",
  hair: "Hair",
  skin: "Skin",
  face: "Face skin",
  clothes: "Clothes",
  sky: "Sky (estimated)",
};

export const AI_TARGET_SOURCE: Record<AiTarget, AiSource> = {
  subject: "objects",
  background: "objects",
  person: "people",
  hair: "people",
  skin: "people",
  face: "people",
  clothes: "people",
  sky: "sky",
};

/** The targets one source produces. */
export function targetsOf(source: AiSource): AiTarget[] {
  return AI_TARGETS.filter((t) => AI_TARGET_SOURCE[t] === source);
}

/** Model files served from /models (downloaded by scripts/fetch-models.mjs). */
export const MODEL_FILES: Record<Exclude<AiSource, "sky">, string> = {
  people: "selfie_multiclass_256x256.tflite",
  objects: "deeplab_v3.tflite",
};

/** Category order of the selfie multiclass model's output. */
export const PEOPLE_CATEGORIES = ["background", "hair", "body-skin", "face-skin", "clothes", "others"] as const;

/**
 * Long side of the image the masks are computed on (and so of the mask planes). The models work
 * at 256–257 px internally; this size keeps the edge refinement detailed enough for a preview
 * and an export without making the planes large.
 */
export const AI_MASK_SIZE = 1024;
