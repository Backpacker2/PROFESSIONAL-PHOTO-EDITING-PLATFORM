/**
 * Search labels from the on-device object detector (COCO: 80 everyday object classes) and image
 * classifier (ImageNet: 1000 classes). The detector names what is in the photo ("person", "dog",
 * "car"); the classifier adds a few finer guesses about the whole picture ("seashore",
 * "cheeseburger", "suit") when it is confident. Labels are lowercase English words.
 */

export interface ScoredLabel {
  name: string;
  score: number;
}

/** Raised when the label models change, so photos labelled with older ones are labelled again. */
export const LABELS_VERSION = 1;

/** Lowest detector score kept. */
export const DETECTION_MIN_SCORE = 0.5;
/** Lowest classifier score kept, and how many classifier labels at most. */
export const CLASS_MIN_SCORE = 0.25;
export const MAX_CLASS_LABELS = 3;
export const MAX_LABELS = 12;

/** Broader words added for detector classes, so "animal" or "food" finds them too. */
const GROUPS: Record<string, string> = {
  person: "people",
  bicycle: "vehicle",
  car: "vehicle",
  motorcycle: "vehicle",
  airplane: "vehicle",
  bus: "vehicle",
  train: "vehicle",
  truck: "vehicle",
  boat: "vehicle",
  bird: "animal",
  cat: "animal",
  dog: "animal",
  horse: "animal",
  sheep: "animal",
  cow: "animal",
  elephant: "animal",
  bear: "animal",
  zebra: "animal",
  giraffe: "animal",
  banana: "food",
  apple: "food",
  sandwich: "food",
  orange: "food",
  broccoli: "food",
  carrot: "food",
  "hot dog": "food",
  pizza: "food",
  donut: "food",
  cake: "food",
};

/** The labels to store for a photo, most certain first, without duplicates. */
export function labelsFrom(detections: readonly ScoredLabel[], classes: readonly ScoredLabel[]): string[] {
  const out: string[] = [];
  const add = (label: string) => {
    const l = label.trim().toLowerCase();
    if (l && !out.includes(l)) out.push(l);
  };
  const confident = detections.filter((d) => d.score >= DETECTION_MIN_SCORE).sort((a, b) => b.score - a.score);
  for (const d of confident) add(d.name);
  for (const d of confident) {
    const group = GROUPS[d.name.toLowerCase()];
    if (group) add(group);
  }
  classes
    .filter((c) => c.score >= CLASS_MIN_SCORE)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_CLASS_LABELS)
    .forEach((c) => add(c.name));
  return out.slice(0, MAX_LABELS);
}
