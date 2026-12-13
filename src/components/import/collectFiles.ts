import { extensionOf, SUPPORTED_EXTENSIONS } from "@/modules/import";
import type { ImportFile } from "@/modules/import";

/**
 * Turns a drop or picker selection into import files, walking dropped folders recursively.
 * Files without an image extension are counted as skipped (a folder often contains
 * sidecars, videos or documents) instead of being reported as failures.
 */
export interface CollectedFiles {
  files: ImportFile[];
  skipped: string[];
}

/** At most this many files are taken from one selection; the rest are reported as skipped. */
export const MAX_FILES = 20_000;

function accept(name: string): boolean {
  return SUPPORTED_EXTENSIONS.includes(extensionOf(name));
}

export function collectFromFileList(list: FileList | File[]): CollectedFiles {
  const files: ImportFile[] = [];
  const skipped: string[] = [];
  for (const file of Array.from(list)) {
    const name = file.webkitRelativePath || file.name;
    if (accept(file.name) && files.length < MAX_FILES) files.push({ name, blob: file });
    else skipped.push(name);
  }
  return { files, skipped };
}

export async function collectFromDataTransfer(dt: DataTransfer): Promise<CollectedFiles> {
  const entries = Array.from(dt.items)
    .map((item) => item.webkitGetAsEntry?.())
    .filter((e): e is FileSystemEntry => !!e);
  if (entries.length === 0) return collectFromFileList(dt.files);

  const out: CollectedFiles = { files: [], skipped: [] };
  const walk = async (entry: FileSystemEntry, path: string): Promise<void> => {
    const name = path ? `${path}/${entry.name}` : entry.name;
    if (entry.isFile) {
      // A file that cannot be read (removed meanwhile, no permission) is skipped, not fatal.
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject)).catch(() => undefined);
      if (file && accept(file.name) && out.files.length < MAX_FILES) out.files.push({ name, blob: file });
      else out.skipped.push(name);
      return;
    }
    if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      // readEntries returns results in batches; call until it returns an empty batch.
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject)).catch(() => undefined);
        if (!batch) {
          out.skipped.push(`${name}/`); // the rest of an unreadable folder
          break;
        }
        if (batch.length === 0) break;
        for (const child of batch) await walk(child, name);
      }
    }
  };
  for (const entry of entries) await walk(entry, "");
  return out;
}
