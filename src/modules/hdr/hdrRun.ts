import type { FloatImage } from "@/modules/develop/pipeline/image";
import { writeHdrTiff, type HdrTiffMetadata } from "./hdrTiff";
import { mergeHdr, type HdrOptions } from "./merge";

/** A merge job as sent to the worker. */
export interface HdrRequest {
  images: FloatImage[];
  options: HdrOptions;
  meta: HdrTiffMetadata;
}

export type HdrResponse =
  | { ok: true; bytes: Uint8Array; reference: number; gains: number[]; shifts: Array<[number, number]>; ghostShare: number }
  | { ok: false; error: string };

/**
 * Merges the exposures and encodes the result as an HDR TIFF. Runs in the worker; kept apart from
 * hdrTask.ts, which starts the worker, so the worker bundle does not include itself.
 */
export function runHdr(request: HdrRequest): HdrResponse {
  try {
    const result = mergeHdr(request.images, request.options);
    const bytes = writeHdrTiff(result.image, request.meta);
    return { ok: true, bytes, reference: result.reference, gains: result.gains, shifts: result.shifts, ghostShare: result.ghostShare };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}
