/// <reference lib="webworker" />
import { FilesetResolver, ImageClassifier, ObjectDetector } from "@mediapipe/tasks-vision";
import type { LabelRequest, LabelResponse } from "./labelTypes";
import { ownOriginOnly } from "./ownOriginOnly";
import { reportCspViolations } from "@/lib/reportCspViolations";

/**
 * Finds search labels for one photo on the device (MediaPipe Tasks Vision, CPU): objects with
 * EfficientDet-Lite0 and the whole picture with EfficientNet-Lite0. The runtime is loaded from
 * /vendor/mediapipe like in segment.worker.ts, the models from /models.
 */

// These run once the imports above are evaluated (ES modules): MediaPipe looks `fetch` up when it
// sends, so the guard applies; a library that captured `fetch` while loading would bypass it.
reportCspViolations();
// MediaPipe would upload usage metrics to Google; this worker talks to its own server only.
ownOriginOnly(self);

let models: Promise<{ detector: ObjectDetector; classifier: ImageClassifier }> | null = null;

async function model(file: string): Promise<Uint8Array> {
  const response = await fetch(`/models/${file}`);
  if (!response.ok) throw new Error(`The AI model ${file} is not available on this server (${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
}

async function load() {
  const fileset = await FilesetResolver.forVisionTasks("/vendor/mediapipe");
  const detector = await ObjectDetector.createFromOptions(fileset, {
    baseOptions: { modelAssetBuffer: await model("efficientdet_lite0.tflite"), delegate: "CPU" },
    runningMode: "IMAGE",
    scoreThreshold: 0.3,
    maxResults: 20,
  });
  const classifier = await ImageClassifier.createFromOptions(fileset, {
    baseOptions: { modelAssetBuffer: await model("efficientnet_lite0.tflite"), delegate: "CPU" },
    runningMode: "IMAGE",
    maxResults: 5,
  });
  return { detector, classifier };
}

async function handle({ image }: LabelRequest): Promise<LabelResponse> {
  if (!models) {
    models = load();
    // A failed load may succeed later (the models downloaded meanwhile): do not keep the failure.
    models.catch(() => (models = null));
  }
  let loaded: Awaited<NonNullable<typeof models>>;
  try {
    loaded = await models;
  } catch (error) {
    image.close();
    return { ok: false, error: (error as Error).message || String(error), fatal: true };
  }
  const { detector, classifier } = loaded;
  try {
    const detected = detector.detect(image);
    const classified = classifier.classify(image);
    return {
      ok: true,
      detections: detected.detections.flatMap((d) => d.categories.slice(0, 1).map((c) => ({ name: c.categoryName, score: c.score }))),
      classes: (classified.classifications[0]?.categories ?? []).map((c) => ({ name: c.categoryName, score: c.score })),
    };
  } finally {
    image.close();
  }
}

self.onmessage = async (e: MessageEvent<LabelRequest>) => {
  let reply: LabelResponse;
  try {
    reply = await handle(e.data);
  } catch (error) {
    reply = { ok: false, error: (error as Error).message || String(error) };
  }
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(reply);
};
