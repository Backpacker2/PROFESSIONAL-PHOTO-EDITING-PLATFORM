/**
 * Windowing for long lists: only the items near the visible part of a scrolled container are
 * rendered, so catalogs with tens of thousands of photos stay fast (the grid, the list view and
 * the filmstrip use it).
 */

/**
 * Indices [first, last] of the items of a list with a fixed `stride` (item size plus gap) that
 * intersect the visible span [offset, offset + size), plus `overscan` items on either side.
 * `start` is the space before the first item. Empty lists give [0, -1].
 */
export function visibleRange(offset: number, size: number, stride: number, count: number, overscan: number, start = 0): [number, number] {
  if (count <= 0 || stride <= 0) return [0, -1];
  const first = Math.max(0, Math.floor((offset - start) / stride) - overscan);
  const last = Math.min(count - 1, Math.ceil((offset + size - start) / stride) + overscan);
  return first > last ? [0, -1] : [first, last];
}

/**
 * The scroll position that brings the item at `itemStart`–`itemEnd` into a view of `size` showing
 * from `offset`, changing it as little as possible (the item's own position when it is already
 * visible: `offset` itself).
 */
export function scrollToShow(offset: number, size: number, itemStart: number, itemEnd: number): number {
  if (itemStart < offset) return itemStart;
  if (itemEnd > offset + size) return itemEnd - size;
  return offset;
}
