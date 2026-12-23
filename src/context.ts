import type { Checkpoint, Commit, Overview } from "./api";

/** Everything sent to a model, in characters. The same limit is checked again in recap.rs. */
export const MAX_TEXT = 8000;
export type Item = { key: string; text: string };

/**
 * What doesn't go, and why. `items` are the ticked ones, the most important first: a later one
 * makes room for those before it.
 */
export function leaveOut(items: Item[]) {
  const reasons = new Map<string, "room" | "repeated">();
  const seen = new Set<string>();
  let used = 0;
  for (const { key, text } of items) {
    const plain = text.trim().replace(/\s+/g, " ").toLowerCase();
    const size = [...text].length;
    if (seen.has(plain)) reasons.set(key, "repeated");
    else if (used + size > MAX_TEXT) reasons.set(key, "room");
    else {
      seen.add(plain);
      used += size;
    }
  }
  return { reasons, used };
}

export const placeOf = ({ path, place }: { path: string; place: string }) => path + "\n" + place;

/** The start of each file first, because that is where files say what they are. */
export function startsFirst(excerpts: Overview["excerpts"]) {
  const seen = new Set<string>();
  const first = excerpts.filter(({ path }) => !seen.has(path) && seen.add(path));
  return [...first, ...excerpts.filter((part) => !first.includes(part))];
}

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);

/**
 * Commits since the checkpoint that share words with its next step. Only a hint to look: it can't
 * say if the step is done.
 */
export function aboutStep(checkpoint: Checkpoint | undefined, commits: Commit[]) {
  const step = words(checkpoint?.nextStep ?? "");
  if (!checkpoint || !step.size) return [];
  const saved = new Date(checkpoint.createdAt).toLocaleDateString("sv");
  return commits.filter(({ date, subject }) => {
    const shared = [...words(subject)].filter((word) => step.has(word)).length;
    return date >= saved && shared >= Math.min(2, step.size);
  });
}
