/**
 * Runs one job in a dedicated web worker and resolves with its single reply. `create` must
 * contain the literal `new Worker(new URL("./x.worker.ts", import.meta.url), …)` expression so
 * the bundler finds and bundles the worker. Aborting `signal` stops the worker and rejects with
 * the signal's reason. `fallback` runs the job inline where workers are unavailable.
 */
export function runInWorker<Request, Response>(
  create: () => Worker,
  request: Request,
  transfer: Transferable[],
  fallback: (request: Request) => Response,
  signal?: AbortSignal,
): Promise<Response> {
  if (typeof Worker === "undefined") return Promise.resolve(fallback(request));
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = create();
    const onAbort = () => {
      worker.terminate();
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const finish = (settle: () => void) => {
      signal?.removeEventListener("abort", onAbort);
      worker.terminate();
      settle();
    };
    worker.onmessage = (e: MessageEvent<Response>) => finish(() => resolve(e.data));
    worker.onerror = (e) => finish(() => reject(new Error(e.message || "The background task stopped unexpectedly.")));
    worker.postMessage(request, transfer);
  });
}
