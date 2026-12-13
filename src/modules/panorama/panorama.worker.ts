/// <reference lib="webworker" />
import { runPanorama, type PanoramaRequest } from "./panoramaRun";
import { reportCspViolations } from "@/lib/reportCspViolations";

reportCspViolations();

/** Web worker that stitches a panorama (see panoramaRun.ts); one job per worker. */
const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (e: MessageEvent<PanoramaRequest>) => {
  const response = runPanorama(e.data);
  scope.postMessage(response, response.ok ? [response.bytes.buffer as ArrayBuffer] : []);
};
