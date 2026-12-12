/** Data model of the local photo catalog. */

export type FileKind = "jpeg" | "png" | "webp" | "tiff" | "raw";

/** Lowercase RAW format identifiers (by container/extension). */
export type RawFormat = "cr2" | "cr3" | "arw" | "nef" | "dng" | "raf" | "rw2" | "orf" | "pef" | "srw" | "other";

export type PickFlag = "pick" | "reject" | null;
export type ColorLabel = "red" | "yellow" | "green" | "blue" | "purple" | null;

export interface PhotoMetadata {
  make?: string;
  model?: string;
  lens?: string;
  iso?: number;
  /** f-number, e.g. 2.8 */
  aperture?: number;
  /** Exposure time in seconds, e.g. 0.004 */
  shutter?: number;
  /** Focal length in mm */
  focalLength?: number;
  captureDate?: number;
  width?: number;
  height?: number;
  /** EXIF orientation 1..8 */
  orientation?: number;
  software?: string;
  artist?: string;
  copyright?: string;
  gps?: { latitude: number; longitude: number };
  /** Free-form keywords/tags, including AI labels. */
  keywords?: string[];
  title?: string;
  caption?: string;
}

export interface Photo {
  id: string;
  fileName: string;
  kind: FileKind;
  rawFormat?: RawFormat;
  mimeType: string;
  fileSize: number;
  /** SHA-256 of the original file, hex. Used for duplicate detection. */
  hash: string;
  importedAt: number;
  /** Virtual folder path, e.g. "2024/Wedding Smith". */
  folder: string;
  metadata: PhotoMetadata;
  /** Pixel size of the developed image before crop (after RAW decode / orientation). */
  width: number;
  height: number;
  rating: number;
  flag: PickFlag;
  colorLabel: ColorLabel;
  favorite: boolean;
  albumIds: string[];
  /** Photos sharing a stackId are shown as one stack; `stackTop` marks the cover. */
  stackId?: string;
  stackTop?: boolean;
  /** For virtual copies: the photo whose original file is shared. */
  virtualCopyOf?: string;
  copyName?: string;
  /** Soft-delete timestamp (photo is in the trash). */
  deletedAt?: number;
  /**
   * Set when the photo was deleted in the cloud from another device: it is kept in this
   * device's trash (its original may exist only here) and left out of sync until restored.
   */
  cloudDeletedAt?: number;
  /** Content labels for search, found on the device (see modules/ai/labels.ts). */
  aiLabels?: string[];
  /** LABELS_VERSION the labels were made with (absent: not labelled yet). */
  aiLabelsVersion?: number;
  /**
   * Scene-referred linear data made from RAW files (an HDR merge of RAWs): developed like a RAW
   * file, with RAW defaults and profiles, although the file itself is a TIFF.
   */
  sceneLinear?: boolean;
}

/** Whether a photo is developed as RAW data (RAW defaults, profiles and baseline exposure). */
export function developsAsRaw(photo: Pick<Photo, "kind" | "sceneLinear">): boolean {
  return photo.kind === "raw" || photo.sceneLinear === true;
}

export type AlbumKind = "album" | "collection" | "smart";

export interface SmartRule {
  field: SmartField;
  op: "eq" | "neq" | "gte" | "lte" | "contains" | "notContains";
  value: string | number | boolean;
}

export type SmartField =
  | "fileName"
  | "kind"
  | "rating"
  | "flag"
  | "colorLabel"
  | "favorite"
  | "camera"
  | "lens"
  | "iso"
  | "aperture"
  | "shutter"
  | "focalLength"
  | "captureDate"
  | "keyword"
  | "folder"
  | "edited";

export interface Album {
  id: string;
  name: string;
  kind: AlbumKind;
  parentId?: string;
  createdAt: number;
  /** Smart collections only. */
  rules?: SmartRule[];
  match?: "all" | "any";
}
