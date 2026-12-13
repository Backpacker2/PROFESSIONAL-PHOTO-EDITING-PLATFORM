// Downloads the on-device AI models into public/models (served as-is, not kept in git).
//
// Models (published by Google for MediaPipe Tasks; licence: see docs/LICENSES.md):
//   - selfie_multiclass_256x256: person segmentation into background, hair, body skin, face skin,
//     clothes and other (accessories).
//   - deeplab_v3: 21-class PASCAL VOC segmentation (background + 20 object classes), for subjects
//     other than people.
//   - efficientdet_lite0 (int8): object detection, 80 COCO classes; labels for photo search.
//   - efficientnet_lite0 (int8): image classification, 1000 ImageNet classes; labels for search.
// Each file is checked against its SHA-256. Without network the build still succeeds: the app
// then reports that the AI models are not installed.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const target = path.join(root, "public/models");
const BASE = "https://storage.googleapis.com/mediapipe-models";
const MODELS = [
  {
    file: "selfie_multiclass_256x256.tflite",
    url: `${BASE}/image_segmenter/selfie_multiclass_256x256/float32/1/selfie_multiclass_256x256.tflite`,
    sha256: "c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0",
  },
  {
    file: "deeplab_v3.tflite",
    url: `${BASE}/image_segmenter/deeplab_v3/float32/1/deeplab_v3.tflite`,
    sha256: "ff36e24d40547fe9e645e2f4e8745d1876d6e38b332d39a82f0bf0f5d1d561b3",
  },
  {
    file: "efficientdet_lite0.tflite",
    url: `${BASE}/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite`,
    sha256: "0720bf247bd76e6594ea28fa9c6f7c5242be774818997dbbeffc4da460c723bb",
  },
  {
    file: "efficientnet_lite0.tflite",
    url: `${BASE}/image_classifier/efficientnet_lite0/int8/1/efficientnet_lite0.tflite`,
    sha256: "bc2ffe19c1118de0c0c2a9088992da5589722656e0fba81421385300a4a34b16",
  },
];

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

mkdirSync(target, { recursive: true });
// The Apache-2.0 text travels with the models (the MediaPipe package ships the same licence).
copyFileSync(path.join(root, "node_modules/@mediapipe/tasks-vision/LICENSE"), path.join(target, "LICENSE"));
let missing = 0;
for (const model of MODELS) {
  const out = path.join(target, model.file);
  if (existsSync(out) && sha256(readFileSync(out)) === model.sha256) {
    console.log(`ok      models/${model.file}`);
    continue;
  }
  try {
    const response = await fetch(model.url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (sha256(bytes) !== model.sha256) throw new Error("checksum mismatch");
    writeFileSync(`${out}.part`, bytes);
    renameSync(`${out}.part`, out);
    console.log(`fetched models/${model.file}`);
  } catch (error) {
    missing++;
    console.warn(`could not fetch models/${model.file}: ${error.message}`);
  }
}
if (missing) console.warn(`${missing} AI model(s) missing: AI masks will report that the models are not installed.`);
