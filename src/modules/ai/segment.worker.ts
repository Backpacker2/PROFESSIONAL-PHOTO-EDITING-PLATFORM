/// <reference lib="webworker" />
import { FilesetResolver, ImageSegmenter } from "@mediapipe/tasks-vision";
import { combineCategories, refinePlanes } from "./refine";
import { skyMask } from "./sky";
import { MODEL_FILES, type AiSource } from "./targets";
import type { SegmentRequest, SegmentResponse } from "./segmentTypes";
import { ownOriginOnly } from "./ownOriginOnly";
import { reportCspViolations } from "@/lib/reportCspViolations";

/**
 * Computes the mask planes of one AI source for one image, on the device (MediaPipe Tasks
 * Vision, WebAssembly, CPU). The WebAssembly runtime is served from /vendor/mediapipe (copied by
 * scripts/copy-vendor.mjs) and the models from /models (scripts/fetch-models.mjs).
 */

// These run once the imports above are evaluated (ES modules): MediaPipe looks `fetch` up when it
// sends, so the guard applies; a library that captured `fetch` while loading would bypass it.
reportCspViolations();
// MediaPipe would upload usage metrics to Google; this worker talks to its own server only.
ownOriginOnly(self);

const segmenters = new Map<Exclude<AiSource, "sky">, Promise<ImageSegmenter>>();

async function createSegmenter(source: Exclude<AiSource, "sky">): Promise<ImageSegmenter> {
  // The library loads the runtime's loader (a classic script) with importScripts(); the bundler
  // starts this worker as a classic script, so that works (the e2e tests load two models in one
  // worker). In a true module worker the library's fallback, import(), would not define the
  // loader's global and every model would fail with "ModuleFactory not set".
  const fileset = await FilesetResolver.forVisionTasks("/vendor/mediapipe");
  const model = await fetch(`/models/${MODEL_FILES[source]}`);
  if (!model.ok) throw new Error(`The AI model ${MODEL_FILES[source]} is not available on this server (${model.status}).`);
  return ImageSegmenter.createFromOptions(fileset, {
    baseOptions: { modelAssetBuffer: new Uint8Array(await model.arrayBuffer()), delegate: "CPU" },
    runningMode: "IMAGE",
    outputConfidenceMasks: true,
    outputCategoryMask: false,
  });
}

function segmenter(source: Exclude<AiSource, "sky">): Promise<ImageSegmenter> {
  let s = segmenters.get(source);
  if (!s) {
    s = createSegmenter(source);
    // A failed load may succeed later (the model downloaded meanwhile): do not keep the failure.
    s.catch(() => segmenters.delete(source));
    segmenters.set(source, s);
  }
  return s;
}

async function handle({ source, image }: SegmentRequest): Promise<SegmentResponse> {
  const n = image.width * image.height;
  if (source === "sky") return { ok: true, planes: { sky: skyMask(image) } };
  const model = await segmenter(source);
  const result = model.segment(new ImageData(image.data, image.width, image.height));
  try {
    const masks = result.confidenceMasks ?? [];
    for (const m of masks) {
      if (m.width !== image.width || m.height !== image.height) throw new Error("The AI model returned a mask of an unexpected size.");
    }
    const confidences = masks.map((m) => m.getAsFloat32Array().slice());
    return { ok: true, planes: refinePlanes(image, combineCategories(source, confidences, n)) };
  } finally {
    result.close();
  }
}

self.onmessage = async (e: MessageEvent<SegmentRequest>) => {
  let reply: SegmentResponse;
  try {
    reply = await handle(e.data);
  } catch (error) {
    reply = { ok: false, error: (error as Error).message || String(error) };
  }
  const transfer = reply.ok ? Object.values(reply.planes).map((p) => p.buffer) : [];
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(reply, transfer);
};
