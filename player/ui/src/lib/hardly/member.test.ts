import { describe, expect, it } from "vitest";
import { normalizeMemberProfile } from "./member";

function profile(listens: unknown[], topTracks: unknown[] = []) {
  return normalizeMemberProfile({
    member: { id: "m1", name: "Alex", icon: "star", role: "member" },
    counts: { listens: 5, distinct_tracks: 5, adds: 0, votes: 0 },
    listens,
    adds: [],
    saves: [],
    playlists: [],
    votes: [],
    party_votes: [],
    stats: {
      totals: { plays: 10, seconds: 1000, tracks: 5, artists: 1 },
      streak: { current: 1, longest: 2 },
      favourite_artist: { artist_name: "Aiko", plays: 10, tracks: 5 },
      day_histogram: [],
      top_tracks: topTracks,
      top_artists: [],
      top_albums: [],
      busiest_day: null,
      new_artists: 0,
    },
  });
}

describe("incognito play counts", () => {
  it("preserves a positive integer incognito_plays on listens and top tracks", () => {
    const result = profile(
      [{ id: 1, title: "Opening", artist_name: "Aiko", plays: 3, ts: 10, incognito_plays: 2 }],
      [{ id: 1, title: "Opening", artist_name: "Aiko", plays: 5, incognito_plays: 3 }],
    );
    expect(result.listens[0]?.incognitoPlays).toBe(2);
    expect(result.stats?.topTracks[0]?.incognitoPlays).toBe(3);
  });

  it("drops zero, negative, fractional and non-numeric counts", () => {
    const result = profile(
      [
        { id: 1, title: "Zero", artist_name: "Aiko", plays: 1, incognito_plays: 0 },
        { id: 2, title: "Negative", artist_name: "Aiko", plays: 1, incognito_plays: -2 },
        { id: 3, title: "Fractional", artist_name: "Aiko", plays: 1, incognito_plays: 1.5 },
        { id: 4, title: "String", artist_name: "Aiko", plays: 1, incognito_plays: "4" },
        { id: 5, title: "Absent", artist_name: "Aiko", plays: 1 },
      ],
      [{ id: 6, title: "Zero", artist_name: "Aiko", plays: 1, incognito_plays: 0 }],
    );
    expect(result.listens.every((row) => row.incognitoPlays === undefined)).toBe(true);
    expect(result.stats?.topTracks[0]?.incognitoPlays).toBeUndefined();
  });
});
