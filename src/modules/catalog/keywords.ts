/** Keyword helpers shared by the library UI and batch metadata edits. */

/** "a, b ,, a" → ["a", "b"] */
export function parseKeywords(text: string): string[] {
  return [...new Set(text.split(",").map((k) => k.trim()).filter(Boolean))];
}

/** Removes `removed` and appends `added` (once), keeping a photo's other keywords in order. */
export function applyKeywordChange(current: string[], added: string[], removed: string[]): string[] {
  const kept = current.filter((k) => !removed.includes(k));
  return [...kept, ...added.filter((k) => !kept.includes(k))];
}
