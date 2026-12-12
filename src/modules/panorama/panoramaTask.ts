import { runInWorker } from "@/lib/workerJob";
import { runPanorama, type PanoramaRequest, type PanoramaResponse } from "./panoramaRun";

export type { PanoramaRequest, PanoramaResponse } from "./panoramaRun";

/** Stitches off the main thread (or inline without workers); the frames' buffers are transferred. */
export function stitchInWorker(request: PanoramaRequest, signal?: AbortSignal): Promise<PanoramaResponse> {
  return runInWorker(
    () => new Worker(new URL("./panorama.worker.ts", import.meta.url), { type: "module" }),
    request,
    request.images.map((im) => im.data.buffer as ArrayBuffer),
    runPanorama,
    signal,
  );
}
