import { describe, expect, it } from "vitest";
import type { PlayHistory } from "./history";
import {
  RULE_LABELS,
  RULE_PERIODS,
  RULE_WINDOWS,
  SHUFFLE_RULE_IDS,
  filterUnheard,
  ruleEmptyMessage,
  ruleSuccessMessage,
} from "./shuffleRules";

const NOW = 10_000_000;
const history = (lastPlayed: Record<string, number>): PlayHistory => ({ asOf: NOW, lastPlayed });

describe("shuffle rule windows", () => {
  it("has day, week and month windows in seconds", () => {
    expect(RULE_WINDOWS).toEqual({ day: 86_400, week: 604_800, month: 2_592_000 });
    expect(SHUFFLE_RULE_IDS).toEqual(["day", "week", "month"]);
  });

  it("excludes tracks heard within the window, including exactly on the boundary", () => {
    const songs = [
      { id: "edge" },
      { id: "older" },
      { id: "future" },
      { id: "never" },
    ];
    const played = history({
      edge: NOW - RULE_WINDOWS.day,
      older: NOW - RULE_WINDOWS.day - 1,
      future: NOW + 60,
    });
    expect(filterUnheard(songs, "day", NOW, played).map((song) => song.id)).toEqual(["older", "never"]);
  });

  it("keeps the pool's order and leaves the input untouched", () => {
    const songs = [{ id: "c" }, { id: "a" }, { id: "b" }];
    const copy = [...songs];
    const played = history({ a: NOW - 10 });
    expect(filterUnheard(songs, "week", NOW, played).map((song) => song.id)).toEqual(["c", "b"]);
    expect(songs).toEqual(copy);
  });

  it("returns nothing for an empty pool", () => {
    expect(filterUnheard([], "month", NOW, history({}))).toEqual([]);
  });
});

describe("shuffle rule words", () => {
  it("names and labels every rule", () => {
    for (const rule of SHUFFLE_RULE_IDS) {
      expect(RULE_LABELS[rule].length).toBeGreaterThan(0);
      expect(RULE_PERIODS[rule].length).toBeGreaterThan(0);
    }
  });

  it("writes the exact success and empty sentences", () => {
    expect(ruleSuccessMessage("day", 1)).toBe("Shuffling 1 song not heard in the last day");
    expect(ruleSuccessMessage("week", 14)).toBe("Shuffling 14 songs not heard in the last week");
    expect(ruleSuccessMessage("month", 1)).toBe("Shuffling 1 song not heard in the last month");
    expect(ruleEmptyMessage("day")).toBe("Every song here was heard in the last day. Try a wider window.");
    expect(ruleEmptyMessage("week")).toBe("Every song here was heard in the last week. Try a wider window.");
    expect(ruleEmptyMessage("month")).toBe("Every song here was heard in the last month. Try a wider window.");
  });
});
