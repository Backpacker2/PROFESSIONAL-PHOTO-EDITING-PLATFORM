import { runHdr, type HdrRequest, type HdrResponse } from "./hdrRun";

export type { HdrRequest, HdrResponse } from "./hdrRun";

/**
 * Runs an HDR merge off the main thread (a merge of three 10-megapixel exposures takes several
 * seconds), or inline where workers are unavailable. The images' buffers are transferred.
 */
export function mergeInWorker(request: HdrRequest): Promise<HdrResponse> {
  if (typeof Worker === "undefined") return Promise.resolve(runHdr(request));
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./hdr.worker.ts", import.meta.url), { type: "module" });
    const finish = (response: HdrResponse) => {
      worker.terminate();
      resolve(response);
    };
    worker.onmessage = (e: MessageEvent<HdrResponse>) => finish(e.data);
    worker.onerror = (e) => finish({ ok: false, error: e.message || "The HDR merge stopped unexpectedly." });
    worker.postMessage(
      request,
      request.images.map((im) => im.data.buffer as ArrayBuffer),
    );
  });
}
