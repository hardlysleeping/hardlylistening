/* Back / Forward over detail pages.
 *
 * The host keeps one history of the pages it opened (`#floatingnav`, `web/index.html`): the
 * library list is the root, and every album, artist or playlist pushed on top of it is one step.
 * Back walks the list, Forward replays it, and opening something new from part-way drops what was
 * ahead — the browser's own rule, because that is what a pair of chevrons promises.
 *
 * The root is `null`: the list itself has no id, but it is still somewhere Back can return to, so
 * the first album opened is a step away from it rather than the beginning of the history.
 */

export type DetailKind = "album" | "artist" | "playlist";

export interface DetailEntry {
  kind: DetailKind;
  id: string;
}

export type NavEntry = DetailEntry | null;

export interface NavHistory {
  /** `[null, …]`: the list, then every detail opened from it. */
  entries: NavEntry[];
  /** Which entry is on screen. */
  at: number;
}

export const rootHistory = (): NavHistory => ({ entries: [null], at: 0 });

const keyOf = (entry: NavEntry): string => (entry ? `${entry.kind}:${entry.id}` : "");

/** True when the screen is already showing this entry, so nothing should be recorded. */
export function isShowing(history: NavHistory, entry: NavEntry): boolean {
  return keyOf(history.entries[history.at] ?? null) === keyOf(entry);
}

/** Record an entry the person navigated to themselves. */
export function record(history: NavHistory, entry: NavEntry): NavHistory {
  if (isShowing(history, entry)) return history;
  const entries = [...history.entries.slice(0, history.at + 1), entry];
  return { entries, at: entries.length - 1 };
}

export const canBack = (history: NavHistory): boolean => history.at > 0;

export const canForward = (history: NavHistory): boolean => history.at < history.entries.length - 1;