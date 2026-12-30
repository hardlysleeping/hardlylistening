import { describe, expect, it } from "vitest";
import { bookmarkCue, cueBookmarkMs, readCues, withBookmark, writeCues } from "./cues";

describe("cue pad A is the server bookmark", () => {
  it("converts between bookmark milliseconds and cue seconds like the site does", () => {
    expect(bookmarkCue(12500)).toBe(12.5);
    expect(bookmarkCue(12345)).toBe(12.345);
    expect(bookmarkCue(null)).toBeNull();
    expect(bookmarkCue(undefined)).toBeNull();
    expect(bookmarkCue(-1)).toBeNull();
    expect(cueBookmarkMs(12.345)).toBe(12345);
    expect(cueBookmarkMs(2.3336)).toBe(2334);
  });

  it("replaces only pad A with the bookmark position", () => {
    const slots = [null, 3, 9, 12];
    const next = withBookmark(slots, 42000);
    expect(next).toEqual([42, 3, 9, 12]);
    expect(slots).toEqual([null, 3, 9, 12]);
    expect(withBookmark(next, null)).toEqual([null, 3, 9, 12]);
  });
});

describe("local cue storage", () => {
  it("round-trips four slots and ignores bad values", () => {
    const store = new Map<string, string>();
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    };
    writeCues("key", [1.5, null, -2, 7]);
    expect(readCues("key")).toEqual([1.5, null, null, 7]);
  });
});
