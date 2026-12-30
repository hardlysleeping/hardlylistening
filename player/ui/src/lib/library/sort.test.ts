import { describe, expect, it } from "vitest";
import { sortSongEntries, sortSongs } from "./sort";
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

describe("sortSongs", () => {
  it("orders by play count, with unplayed songs as zero and a title tie-break", () => {
    const songs: Song[] = [
      { id: "1", title: "Rare", playCount: 2 },
      { id: "2", title: "Never" },
      { id: "3", title: "Top", playCount: 9 },
      { id: "4", title: "Also rare", playCount: 2 },
    ];
    expect(sortSongs(songs, "plays", "desc").map((song) => song.title)).toEqual([
      "Top",
      "Also rare",
      "Rare",
      "Never",
    ]);
  });
});
