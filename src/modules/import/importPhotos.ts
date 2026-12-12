import { createId } from "@/lib/id";
import { applyNamingTemplate, expandTokens, sanitizeFileName } from "@/lib/naming";
import { wallClockNow } from "@/lib/time";
import type { CatalogDb } from "@/modules/catalog/db";
import { addPhoto, findByHash, getEdit, putEdit } from "@/modules/catalog/repository";
import type { Photo, PhotoMetadata } from "@/modules/catalog/types";
import { commitEdit } from "@/modules/develop/editDocument";
import { analyzeImage, type AutoAnalysis } from "@/modules/develop/auto";
import { applyPreset } from "@/modules/presets/apply";
import type { Preset } from "@/modules/presets/types";
import { decodeForDevelop, prepareImport } from "./decode";
import { detectFileType, SUPPORTED_EXTENSIONS } from "./fileTypes";
import { readMetadata, sha256Hex } from "./metadata";

/**
 * Import pipeline: validate → hash (duplicates) → metadata → previews → catalog.
 * Each file is handled independently; one bad file never stops the batch.
 */

export interface ImportOptions {
  /** Virtual folder; `{date:YYYY/MM}`-style templates are allowed. */
  folder: string;
  albumId?: string;
  /** Skip files whose content already exists in the catalog. */
  skipDuplicates: boolean;
  /** Rename template, e.g. "{date}_{seq:4}.{ext}". Empty keeps original names. */
  renameTemplate?: string;
  /** Metadata applied to every imported photo (copyright, keywords…). */
  metadata?: Pick<PhotoMetadata, "artist" | "copyright" | "keywords">;
  /** Develop preset applied at import. */
  preset?: Preset;
  /**
   * Measures a photo for adaptive presets (Auto Tone). Defaults to decoding a 1024 px copy
   * and running the auto-adjust analysis; replaceable for tests.
   */
  analyze?: (photo: Photo, original: Blob) => Promise<AutoAnalysis>;
  /** Maximum file size in bytes. */
  maxFileBytes?: number;
}

export interface ImportProgress {
  done: number;
  total: number;
  current: string;
}

export interface ImportFailure {
  fileName: string;
  error: string;
  /** True when retrying could succeed (e.g. decoding ran out of memory). */
  retryable: boolean;
}

export interface ImportWarning {
  fileName: string;
  message: string;
}

export interface ImportReport {
  imported: Photo[];
  duplicates: string[];
  failed: ImportFailure[];
  /** Imported, but something did not fully apply (shown to the user, never hidden). */
  warnings: ImportWarning[];
}

/** Size of the copy decoded to measure Auto Tone at import. */
const ANALYSIS_SIZE = 1024;

async function defaultAnalyze(photo: Photo, original: Blob): Promise<AutoAnalysis> {
  const { image } = await decodeForDevelop(original, photo.kind, ANALYSIS_SIZE);
  return analyzeImage(image);
}

export const DEFAULT_MAX_FILE_BYTES = 400 * 1024 * 1024;

export interface ImportFile {
  /** Name including any relative folder path from a folder drop. */
  name: string;
  blob: Blob;
}

/** Expands date tokens in a folder template segment by segment, e.g. "{date:YYYY}/{date:MM}" → "2024/06". */
export function expandFolder(template: string, captureDate: number, camera?: string): string {
  // Tokens are expanded first, so a date pattern such as {date:YYYY/MM} can create subfolders.
  return expandTokens(template, { fileName: "", sequence: 0, captureDate, camera })
    .split("/")
    .map((segment) => segment.trim())
    .filter(Boolean)
    .map(sanitizeFileName)
    .join("/");
}

export async function importPhotos(
  db: CatalogDb,
  files: ImportFile[],
  options: ImportOptions,
  onProgress?: (p: ImportProgress) => void,
): Promise<ImportReport> {
  const report: ImportReport = { imported: [], duplicates: [], failed: [], warnings: [] };
  const maxBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const seenHashes = new Set<string>();

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const displayName = file.name.split(/[\\/]/).pop() ?? file.name;
    onProgress?.({ done: i, total: files.length, current: displayName });
    try {
      if (file.blob.size > maxBytes) {
        report.failed.push({ fileName: displayName, error: "File is larger than the import limit.", retryable: false });
        continue;
      }
      const bytes = new Uint8Array(await file.blob.arrayBuffer());
      const type = detectFileType(bytes, displayName);
      if (!type) {
        report.failed.push({
          fileName: displayName,
          error: `Unsupported file. Supported: ${SUPPORTED_EXTENSIONS.join(", ")}.`,
          retryable: false,
        });
        continue;
      }
      const hash = await sha256Hex(bytes);
      if (options.skipDuplicates && (seenHashes.has(hash) || (await findByHash(db, hash)).some((p) => !p.deletedAt))) {
        report.duplicates.push(displayName);
        continue;
      }
      seenHashes.add(hash);

      const metadata = await readMetadata(bytes, type.kind, type.rawFormat);
      const info = await prepareImport(file.blob, type.kind);
      // Only values the user actually filled in override what the file says.
      const overrides = Object.fromEntries(Object.entries(options.metadata ?? {}).filter(([, v]) => v !== undefined && v !== ""));
      const merged: PhotoMetadata = { ...info.metadata, ...metadata, ...overrides };
      if (options.metadata?.keywords?.length || metadata.keywords) {
        merged.keywords = [...new Set([...(metadata.keywords ?? []), ...(options.metadata?.keywords ?? [])])];
      }
      const captureDate = merged.captureDate ?? wallClockNow();
      const fileName = options.renameTemplate
        ? applyNamingTemplate(options.renameTemplate, {
            fileName: displayName,
            sequence: report.imported.length + 1,
            captureDate,
            camera: merged.model,
          })
        : displayName;

      const photo: Photo = {
        id: createId(),
        fileName,
        kind: type.kind,
        rawFormat: type.rawFormat,
        mimeType: type.mimeType,
        fileSize: file.blob.size,
        hash,
        importedAt: Date.now(),
        folder: expandFolder(options.folder, captureDate, merged.model),
        metadata: merged,
        width: info.width,
        height: info.height,
        rating: 0,
        flag: null,
        colorLabel: null,
        favorite: false,
        albumIds: options.albumId ? [options.albumId] : [],
        ...(info.sceneLinear ? { sceneLinear: true } : {}),
      };
      await addPhoto(db, photo, file.blob, { thumbnail: info.thumbnail, preview: info.preview });

      if (options.preset) {
        const doc = await getEdit(db, photo.id);
        let analysis: AutoAnalysis | undefined;
        if (options.preset.adaptive?.autoTone) {
          try {
            analysis = await (options.analyze ?? defaultAnalyze)(photo, file.blob);
          } catch (error) {
            report.warnings.push({
              fileName: displayName,
              message: `Auto Tone of preset "${options.preset.name}" could not be measured (${(error as Error).message}); the other preset settings were applied.`,
            });
          }
        }
        if (doc) {
          const settings = applyPreset(doc.settings, options.preset, 1, analysis);
          await putEdit(db, commitEdit(doc, settings, `Preset: ${options.preset.name}`));
        }
      }
      report.imported.push(photo);
    } catch (error) {
      const message = (error as Error).message || String(error);
      report.failed.push({
        fileName: displayName,
        error: message,
        retryable: /memory|allocation|abort|timeout/i.test(message),
      });
    }
  }
  onProgress?.({ done: files.length, total: files.length, current: "" });
  return report;
}
