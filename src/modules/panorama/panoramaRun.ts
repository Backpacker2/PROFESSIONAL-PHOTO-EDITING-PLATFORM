import type { FloatImage } from "@/modules/develop/pipeline/image";
import { writeHdrTiff, type HdrTiffMetadata } from "@/modules/hdr/hdrTiff";
import { stitchPanorama, type PanoramaOptions } from "./stitch";

/** A stitching job as sent to the worker. */
export interface PanoramaRequest {
  images: FloatImage[];
  options: PanoramaOptions;
  meta: HdrTiffMetadata;
}

export type PanoramaResponse = { ok: true; bytes: Uint8Array; used: number[]; width: number; height: number } | { ok: false; error: string };

/**
 * Stitches the frames and encodes the result as a float TIFF (linear, so stitched RAW files keep
 * their range). Runs in the worker; kept apart from panoramaTask.ts, which starts the worker.
 */
export function runPanorama(request: PanoramaRequest): PanoramaResponse {
  try {
    const result = stitchPanorama(request.images, request.options);
    request.images.length = 0; // the frames are no longer needed: let them go before encoding
    const bytes = writeHdrTiff(result.image, request.meta);
    return { ok: true, bytes, used: result.used, width: result.image.width, height: result.image.height };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}
