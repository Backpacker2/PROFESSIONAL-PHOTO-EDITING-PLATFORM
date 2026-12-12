/// <reference lib="webworker" />
import { FilesetResolver, ImageSegmenter } from "@mediapipe/tasks-vision";
import { combineCategories, refinePlanes } from "./refine";
import { skyMask } from "./sky";
import { MODEL_FILES, type AiSource } from "./targets";
import type { SegmentRequest, SegmentResponse } from "./segmentTypes";

/**
 * Computes the mask planes of one AI source for one image, on the device (MediaPipe Tasks
 * Vision, WebAssembly, CPU). The WebAssembly runtime is served from /vendor/mediapipe (copied by
 * scripts/copy-vendor.mjs) and the models from /models (scripts/fetch-models.mjs).
 */

const segmenters = new Map<Exclude<AiSource, "sky">, Promise<ImageSegmenter>>();

async function createSegmenter(source: Exclude<AiSource, "sky">): Promise<ImageSegmenter> {
  const fileset = await FilesetResolver.forVisionTasks("/vendor/mediapipe");
  // The runtime's loader is a classic script that defines `ModuleFactory`. A module worker cannot
  // importScripts() it, so it is evaluated here (same origin, a vendored file) and the factory
  // handed to the library the way importScripts() would.
  if (!("ModuleFactory" in self)) {
    const response = await fetch(fileset.wasmLoaderPath);
    if (!response.ok) throw new Error(`The AI runtime could not be loaded (${response.status}).`);
    (0, eval)(`${await response.text()}\n;self.ModuleFactory = ModuleFactory;`);
  }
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
