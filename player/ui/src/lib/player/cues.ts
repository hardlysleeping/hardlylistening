export const CUE_KEYS = ["A", "B", "C", "D"] as const;
export const CUE_HOLD_MS = 550;
export type CueSlots = (number | null)[];

/** A bookmark position (milliseconds) as cue seconds, rounded like the site's pad A. */
export function bookmarkCue(ms: number | null | undefined): number | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  return Math.round(ms) / 1000;
}

/** Cue seconds as the bookmark position in whole milliseconds. */
export function cueBookmarkMs(seconds: number): number {
  return Math.round(Math.max(0, seconds) * 1000);
}

/** Replace only pad A, leaving B–D as they were. */
export function withBookmark(slots: CueSlots, ms: number | null | undefined): CueSlots {
  const next = CUE_KEYS.map((_, slot) => (slot === 0 ? null : slots[slot] ?? null));
  next[0] = bookmarkCue(ms);
  return next;
}

export function readCues(key: string): CueSlots {
  let saved: unknown;
  try { saved = JSON.parse(localStorage.getItem(key) ?? "null"); } catch { /* storage unavailable */ }
  return CUE_KEYS.map((_, slot) => {
    const value = Array.isArray(saved) ? saved[slot] : null;
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
  });
}

export function writeCues(key: string, slots: CueSlots): void {
  try { localStorage.setItem(key, JSON.stringify(slots)); } catch { /* session only */ }
}
