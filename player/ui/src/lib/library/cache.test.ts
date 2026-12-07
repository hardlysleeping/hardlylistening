/* The snapshot on disk, and what a refreshed page does to a cached list.
 *
 * Both are pure: no Tauri, no server. What is worth pinning down is that a snapshot this version
 * did not write is thrown away whole, and that a sync replaces the stretch it fetched without
 * losing the stretch it did not.
 */

import { describe, expect, it } from "vitest";
import { applyAlbumPages, readSnapshot } from "./cache";
import type { Album } from "../subsonic";

function album(id: string): Album {
  return { id, name: `Album ${id}` } as Album;
}

describe("readSnapshot", () => {
  it("is null when nothing was saved", () => {
    expect(readSnapshot(null)).toBeNull();
    expect(readSnapshot("")).toBeNull();
  });

  it("throws nothing away for a damaged file", () => {
    expect(readSnapshot("{")).toBeNull();
    expect(readSnapshot("null")).toBeNull();
    expect(readSnapshot('{"version":2,"albums":[]}')).toBeNull();
  });

  it("keeps the lists it wrote", () => {
    const raw = JSON.stringify({
      version: 1,
      savedAt: 7,
      listType: "recent",
      albums: [album("a")],
      albumsDone: true,
      artists: [{ id: "ar", name: "Artist" }],
      playlists: [{ id: "p", name: "List" }],
      songs: [{ id: "s", title: "Song" }],
      starred: { artists: [], albums: [], songs: [{ id: "s", title: "Song" }] },
      starredIds: ["s"],
    });
    const snapshot = readSnapshot(raw);
    expect(snapshot?.albums.map((entry) => entry.id)).toEqual(["a"]);
    expect(snapshot?.listType).toBe("recent");
    expect(snapshot?.albumsDone).toBe(true);
    expect(snapshot?.starredIds).toEqual(["s"]);
    expect(snapshot?.savedAt).toBe(7);
  });

  it("falls back to the starred songs when the id list is missing", () => {
    const raw = JSON.stringify({
      version: 1,
      albums: [],
      starred: { artists: [], albums: [], songs: [{ id: "s" }] },
    });
    expect(readSnapshot(raw)?.starredIds).toEqual(["s"]);
  });
});

describe("applyAlbumPages", () => {
  it("replaces the fetched stretch in the server's order", () => {
    const cached = [album("1"), album("2"), album("3")];
    const next = applyAlbumPages(cached, [[album("2"), album("1")]]);
    expect(next.map((entry) => entry.id)).toEqual(["2", "1", "3"]);
  });

  it("keeps the tail a short sync did not ask about", () => {
    const cached = [album("1"), album("2"), album("3"), album("4")];
    const next = applyAlbumPages(cached, [[album("1"), album("2")]]);
    expect(next.map((entry) => entry.id)).toEqual(["1", "2", "3", "4"]);
  });

  it("appends what the server has beyond the cached list", () => {
    const cached = [album("1")];
    const next = applyAlbumPages(cached, [[album("1"), album("2"), album("3")]]);
    expect(next.map((entry) => entry.id)).toEqual(["1", "2", "3"]);
  });

  it("leaves the list alone when nothing was fetched", () => {
    const cached = [album("1")];
    expect(applyAlbumPages(cached, [])).toBe(cached);
    expect(applyAlbumPages(cached, [[]])).toBe(cached);
  });
});