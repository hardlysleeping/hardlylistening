import { describe, expect, it } from "vitest";
import { canBack, canForward, isShowing, record, rootHistory, type DetailEntry } from "./navstack";

const album = (id: string): DetailEntry => ({ kind: "album", id });
const artist = (id: string): DetailEntry => ({ kind: "artist", id });

describe("detail history", () => {
  it("starts on the list with nowhere to go", () => {
    const history = rootHistory();
    expect(history.entries).toEqual([null]);
    expect(history.at).toBe(0);
    expect(canBack(history)).toBe(false);
    expect(canForward(history)).toBe(false);
  });

  it("makes the first album one step away from the list", () => {
    const history = record(rootHistory(), album("a"));
    expect(history.at).toBe(1);
    expect(canBack(history)).toBe(true);
    expect(canForward(history)).toBe(false);
  });

  it("records an album opened from inside an artist", () => {
    let history = record(rootHistory(), artist("ar"));
    history = record(history, album("a"));
    expect(history.entries).toEqual([null, artist("ar"), album("a")]);
    expect(history.at).toBe(2);
  });

  it("does not record the page already on screen", () => {
    const once = record(rootHistory(), album("a"));
    const twice = record(once, album("a"));
    expect(twice).toBe(once);
    expect(isShowing(once, album("a"))).toBe(true);
    expect(isShowing(once, album("b"))).toBe(false);
  });

  it("drops what was ahead when something new opens from part-way", () => {
    let history = record(rootHistory(), album("a"));
    history = record(history, album("b"));
    history = { ...history, at: 1 }; // Back to "a"
    history = record(history, album("c"));
    expect(history.entries).toEqual([null, album("a"), album("c")]);
    expect(history.at).toBe(2);
    expect(canForward(history)).toBe(false);
  });

  it("keeps the list as a step Back can return to, and Forward can leave again", () => {
    const opened = record(rootHistory(), album("a"));
    const back = { ...opened, at: 0 };
    expect(canBack(back)).toBe(false);
    expect(canForward(back)).toBe(true);
    expect(back.entries[back.at]).toBeNull();
  });
});