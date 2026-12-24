/* The snapshot on disk, and what a refreshed page does to a cached list.
 *
 * Both are pure: no Tauri, no server. What is worth pinning down is that a snapshot this version
 * did not write is thrown away whole, and that a sync replaces the stretch it fetched without
 * losing the stretch it did not.
 */

import { describe, expect, it } from "vitest";
import { applyAlbumPages, emptyDetails, readDetails, readSnapshot, rememberDetail } from "./cache";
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

  it("restores older catalogues with duplicate ids without crashing keyed album views", () => {
    const snapshot = readSnapshot(JSON.stringify({
      version: 1,
      albums: [album("a"), album("b"), { ...album("a"), name: "Stale copy" }, null],
    }));
    expect(snapshot?.albums).toEqual([album("a"), album("b")]);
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

  it("keeps persisted history and queued writes, dropping malformed entries", () => {
    const raw = JSON.stringify({
      version: 1,
      albums: [],
      history: { asOf: 100, fetchedAt: 1_000_000, lastPlayed: { s1: 90, bad: "x" } },
      pending: [
        { type: "star", target: "song", id: "s1", on: true },
        { type: "star", target: "nope", id: "s1", on: true },
        { type: "playlist-create", localId: "p-local", name: "Road" },
        { type: "playlist-update", playlistId: "p1", change: { add: "s2" } },
        { type: "playlist-update", playlistId: "p1", change: { removeIndex: -1 } },
      ],
    });
    const snapshot = readSnapshot(raw);
    expect(snapshot?.history).toEqual({ asOf: 100, fetchedAt: 1_000_000, lastPlayed: { s1: 90 } });
    expect(snapshot?.pending).toEqual([
      { type: "star", target: "song", id: "s1", on: true },
      { type: "playlist-create", localId: "p-local", name: "Road" },
      { type: "playlist-update", playlistId: "p1", change: { add: "s2" } },
    ]);
    expect(readSnapshot(JSON.stringify({ version: 1, albums: [], history: { asOf: "bad" }, pending: "no" }))?.history).toBeUndefined();
    expect(readSnapshot(JSON.stringify({ version: 1, albums: [], history: { asOf: "bad" }, pending: "no" }))?.pending).toBeUndefined();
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

  it("does not duplicate albums that moved from the cached tail into a fresh page", () => {
    const cached = [album("1"), album("2"), album("3"), album("4")];
    const next = applyAlbumPages(cached, [[album("4"), album("1")]]);
    expect(next.map((entry) => entry.id)).toEqual(["4", "1", "3"]);
  });

  it("leaves the list alone when nothing was fetched", () => {
    const cached = [album("1")];
    expect(applyAlbumPages(cached, [])).toBe(cached);
    expect(applyAlbumPages(cached, [[]])).toBe(cached);
  });
});
describe("the browse record", () => {
  it("is empty for a snapshot written before it existed", () => {
    const raw = JSON.stringify({ version: 1, albums: [], artists: [], playlists: [] });
    expect(readSnapshot(raw)?.details).toEqual(emptyDetails());
    expect(readDetails(undefined)).toEqual(emptyDetails());
    expect(readDetails("nonsense")).toEqual(emptyDetails());
  });

  it("keeps what was opened, so the next launch can open it too", () => {
    const raw = JSON.stringify({
      version: 1,
      albums: [],
      details: { albums: { "al-1": { id: "al-1", name: "Held", song: [{ id: "s1" }] } } },
    });
    const details = readSnapshot(raw)?.details;
    expect(details?.albums["al-1"]?.name).toBe("Held");
    expect(details?.albums["al-1"]?.song?.map((song) => song.id)).toEqual(["s1"]);
    expect(details?.artists).toEqual({});
  });

  it("drops entries that are not objects", () => {
    const details = readDetails({ albums: { good: { id: "good" }, bad: 7, worse: null } });
    expect(Object.keys(details.albums)).toEqual(["good"]);
  });
});

describe("rememberDetail", () => {
  it("adds, and moves a re-opened entry to the back", () => {
    let map: Record<string, { id: string }> = {};
    map = rememberDetail(map, "a", { id: "a" }, 3);
    map = rememberDetail(map, "b", { id: "b" }, 3);
    map = rememberDetail(map, "a", { id: "a", name: "again" } as { id: string }, 3);
    expect(Object.keys(map)).toEqual(["b", "a"]);
  });

  it("evicts the least recently opened when the cap is reached", () => {
    let map: Record<string, { id: string }> = {};
    for (const id of ["a", "b", "c"]) map = rememberDetail(map, id, { id }, 2);
    expect(Object.keys(map)).toEqual(["b", "c"]);
  });
});
