/* Pure shuffle rules over the member's own play history. */

import type { PlayHistory } from "./history";

export type ShuffleRule = "day" | "week" | "month";

export const SHUFFLE_RULE_IDS: readonly ShuffleRule[] = ["day", "week", "month"];

export const RULE_WINDOWS: Record<ShuffleRule, number> = {
  day: 86_400,
  week: 604_800,
  month: 2_592_000,
};

export const RULE_LABELS: Record<ShuffleRule, string> = {
  day: "Not heard in the last day",
  week: "Not heard in the last week",
  month: "Not heard in the last month",
};

export const RULE_PERIODS: Record<ShuffleRule, string> = {
  day: "last day",
  week: "last week",
  month: "last month",
};

/** Songs not played since before the window boundary; never played is always eligible. */
export function filterUnheard<T extends { id: string }>(
  songs: readonly T[],
  rule: ShuffleRule,
  now: number,
  history: PlayHistory,
): T[] {
  const cutoff = now - RULE_WINDOWS[rule];
  return songs.filter((song) => {
    const last = history.lastPlayed[song.id];
    return last === undefined || last < cutoff;
  });
}

export function ruleSuccessMessage(rule: ShuffleRule, count: number): string {
  return `Shuffling ${count} song${count === 1 ? "" : "s"} not heard in the ${RULE_PERIODS[rule]}`;
}

export function ruleEmptyMessage(rule: ShuffleRule): string {
  return `Every song here was heard in the ${RULE_PERIODS[rule]}. Try a wider window.`;
}
