import { runHdr, type HdrRequest, type HdrResponse } from "./hdrRun";

export type { HdrRequest, HdrResponse } from "./hdrRun";

/**
 * Runs an HDR merge off the main thread (a merge of three 10-megapixel exposures takes several
 * seconds), or inline where workers are unavailable. The images' buffers are transferred.
 * Aborting `signal` stops the worker and rejects with the signal's reason.
 */
export function mergeInWorker(request: HdrRequest, signal?: AbortSignal): Promise<HdrResponse> {
  if (typeof Worker === "undefined") return Promise.resolve(runHdr(request));
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./hdr.worker.ts", import.meta.url), { type: "module" });
    const onAbort = () => {
      worker.terminate();
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const finish = (response: HdrResponse) => {
      signal?.removeEventListener("abort", onAbort);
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
