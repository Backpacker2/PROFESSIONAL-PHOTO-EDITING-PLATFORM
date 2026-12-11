import { extensionOf, SUPPORTED_EXTENSIONS } from "@/modules/import/fileTypes";
import type { ImportFile } from "@/modules/import/importPhotos";

/**
 * Turns a drop or picker selection into import files, walking dropped folders recursively.
 * Files without an image extension are counted as skipped (a folder often contains
 * sidecars, videos or documents) instead of being reported as failures.
 */
export interface CollectedFiles {
  files: ImportFile[];
  skipped: string[];
}

const MAX_FILES = 20_000;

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
    if (out.files.length >= MAX_FILES) return;
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      const name = path ? `${path}/${file.name}` : file.name;
      if (accept(file.name)) out.files.push({ name, blob: file });
      else out.skipped.push(name);
      return;
    }
    if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      const dirPath = path ? `${path}/${entry.name}` : entry.name;
      // readEntries returns results in batches; call until it returns an empty batch.
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        if (batch.length === 0) break;
        for (const child of batch) await walk(child, dirPath);
      }
    }
  };
  for (const entry of entries) await walk(entry, "");
  return out;
}
