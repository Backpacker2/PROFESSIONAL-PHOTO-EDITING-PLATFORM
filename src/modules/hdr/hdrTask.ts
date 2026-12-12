import { runInWorker } from "@/lib/workerJob";
import { runHdr, type HdrRequest, type HdrResponse } from "./hdrRun";

export type { HdrRequest, HdrResponse } from "./hdrRun";

/**
 * Runs an HDR merge off the main thread (a merge of three 10-megapixel exposures takes several
 * seconds), or inline where workers are unavailable. The images' buffers are transferred.
 * Aborting `signal` stops the worker and rejects with the signal's reason.
 */
export function mergeInWorker(request: HdrRequest, signal?: AbortSignal): Promise<HdrResponse> {
  return runInWorker(
    () => new Worker(new URL("./hdr.worker.ts", import.meta.url), { type: "module" }),
    request,
    request.images.map((im) => im.data.buffer as ArrayBuffer),
    runHdr,
    signal,
  );
}
