/// <reference lib="webworker" />
import { runFillRequest, type FillRequest } from "./inpaint";
import { reportCspViolations } from "@/lib/reportCspViolations";

reportCspViolations();

/** Web worker that computes remove-spot fills (see fillTask.ts), one reply per request. */
const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (e: MessageEvent<FillRequest>) => {
  const field = runFillRequest(e.data);
  scope.postMessage(field, field ? [field.dx.buffer as ArrayBuffer, field.dy.buffer as ArrayBuffer] : []);
};
