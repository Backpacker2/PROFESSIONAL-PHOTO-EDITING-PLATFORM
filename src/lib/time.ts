/**
 * Capture times in this app are the camera's wall-clock time encoded as UTC epoch
 * milliseconds ("12:00 on the camera" is stored as 12:00Z). EXIF dates carry no reliable
 * time zone, so this keeps dates, date folders and renamed files identical on every
 * computer. Display code formats them with timeZone "UTC".
 */

/** Re-encodes a Date's local wall-clock fields as UTC (for Dates built by local-time parsers). */
export function localFieldsAsUtc(date: Date): number | undefined {
  if (Number.isNaN(date.getTime())) return undefined;
  return Date.UTC(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
    date.getMilliseconds(),
  );
}

/**
 * Parses EXIF ("2024:06:09 12:00:00") and XMP/ISO ("2024-06-09T12:00", "2024-06-09T12:00:00.5+02:00")
 * date strings. The written wall-clock fields are kept; any time-zone offset is ignored.
 */
export function parseWallClock(value?: string): number | undefined {
  if (!value) return undefined;
  const m = /^(\d{4})[:-](\d{2})[:-](\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?/.exec(value.trim());
  if (!m) return undefined;
  const [y, mo, d, h = "0", mi = "0", s = "0", ms = "0"] = m.slice(1);
  const [year, month, day, hour, minute, second] = [y, mo, d, h, mi, s].map(Number);
  const time = Date.UTC(year, month - 1, day, hour, minute, second, Number(ms.padEnd(3, "0")));
  // Reject impossible fields (month 13, 31 February, 25:61…) instead of letting Date roll them over.
  const check = new Date(time);
  const valid =
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day &&
    check.getUTCHours() === hour &&
    check.getUTCMinutes() === minute &&
    check.getUTCSeconds() === second;
  return valid ? time : undefined;
}

/** The current local time in the same encoding (for photos without a capture date). */
export function wallClockNow(): number {
  return localFieldsAsUtc(new Date())!;
}
