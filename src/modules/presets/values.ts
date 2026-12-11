import { MAX_CURVE_POINTS, type CurvePoint } from "@/modules/develop/settings";
import type { LrValue } from "./types";

/** Reads a Lightroom number ("+0.50", "-12", 5500). Returns undefined when not numeric. */
export function toNumber(value: LrValue | undefined): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") {
    const trimmed = value.trim().replace(/−/g, "-"); // Unicode minus
    if (trimmed === "") return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/** Reads a Lightroom boolean ("True"/"False", true/false, 1/0). */
export function toBool(value: LrValue | undefined): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (v === "true" || v === "1") return true;
    if (v === "false" || v === "0") return false;
  }
  return undefined;
}

/**
 * Reads a tone curve. XMP stores it as a sequence of "x, y" strings;
 * LRTemplate stores it as a flat list of numbers [x0, y0, x1, y1, ...].
 */
export function toCurve(value: LrValue | undefined): CurvePoint[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const points: CurvePoint[] = [];
  if (value.every((v) => typeof v === "number")) {
    const flat = value as number[];
    if (flat.length % 2 !== 0) return undefined;
    for (let i = 0; i < flat.length; i += 2) points.push({ x: flat[i], y: flat[i + 1] });
  } else {
    for (const item of value) {
      if (typeof item !== "string") return undefined;
      const parts = item.split(",").map((p) => Number(p.trim()));
      if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n))) return undefined;
      points.push({ x: parts[0], y: parts[1] });
    }
  }
  if (points.length < 2 || points.length > MAX_CURVE_POINTS) return undefined;
  points.sort((a, b) => a.x - b.x);
  return points.map((p) => ({ x: clampByte(p.x), y: clampByte(p.y) }));
}

function clampByte(v: number): number {
  return Math.min(255, Math.max(0, v));
}

/** Human-readable rendering of a value for compatibility reports. */
export function describeValue(value: LrValue): string {
  if (Array.isArray(value)) return `[${value.map(describeValue).join("; ")}]`;
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value);
    return `{${keys.length} field${keys.length === 1 ? "" : "s"}}`;
  }
  return String(value);
}
