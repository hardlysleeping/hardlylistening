/* The member's own play history from HardlyListening's `hardlyHistory` extension.
 *
 * Play times are server epoch seconds; the local clock only supplies elapsed time on top of the
 * read's `asOf`. Normalising here means the rules never touch a raw envelope.
 */

import { isBag, num, text } from "../subsonic/normalize";

export interface PlayHistory {
  asOf: number;
  lastPlayed: Record<string, number>;
}

export type HistorySupport = "available" | "plain" | "outdated";

export interface HistoryAvailability {
  state: HistorySupport | "offline";
  reason: string;
}

export const HISTORY_REASONS = {
  plain: "Shuffle rules are not available on this server.",
  outdated: "Update the HardlyListening server to use shuffle rules.",
  offline: "Connect to the server to use shuffle rules.",
} as const;

export const HISTORY_UPDATE_MESSAGE = HISTORY_REASONS.outdated;
export const HISTORY_INVALID_MESSAGE = "The play history returned an invalid response.";

export function normalizeHistory(value: unknown): PlayHistory {
  if (!isBag(value)) throw new Error(HISTORY_INVALID_MESSAGE);
  const asOf = num(value["asOf"]);
  if (asOf === undefined || !Array.isArray(value["entry"])) {
    throw new Error(HISTORY_INVALID_MESSAGE);
  }
  const lastPlayed: Record<string, number> = {};
  for (const raw of value["entry"]) {
    if (!isBag(raw)) continue;
    const id = text(raw["id"]).trim();
    const last = num(raw["lastPlayed"]);
    if (!id || last === undefined) continue;
    if (lastPlayed[id] === undefined || last > lastPlayed[id]) lastPlayed[id] = last;
  }
  return { asOf, lastPlayed };
}

export function historyAvailability(
  cached: boolean,
  offline: boolean,
  support: HistorySupport,
): HistoryAvailability {
  if (cached) return { state: "available", reason: "" };
  if (offline) return { state: "offline", reason: HISTORY_REASONS.offline };
  if (support === "plain" || support === "outdated") {
    return { state: support, reason: HISTORY_REASONS[support] };
  }
  return { state: "available", reason: "" };
}

/** The server's clock projected to now through the elapsed local time since the read. */
export function historyNow(history: PlayHistory, fetchedAtMs: number, nowMs: number): number {
  return history.asOf + Math.max(0, nowMs - fetchedAtMs) / 1000;
}

export function applyHistoryPlay(history: PlayHistory, songId: string, atSeconds: number): PlayHistory {
  return { asOf: history.asOf, lastPlayed: { ...history.lastPlayed, [songId]: atSeconds } };
}

/** Combine a server read with plays this device recorded, keeping the newest time per song. */
export function mergeHistory(base: PlayHistory, local: PlayHistory | null): PlayHistory {
  if (!local) return base;
  const lastPlayed: Record<string, number> = { ...base.lastPlayed };
  for (const [id, at] of Object.entries(local.lastPlayed)) {
    const held = lastPlayed[id];
    if (held === undefined || at > held) lastPlayed[id] = at;
  }
  return { asOf: base.asOf, lastPlayed };
}
