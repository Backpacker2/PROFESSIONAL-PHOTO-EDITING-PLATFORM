import type { Photo } from "@/modules/catalog/types";

/**
 * What is synced and where it lives in the cloud schema (supabase/migrations). Each kind is a
 * local store mirrored to one table: a key column, the local record as JSON, and for photos a
 * few columns the server needs. Kinds are synced in this order, so a photo exists in the cloud
 * before its edit document.
 */

export const SYNC_KINDS = ["photos", "edits", "albums", "presets", "settings"] as const;
export type SyncKind = (typeof SYNC_KINDS)[number];

export interface TableSpec {
  table: string;
  keyColumn: string;
  valueColumn: string;
  /** Server columns derived from the record (written with it). */
  columns?(value: unknown): Record<string, unknown>;
}

export const TABLES: Record<SyncKind, TableSpec> = {
  photos: {
    table: "photos",
    keyColumn: "id",
    valueColumn: "record",
    columns: (value) => {
      const photo = value as Photo;
      return {
        hash: photo.hash,
        file_size: photo.fileSize,
        deleted_at: photo.deletedAt ? new Date(photo.deletedAt).toISOString() : null,
      };
    },
  },
  edits: { table: "edits", keyColumn: "photo_id", valueColumn: "document" },
  albums: { table: "albums", keyColumn: "id", valueColumn: "record" },
  presets: { table: "presets", keyColumn: "id", valueColumn: "record" },
  settings: { table: "user_settings", keyColumn: "key", valueColumn: "value" },
};

/**
 * Settings in the catalog's key/value store that are synced: preferences that describe how the
 * user works, not state of this device (such as the last export's settings). Workspaces,
 * shortcuts and workflows are kept in the browser's local storage, not in the catalog, and are
 * not synced yet.
 */
export const SYNCED_SETTING_KEYS: readonly string[] = ["export.presets", "import.presets"];
