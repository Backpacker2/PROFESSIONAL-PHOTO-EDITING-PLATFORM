/// <reference lib="webworker" />
import { runHdr, type HdrRequest } from "./hdrRun";

/** Web worker that merges exposures (see hdrTask.ts); one job per worker. */
const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (e: MessageEvent<HdrRequest>) => {
  const response = runHdr(e.data);
  scope.postMessage(response, response.ok ? [response.bytes.buffer as ArrayBuffer] : []);
};
