import { describe, expect, it } from "vitest";
import {
  HISTORY_INVALID_MESSAGE,
  HISTORY_REASONS,
  applyHistoryPlay,
  historyAvailability,
  historyNow,
  normalizeHistory,
} from "./history";

describe("normalizeHistory", () => {
  it("reads the server's entries into a timestamp map", () => {
    expect(normalizeHistory({
      asOf: 2000,
      entry: [{ id: 1, lastPlayed: 1900.5 }, { id: "2", lastPlayed: "1800" }],
    })).toEqual({ asOf: 2000, lastPlayed: { "1": 1900.5, "2": 1800 } });
  });

  it("accepts an empty history", () => {
    expect(normalizeHistory({ asOf: 2000, entry: [] })).toEqual({ asOf: 2000, lastPlayed: {} });
  });

  it.each([
    ["null", null],
    ["missing asOf", { entry: [] }],
    ["non-finite asOf", { asOf: "soon", entry: [] }],
    ["missing entry", { asOf: 2000 }],
    ["non-array entry", { asOf: 2000, entry: { id: 1 } }],
  ])("rejects a malformed envelope: %s", (_label, value) => {
    expect(() => normalizeHistory(value)).toThrow(new Error(HISTORY_INVALID_MESSAGE));
  });

  it("ignores corrupt entries and keeps the newest timestamp for a duplicate id", () => {
    const history = normalizeHistory({
      asOf: 2000,
      entry: [
        "junk",
        { lastPlayed: 1900 },
        { id: "", lastPlayed: 1900 },
        { id: "3", lastPlayed: "never" },
        { id: "1", lastPlayed: 1000 },
        { id: "1", lastPlayed: 1500 },
        { id: 2, lastPlayed: 1200 },
      ],
    });
    expect(history).toEqual({ asOf: 2000, lastPlayed: { "1": 1500, "2": 1200 } });
  });
});

describe("historyAvailability", () => {
  it("is available online with history support", () => {
    expect(historyAvailability(false, false, "available")).toEqual({ state: "available", reason: "" });
  });

  it("stays available when a cache exists, offline or not", () => {
    expect(historyAvailability(true, false, "plain")).toEqual({ state: "available", reason: "" });
    expect(historyAvailability(true, false, "outdated")).toEqual({ state: "available", reason: "" });
    expect(historyAvailability(true, true, "available")).toEqual({ state: "available", reason: "" });
    expect(historyAvailability(true, true, "plain")).toEqual({ state: "available", reason: "" });
  });

  it("is unavailable offline without a cache, even on a capable or plain server", () => {
    for (const support of ["available", "plain", "outdated"] as const) {
      expect(historyAvailability(false, true, support)).toEqual({ state: "offline", reason: HISTORY_REASONS.offline });
    }
  });

  it("explains why a plain or outdated server cannot offer rules", () => {
    expect(historyAvailability(false, false, "plain")).toEqual({ state: "plain", reason: HISTORY_REASONS.plain });
    expect(historyAvailability(false, false, "outdated")).toEqual({ state: "outdated", reason: HISTORY_REASONS.outdated });
  });
});

describe("historyNow", () => {
  it("advances the server's asOf by the elapsed local time", () => {
    expect(historyNow({ asOf: 1000, lastPlayed: {} }, 10_000, 15_000)).toBe(1005);
  });

  it("never runs backwards when the clock does", () => {
    expect(historyNow({ asOf: 1000, lastPlayed: {} }, 10_000, 5_000)).toBe(1000);
  });
});

describe("applyHistoryPlay", () => {
  it("sets or replaces one song without mutating the input", () => {
    const before = { asOf: 1000, lastPlayed: { "1": 900, "2": 800 } };
    const after = applyHistoryPlay(before, "1", 1005);
    expect(after.lastPlayed).toEqual({ "1": 1005, "2": 800 });
    expect(before.lastPlayed).toEqual({ "1": 900, "2": 800 });
    expect(applyHistoryPlay(before, "3", 1005).lastPlayed).toEqual({ "1": 900, "2": 800, "3": 1005 });
  });
});
