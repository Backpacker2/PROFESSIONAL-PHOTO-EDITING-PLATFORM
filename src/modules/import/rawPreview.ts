import { buildRenderParams } from "@/modules/develop/pipeline/params";
import { encodedWorkingTo8, downscaleImage } from "@/modules/develop/pipeline/convert";
import { renderCpu } from "@/modules/develop/pipeline/cpuRenderer";
import type { FloatImage } from "@/modules/develop/pipeline/image";
import { defaultSettingsFor } from "@/modules/develop/settings";

/** Renders a RAW image with default settings into a bitmap (used when a RAW has no embedded preview). */
export async function renderDefaultPreview(image: FloatImage): Promise<ImageBitmap> {
  const small = downscaleImage(image, 1600);
  const params = buildRenderParams(defaultSettingsFor(true), {
    isRaw: true,
    srcWidth: small.width,
    srcHeight: small.height,
    fullWidth: image.width,
    fullHeight: image.height,
  });
  const rgba = encodedWorkingTo8(renderCpu({ source: small, params }), "srgb");
  return createImageBitmap(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, small.width, small.height));
}
