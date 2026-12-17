import { describe, expect, it } from "vitest";
import { sortSongEntries } from "./sort";
import type { Song } from "../subsonic";

describe("sortSongEntries", () => {
  it("keeps the source index of duplicate playlist occurrences", () => {
    const duplicate: Song = { id: "42", title: "Same song" };
    const other: Song = { id: "99", title: "Another song" };

    expect(sortSongEntries([duplicate, other, duplicate], "title", "asc")).toEqual([
      { song: other, sourceIndex: 1 },
      { song: duplicate, sourceIndex: 0 },
      { song: duplicate, sourceIndex: 2 },
    ]);
  });
});
