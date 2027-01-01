import { describe, expect, it } from "vitest";
import { SubsonicClient } from "./client";
import { HISTORY_INVALID_MESSAGE, HISTORY_UPDATE_MESSAGE } from "../hardly/history";
import { INCOGNITO_INVALID_MESSAGE, INCOGNITO_UPDATE_MESSAGE } from "../hardly/incognito";
import { SHARE_UPDATE_MESSAGE } from "../hardly/social";
import { EXTENSIONS } from "./capabilities";
import { SubsonicError, NotSubsonicError } from "./errors";
import type { SubsonicRequest, SubsonicTransport, StreamOptions } from "./transport";
import type { PlayableSource } from "./types";

/* A transport that answers from a table and records what it was asked. No sockets, no clock. */
class FakeTransport implements SubsonicTransport {
  readonly kind = "web" as const;
  readonly origin = "https://music.example.com";
  readonly calls: SubsonicRequest[] = [];

  constructor(private readonly answers: Record<string, unknown> = {}) {}

  async request(request: SubsonicRequest): Promise<unknown> {
    this.calls.push(request);
    const answer = this.answers[request.endpoint];
    if (answer instanceof Error) throw answer;
    if (answer !== undefined) return answer;
    return { "subsonic-response": { status: "ok", version: "1.16.1" } };
  }

  async source(songId: string, _options?: StreamOptions): Promise<PlayableSource> {
    return { songId, url: `https://music.example.com/stream/${songId}`, transcoded: false };
  }

  async cover(coverArtId: string | undefined): Promise<string | null> {
    return coverArtId ? `https://music.example.com/art/${coverArtId}` : null;
  }
}

const envelope = (payload: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  "subsonic-response": { status: "ok", version: "1.16.1", ...extra, ...payload },
});

describe("ping and capabilities", () => {
  it("reads the server's own announcement", async () => {
    const transport = new FakeTransport({
      ping: envelope({
        type: "navidrome",
        serverVersion: "0.53.3",
        openSubsonic: true,
        openSubsonicExtensions: [{ name: "songLyrics", versions: [1] }, { name: "formPost", versions: [1] }],
      }),
    });
    const client = new SubsonicClient({ transport });
    const info = await client.ping();

    expect(info.type).toBe("navidrome");
    expect(info.serverVersion).toBe("0.53.3");
    expect(info.openSubsonic).toBe(true);
    expect(info.extensions).toEqual(["songLyrics", "formPost"]);
    expect(client.capabilities?.has("songLyrics")).toBe(true);
    expect(client.capabilities?.has("transcodeOffset")).toBe(false);
  });

  it("is decided by what the server says, never by its name", async () => {
    // A server calling itself "subsonic" can still announce the OpenSubsonic extensions, and a
    // server calling itself anything at all is not special-cased anywhere in the client.
    const transport = new FakeTransport({
      ping: envelope({ type: "subsonic", openSubsonicExtensions: [{ name: "songLyrics" }] }),
    });
    const client = new SubsonicClient({ transport });
    await client.ping();
    expect(client.capabilities?.has("songLyrics")).toBe(true);
    expect(client.capabilities?.openSubsonic).toBe(false);
  });
});

describe("refusals", () => {
  it("turns a Subsonic error code into a typed error with its code", async () => {
    const transport = new FakeTransport({
      ping: envelope({ error: { code: 40, message: "Wrong username or password" } }, { status: "failed" }),
    });
    const client = new SubsonicClient({ transport });

    const failure = await client.ping().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SubsonicError);
    expect((failure as SubsonicError).code).toBe(40);
    expect((failure as SubsonicError).isAuthFailure).toBe(true);
    expect((failure as SubsonicError).isProtocolFailure).toBe(false);
  });

  it("recognises an in-band cooldown without treating it as an authentication failure", async () => {
    const client = new SubsonicClient({transport: new FakeTransport({
      ping: envelope({error: {code: 10, message: "Rate limit exceeded", retryAfter: 27}}, {status: "failed"})
    })});
    const failure = await client.ping().catch(error => error) as SubsonicError;
    expect(failure.isRateLimit).toBe(true);
    expect(failure.retryAfter).toBe(27);
    expect(failure.isAuthFailure).toBe(false);
    expect(new SubsonicError(10, "Invalid parameters").isRateLimit).toBe(false);
    expect(new SubsonicError(40, "Rate limit exceeded").isRateLimit).toBe(false);
  });

  it("keeps the server's own words when they add something", async () => {
    const transport = new FakeTransport({
      ping: envelope({ error: { code: 30, message: "Version 1.16.1 not supported" } }, { status: "failed" }),
    });
    const client = new SubsonicClient({ transport });
    const failure = await client.ping().catch((error: unknown) => error);

    expect((failure as SubsonicError).code).toBe(30);
    expect((failure as SubsonicError).isProtocolFailure).toBe(true);
    expect((failure as SubsonicError).message).toContain("Version 1.16.1 not supported");
  });

  it("refuses a JSON document that is not a Subsonic envelope", async () => {
    const transport = new FakeTransport({ ping: { hello: "world" } });
    const client = new SubsonicClient({ transport });
    await expect(client.ping()).rejects.toBeInstanceOf(NotSubsonicError);
  });
});

describe("lazy loading", () => {
  it("asks for one page, not for every album's tracks", async () => {
    const transport = new FakeTransport({
      ping: envelope({}),
      getAlbumList2: envelope({
        albumList2: {
          album: [
            { id: "al-1", name: "One", songCount: 9 },
            { id: "al-2", name: "Two", songCount: 4 },
          ],
        },
      }),
    });
    const client = new SubsonicClient({ transport });
    const page = await client.albums({ offset: 0, size: 2 });

    expect(page.albums.map((album) => album.id)).toEqual(["al-1", "al-2"]);
    expect(page.maybeMore).toBe(true);

    // Exactly two requests: the ping that discovers capabilities, and the page itself. A
    // `getAlbum` per album is the old bridge's behaviour and must not come back.
    expect(transport.calls.map((call) => call.endpoint)).toEqual(["ping", "getAlbumList2"]);
  });

  it("stops asking when a page comes back short", async () => {
    const transport = new FakeTransport({
      ping: envelope({}),
      getAlbumList2: envelope({ albumList2: { album: [{ id: "al-1", name: "One" }] } }),
    });
    const client = new SubsonicClient({ transport });
    const page = await client.albums({ size: 50 });
    expect(page.maybeMore).toBe(false);
  });

  it("treats an empty album list as an empty list, not a failure", async () => {
    const transport = new FakeTransport({ ping: envelope({}), getAlbumList2: envelope({}) });
    const client = new SubsonicClient({ transport });
    const page = await client.albums();
    expect(page.albums).toEqual([]);
    expect(page.maybeMore).toBe(false);
  });

  it("loads one album's tracks only when that album is asked for", async () => {
    const transport = new FakeTransport({
      ping: envelope({}),
      getAlbum: envelope({ album: { id: "al-1", name: "One", song: [{ id: "s-1", title: "Track" }] } }),
    });
    const client = new SubsonicClient({ transport });
    const album = await client.album("al-1");
    expect(album.song).toEqual([expect.objectContaining({ id: "s-1", title: "Track" })]);
    expect(transport.calls.at(-1)).toEqual({ endpoint: "getAlbum", params: { id: "al-1" } });
  });
});

describe("playlist writes", () => {
  it("sends a name to createPlaylist and reads back the row the server made", async () => {
    const transport = new FakeTransport({
      createPlaylist: envelope({ playlist: { id: "p9", name: "Road trip", songCount: 0 } }),
    });
    const client = new SubsonicClient({ transport });

    const made = await client.createPlaylist("Road trip");

    expect(transport.calls.at(-1)).toEqual({ endpoint: "createPlaylist", params: { name: "Road trip" } });
    expect(made).toEqual(expect.objectContaining({ id: "p9", name: "Road trip" }));
  });

  it("will not invent a playlist from a bare ok", async () => {
    // `status: ok` with no row means the request landed and the result is unknown. Fabricating
    // an entry would put a playlist on screen that may not exist.
    const transport = new FakeTransport({ createPlaylist: envelope({}) });
    const client = new SubsonicClient({ transport });
    await expect(client.createPlaylist("Nameless")).rejects.toThrow(/did not return the playlist/);
  });

  it("sends exactly one kind of edit per call", async () => {
    const transport = new FakeTransport({ updatePlaylist: envelope({}) });
    const client = new SubsonicClient({ transport });

    await client.updatePlaylist("p9", { name: "Renamed" });
    expect(transport.calls.at(-1)).toEqual({ endpoint: "updatePlaylist", params: { playlistId: "p9", name: "Renamed" } });

    await client.updatePlaylist("p9", { add: "s-1" });
    expect(transport.calls.at(-1)).toEqual({ endpoint: "updatePlaylist", params: { playlistId: "p9", songIdToAdd: "s-1" } });

    await client.updatePlaylist("p9", { removeIndex: 0 });
    expect(transport.calls.at(-1)).toEqual({ endpoint: "updatePlaylist", params: { playlistId: "p9", songIndexToRemove: 0 } });
  });

  it("surfaces the server's refusal with its own words", async () => {
    const transport = new FakeTransport({
      updatePlaylist: {
        "subsonic-response": {
          status: "failed",
          version: "1.16.1",
          error: { code: 10, message: "That song is already in the playlist" },
        },
      },
    });
    const client = new SubsonicClient({ transport });
    await expect(client.updatePlaylist("p9", { add: "s-1" })).rejects.toThrow("That song is already in the playlist");
  });
});

describe("the servers' disagreements", () => {
  it("reads a single object where a list was expected", async () => {
    const transport = new FakeTransport({
      ping: envelope({}),
      getAlbumList2: envelope({ albumList2: { album: { id: "al-9", name: "Only one" } } }),
    });
    const client = new SubsonicClient({ transport });
    const page = await client.albums();
    expect(page.albums).toHaveLength(1);
    expect(page.albums[0]?.name).toBe("Only one");
  });

  it("flattens artist indexes, and takes artists that arrive without one", async () => {
    const transport = new FakeTransport({
      ping: envelope({}),
      getArtists: envelope({
        artists: {
          index: [
            { name: "A", artist: [{ id: "ar-1", name: "Alpha", albumCount: 2 }] },
            { name: "B", artist: { id: "ar-2", name: "Beta" } },
          ],
        },
      }),
    });
    const client = new SubsonicClient({ transport });
    const artists = await client.artists();
    expect(artists.map((artist) => artist.id)).toEqual(["ar-1", "ar-2"]);
  });

  it("reads search3's singular keys", async () => {
    const transport = new FakeTransport({
      ping: envelope({}),
      search3: envelope({
        searchResult3: {
          artist: { id: "ar-1", name: "Alpha" },
          album: [{ id: "al-1", name: "One" }],
          song: [{ id: "s-1", title: "Track" }],
        },
      }),
    });
    const client = new SubsonicClient({ transport });
    const results = await client.search("a");
    expect(results.artists).toHaveLength(1);
    expect(results.albums).toHaveLength(1);
    expect(results.songs).toHaveLength(1);
  });

  it("keeps a string id exactly as the server stated it", async () => {
    const transport = new FakeTransport({
      ping: envelope({}),
      getAlbum: envelope({ album: { id: "3f9c-88-b0", name: "Hex", song: [{ id: "00ff", title: "T" }] } }),
    });
    const client = new SubsonicClient({ transport });
    const album = await client.album("3f9c-88-b0");
    expect(album.id).toBe("3f9c-88-b0");
    expect(album.song?.[0]?.id).toBe("00ff");
  });

  it("keeps a numeric id as the string the server sent", async () => {
    const transport = new FakeTransport({
      ping: envelope({}),
      getAlbum: envelope({ album: { id: 42, name: "Numbered", song: [{ id: 7, title: "T" }] } }),
    });
    const client = new SubsonicClient({ transport });
    const album = await client.album("42");
    expect(album.id).toBe("42");
    expect(album.song?.[0]?.id).toBe("7");
  });

  it("drops a duration that is not a number instead of becoming NaN", async () => {
    const transport = new FakeTransport({
      ping: envelope({}),
      getAlbum: envelope({
        album: {
          id: "al-1",
          name: "One",
          song: [
            { id: "s-1", title: "Good", duration: "251" },
            { id: "s-2", title: "Bad", duration: "soon" },
          ],
        },
      }),
    });
    const client = new SubsonicClient({ transport });
    const album = await client.album("al-1");
    expect(album.song?.[0]?.duration).toBe(251);
    expect(album.song?.[1]?.duration).toBeUndefined();
  });
});

describe("favourites", () => {
  it("stars and unstars by the server's id", async () => {
    const transport = new FakeTransport({ ping: envelope({}) });
    const client = new SubsonicClient({ transport });
    await client.star("s-1");
    await client.unstar("s-1");
    expect(transport.calls.slice(-2)).toEqual([
      { endpoint: "star", params: { id: "s-1" } },
      { endpoint: "unstar", params: { id: "s-1" } },
    ]);
  });
});
describe("lyrics", () => {
  it("asks only when the server says it has them", async () => {
    // A server that does not announce `songLyrics` is not asked and does not 404 for us.
    const transport = new FakeTransport({ ping: envelope({}) });
    const client = new SubsonicClient({ transport });
    expect(await client.lyrics("s-1")).toBeNull();
    expect(transport.calls.map((call) => call.endpoint)).not.toContain("getLyricsBySongId");
  });

  it("reads line timing, keeps the server's order, and drops lines with no words", async () => {
    const transport = new FakeTransport({
      ping: envelope({ openSubsonicExtensions: [{ name: "songLyrics", versions: [1] }] }),
      getLyricsBySongId: envelope({
        lyricsList: {
          structuredLyrics: [
            {
              artist: "Artist",
              title: "Song",
              synced: true,
              offset: -100,
              line: [
                // Milliseconds, as the spec says: 4500 ms is the line four and a half seconds in.
                { start: 0, value: "first" },
                { start: 4500, value: "second" },
                { start: 9000, value: "" },
                { value: "untimed" },
              ],
            },
          ],
        },
      }),
    });
    const client = new SubsonicClient({ transport });

    const lyrics = await client.lyrics("s-1");

    expect(transport.calls.at(-1)).toEqual({ endpoint: "getLyricsBySongId", params: { id: "s-1" } });
    expect(lyrics?.artist).toBe("Artist");
    expect(lyrics?.synced).toBe(true);
    // The empty line is not a line; the untimed one is kept without a time. Times are seconds
    // because every clock in this app is; the server's milliseconds stop at this boundary.
    expect(lyrics?.line).toEqual([
      { start: 0, value: "first" },
      { start: 4.5, value: "second" },
      { value: "untimed" },
    ]);
    expect(lyrics?.offset).toBe(-0.1);
  });

  it("answers null rather than an empty overlay when the server sends none", async () => {
    const transport = new FakeTransport({
      ping: envelope({ openSubsonicExtensions: [{ name: "songLyrics" }] }),
      getLyricsBySongId: envelope({ lyricsList: { structuredLyrics: [] } }),
    });
    const client = new SubsonicClient({ transport });
    expect(await client.lyrics("s-1")).toBeNull();
  });
});

describe("community activity", () => {
  it("reads the advertised extension and normalizes the website's day cards", async () => {
    const transport = new FakeTransport({
      ping: envelope({ type: "HardlyListening", openSubsonicExtensions: [{ name: "hardlyActivity", versions: [1] }] }),
      getHardlyActivity: envelope({ hardlyActivity: { entry: [
        { kind: "day", member_id: "m1", member: "Alex", day: "2026-12-19", counts: { listen: 1 },
          groups: { listen: [{ id: 2, title: "A song", artist_name: "An artist" }] } },
      ] } }),
    });
    const client = new SubsonicClient({ transport });
    expect(await client.activity()).toMatchObject([{ kind: "day", member: { id: "m1", name: "Alex" },
      counts: { listen: 1 }, groups: { listen: [{ track: { id: 2, title: "A song", artist: "An artist" } }] } }]);
    expect(transport.calls.at(-1)).toEqual({ endpoint: "getHardlyActivity", params: { limit: 80, version: 2 } });
  });

  it("normalizes share rows the versioned request asks for", async () => {
    const transport = new FakeTransport({
      ping: envelope({
        type: "HardlyListening",
        openSubsonic: true,
        openSubsonicExtensions: [
          { name: "hardlyActivity", versions: [1] },
          { name: "hardlyShare", versions: [1] },
        ],
      }),
      getHardlyActivity: envelope({
        hardlyActivity: {
          entry: [
            {
              kind: "share",
              id: 7,
              ts: 1794713000,
              pinned: true,
              pinned_until: 1794799400,
              member_id: "m1",
              member: "Alex",
              member_icon: "star",
              track: { id: 9, title: "Song", artist_name: "Art" },
              summary: { score: 2, up: 3, down: 1, vote: 1, comments: 4 },
            },
          ],
        },
      }),
    });
    const client = new SubsonicClient({ transport });
    expect(await client.activity()).toMatchObject([
      {
        kind: "share",
        id: 7,
        pinned: true,
        pinnedUntil: 1794799400,
        member: { id: "m1", name: "Alex", icon: "star" },
        track: { id: 9, title: "Song", artist: "Art" },
        summary: { score: 2, up: 3, down: 1, vote: 1, comments: 4 },
      },
    ]);
    expect(transport.calls.at(-1)).toEqual({
      endpoint: "getHardlyActivity",
      params: { limit: 80, version: 2 },
    });
  });

  it("keeps ordinary Subsonic servers on standard now-playing", async () => {
    const transport = new FakeTransport({ ping: envelope({ type: "navidrome" }) });
    expect(await new SubsonicClient({ transport }).activity()).toBeNull();
    expect(transport.calls.map((call) => call.endpoint)).toEqual(["ping"]);
  });
});

describe("member profiles", () => {
  it("loads the member's public profile and uses the current account to request a playable song", async () => {
    const transport = new FakeTransport({
      getHardlyMemberProfile: envelope({ hardlyMemberProfile: {
        member: { id: "m1", name: "Alex", icon: "star", role: "member" },
        counts: { listens: 2, distinct_tracks: 1 },
        listens: [{ id: 1, title: "Opening", artist: "Aiko Marsh", plays: 2 }],
        stats: { totals: { plays: 2 }, top_tracks: [{id: 1, title: "Opening", artist_name: "Aiko Marsh", plays: 2 }] },
      } }),
      getSong: envelope({ song: { id: "1", title: "Opening", artist: "Aiko Marsh", coverArt: "c1", artHash: "b".repeat(32) } }),
    });
    const client = new SubsonicClient({ transport });
    const profile = await client.memberProfile("m1", "month");
    expect(profile.counts.distinctTracks).toBe(1);
    expect(profile.listens[0]).toMatchObject({ id: "1", title: "Opening", artist: "Aiko Marsh", plays: 2 });
    expect(profile.stats?.topTracks[0]?.artist).toBe("Aiko Marsh");
    expect(await client.song("1")).toMatchObject({ id: "1", coverArt: "c1", artHash: "b".repeat(32) });
    expect(transport.calls).toEqual([
      { endpoint: "getHardlyMemberProfile", params: { id: "m1", period: "month" } },
      { endpoint: "getSong", params: { id: "1" } },
    ]);
  });
});

describe("play history", () => {
  const hardly = (extensions: unknown[]) =>
    envelope({ type: "HardlyListening", openSubsonic: true, openSubsonicExtensions: extensions });

  it("keeps elapsed audio separate from the optional scrobble timestamp", async () => {
    for (const supported of [true, false]) {
      const transport = new FakeTransport({
        ping: supported ? hardly([{ name: "hardlyHistory", versions: [1] }]) : envelope({}),
      });
      const client = new SubsonicClient({ transport });
      await client.ping();
      await client.scrobble("1", { listenedMs: 70000, durationMs: 200000 });
      const request = transport.calls.at(-1)!;
      expect(request.endpoint).toBe("scrobble");
      expect(request.params?.time).toBeUndefined();
      expect(request.params?.listenedMs).toBe(supported ? 70000 : undefined);
      expect(request.params?.durationMs).toBe(supported ? 200000 : undefined);
    }
  });

  it("reads the member's own history when the server announces hardlyHistory", async () => {
    const transport = new FakeTransport({
      ping: hardly([{ name: "hardlyActivity", versions: [1] }, { name: "hardlyHistory", versions: [1] }]),
      getHardlyHistory: envelope({ hardlyHistory: { asOf: 2000, entry: [{ id: "1", lastPlayed: 1900.5 }] } }),
    });
    const client = new SubsonicClient({ transport });
    const history = await client.history();
    expect(history).toEqual({ asOf: 2000, lastPlayed: { "1": 1900.5 } });
    expect(client.historySupport()).toBe("available");
    expect(transport.calls).toEqual([
      { endpoint: "ping", params: {} },
      { endpoint: "getHardlyHistory", params: {} },
    ]);
  });

  it("keeps plain Subsonic servers without a history read", async () => {
    const transport = new FakeTransport({ ping: envelope({ type: "navidrome" }) });
    const client = new SubsonicClient({ transport });
    expect(client.historySupport()).toBe("plain");
    expect(await client.history()).toBeNull();
    expect(client.historySupport()).toBe("plain");
    expect(transport.calls.map((call) => call.endpoint)).toEqual(["ping"]);
  });

  it("tells an older HardlyListening server to update instead of silently shuffling plainly", async () => {
    const transport = new FakeTransport({ ping: hardly([{ name: "hardlyActivity", versions: [1] }]) });
    const client = new SubsonicClient({ transport });
    await expect(client.history()).rejects.toThrow(HISTORY_UPDATE_MESSAGE);
    expect(client.historySupport()).toBe("outdated");
    expect(transport.calls.map((call) => call.endpoint)).toEqual(["ping"]);
  });

  it("rejects a malformed history payload", async () => {
    const transport = new FakeTransport({
      ping: hardly([{ name: "hardlyHistory", versions: [1] }]),
      getHardlyHistory: envelope({ hardlyHistory: { entry: "not a list" } }),
    });
    await expect(new SubsonicClient({ transport }).history()).rejects.toThrow(HISTORY_INVALID_MESSAGE);
  });

  it("reports plain support before the first ping", () => {
    const client = new SubsonicClient({ transport: new FakeTransport() });
    expect(client.historySupport()).toBe("plain");
  });
});

describe("incognito listening", () => {
  const hardly = (extensions: unknown[]) =>
    envelope({ type: "HardlyListening", openSubsonic: true, openSubsonicExtensions: extensions });

  it("reads and writes the account setting when the server announces hardlyIncognito", async () => {
    const transport = new FakeTransport({
      ping: hardly([{ name: "hardlyIncognito", versions: [1] }]),
      getHardlyIncognito: envelope({ hardlyIncognito: { incognito: true } }),
      setHardlyIncognito: envelope({ hardlyIncognito: { incognito: false } }),
    });
    const client = new SubsonicClient({ transport });
    expect(client.incognitoSupport()).toBe("plain");
    expect(await client.incognito()).toBe(true);
    expect(client.incognitoSupport()).toBe("available");
    expect(await client.setIncognito(false)).toBe(false);
    expect(await client.setIncognito(true)).toBe(false);
    expect(transport.calls).toEqual([
      { endpoint: "ping", params: {} },
      { endpoint: "getHardlyIncognito", params: {} },
      { endpoint: "setHardlyIncognito", params: { incognito: "false" } },
      { endpoint: "setHardlyIncognito", params: { incognito: "true" } },
    ]);
  });

  it("keeps plain Subsonic servers without an incognito setting", async () => {
    const transport = new FakeTransport({ ping: envelope({ type: "navidrome" }) });
    const client = new SubsonicClient({ transport });
    expect(client.incognitoSupport()).toBe("plain");
    expect(await client.incognito()).toBeNull();
    expect(await client.setIncognito(true)).toBeNull();
    expect(client.incognitoSupport()).toBe("plain");
    expect(transport.calls.map((call) => call.endpoint)).toEqual(["ping"]);
  });

  it("tells an older HardlyListening server to update", async () => {
    const transport = new FakeTransport({ ping: hardly([{ name: "hardlyActivity", versions: [1] }]) });
    const client = new SubsonicClient({ transport });
    await expect(client.incognito()).rejects.toThrow(INCOGNITO_UPDATE_MESSAGE);
    expect(client.incognitoSupport()).toBe("outdated");
    await expect(client.setIncognito(true)).rejects.toThrow(INCOGNITO_UPDATE_MESSAGE);
    expect(transport.calls.map((call) => call.endpoint)).toEqual(["ping"]);
  });

  it("rejects a malformed incognito payload", async () => {
    const transport = new FakeTransport({
      ping: hardly([{ name: "hardlyIncognito", versions: [1] }]),
      getHardlyIncognito: envelope({ hardlyIncognito: { incognito: "yes" } }),
    });
    await expect(new SubsonicClient({ transport }).incognito()).rejects.toThrow(INCOGNITO_INVALID_MESSAGE);
  });

  it("surfaces a server refusal from setHardlyIncognito", async () => {
    const transport = new FakeTransport({
      ping: hardly([{ name: "hardlyIncognito", versions: [1] }]),
      setHardlyIncognito: envelope({ error: { code: 10, message: "incognito must be true or false" } }, { status: "failed" }),
    });
    const failure = await new SubsonicClient({ transport }).setIncognito(true).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SubsonicError);
    expect((failure as SubsonicError).code).toBe(10);
    expect((failure as SubsonicError).message).toContain("incognito must be true or false");
  });
});

describe("activity shares", () => {
  const hardly = (extensions: unknown[]) =>
    envelope({ type: "HardlyListening", openSubsonic: true, openSubsonicExtensions: extensions });
  const shareExtensions = [
    { name: "hardlyActivity", versions: [1] },
    { name: "hardlyShare", versions: [1] },
  ];
  const summary = { score: 2, up: 3, down: 1, vote: 1, comments: 4, voters: [] };
  const comment = {
    id: 11,
    member_id: "m1",
    name: "Alex",
    icon: "star",
    body: "hi",
    created_at: "2026-01-01",
    updated_at: "2026-01-02",
    likes: 2,
    liked: true,
    can_edit: true,
  };

  it("maps the share envelope to its typed answer and every endpoint to its exact params", async () => {
    expect(EXTENSIONS.hardlyShare).toBe("hardlyShare");
    const transport = new FakeTransport({
      ping: hardly(shareExtensions),
      createHardlyShare: envelope({
        hardlyShare: {
          id: 5,
          ts: 10,
          pinned_until: 20,
          track: { id: 9, title: "Song", artist_name: "Art" },
          summary: { score: 0, up: 0, down: 0, vote: 0, comments: 0, voters: [] },
        },
      }),
      getHardlyShare: envelope({
        hardlyShare: { id: 5, summary, items: [comment], next_after: 11 },
      }),
      voteHardlyShare: envelope({ hardlyShare: { id: 5, summary } }),
      commentHardlyShare: envelope({ hardlyShare: { id: 5, summary } }),
      likeHardlyShareComment: envelope({ hardlyShare: { id: 5, summary } }),
    });
    const client = new SubsonicClient({ transport });
    expect(client.shareSupport()).toBe("plain");
    expect(await client.shareSong("9")).toEqual({
      id: 5,
      ts: 10,
      pinnedUntil: 20,
      track: { id: 9, title: "Song", artist: "Art" },
      summary: { score: 0, up: 0, down: 0, vote: 0, comments: 0 },
    });
    expect(transport.calls.at(-1)).toEqual({ endpoint: "createHardlyShare", params: { id: "9" } });
    expect(client.shareSupport()).toBe("available");

    expect(await client.share(5)).toMatchObject({
      id: 5,
      summary: { score: 2, up: 3, down: 1, vote: 1, comments: 4 },
      items: [{ id: 11, member: { id: "m1", name: "Alex", icon: "star" }, body: "hi", canEdit: true }],
      nextAfter: 11,
    });
    expect(transport.calls.at(-1)).toEqual({ endpoint: "getHardlyShare", params: { id: 5 } });

    expect(await client.shareComments(5, 11)).toMatchObject({ id: 5, nextAfter: 11 });
    expect(transport.calls.at(-1)).toEqual({
      endpoint: "getHardlyShare",
      params: { id: 5, after: 11 },
    });

    expect(await client.reactToShare(5, -1)).toEqual({
      id: 5,
      summary: { score: 2, up: 3, down: 1, vote: 1, comments: 4 },
    });
    expect(transport.calls.at(-1)).toEqual({
      endpoint: "voteHardlyShare",
      params: { id: 5, value: -1 },
    });

    expect(await client.commentOnShare(5, "hello")).toEqual({
      id: 5,
      summary: { score: 2, up: 3, down: 1, vote: 1, comments: 4 },
    });
    expect(transport.calls.at(-1)).toEqual({
      endpoint: "commentHardlyShare",
      params: { id: 5, body: "hello" },
    });

    expect(await client.commentOnShare(5, "edited", 11)).toMatchObject({ id: 5 });
    expect(transport.calls.at(-1)).toEqual({
      endpoint: "commentHardlyShare",
      params: { id: 5, body: "edited", commentId: 11 },
    });

    expect(await client.commentOnShare(5, "", 11, true)).toMatchObject({ id: 5 });
    expect(transport.calls.at(-1)).toEqual({
      endpoint: "commentHardlyShare",
      params: { id: 5, commentId: 11, delete: "true" },
    });

    expect(await client.likeShareComment(5, 11)).toMatchObject({ id: 5 });
    expect(transport.calls.at(-1)).toEqual({
      endpoint: "likeHardlyShareComment",
      params: { id: 5, commentId: 11 },
    });
  });

  it("keeps plain Subsonic servers without share commands", async () => {
    const transport = new FakeTransport({ ping: envelope({ type: "navidrome" }) });
    const client = new SubsonicClient({ transport });
    expect(client.shareSupport()).toBe("plain");
    expect(await client.shareSong("9")).toBeNull();
    expect(await client.share(5)).toBeNull();
    expect(await client.reactToShare(5, 1)).toBeNull();
    expect(await client.shareComments(5, 0)).toBeNull();
    expect(await client.commentOnShare(5, "hi")).toBeNull();
    expect(await client.likeShareComment(5, 11)).toBeNull();
    expect(transport.calls.map((call) => call.endpoint)).toEqual(["ping"]);
  });

  it("tells an older HardlyListening server to update before any share wire call", async () => {
    const transport = new FakeTransport({
      ping: hardly([{ name: "hardlyActivity", versions: [1] }]),
    });
    const client = new SubsonicClient({ transport });
    await client.ping();
    expect(client.shareSupport()).toBe("outdated");
    for (const call of [
      () => client.shareSong("9"),
      () => client.share(5),
      () => client.reactToShare(5, 1),
      () => client.shareComments(5, 0),
      () => client.commentOnShare(5, "hi"),
      () => client.likeShareComment(5, 11),
    ]) {
      await expect(call()).rejects.toThrow(SHARE_UPDATE_MESSAGE);
    }
    expect(transport.calls.map((call) => call.endpoint)).toEqual(["ping"]);
  });

  it("rejects a malformed share envelope", async () => {
    const transport = new FakeTransport({
      ping: hardly(shareExtensions),
      voteHardlyShare: envelope({ hardlyShare: { id: 5 } }),
    });
    await expect(new SubsonicClient({ transport }).reactToShare(5, 1)).rejects.toThrow(/share/i);
  });
});

describe("bookmarks", () => {
  it("reads saved positions in milliseconds and writes them back by track id", async () => {
    const transport = new FakeTransport({
      getBookmarks: envelope({
        bookmarks: {
          bookmark: [
            { entry: { id: "7", title: "Chorus", artist: "Band" }, position: "42000", comment: "chorus" },
            { entry: { id: 9, title: "No position" } },
          ],
        },
      }),
    });
    const client = new SubsonicClient({ transport });

    const bookmarks = await client.bookmarks();
    expect(bookmarks).toHaveLength(1);
    expect(bookmarks[0]).toMatchObject({
      song: { id: "7", title: "Chorus", artist: "Band" },
      position: 42000,
      comment: "chorus",
    });
    expect(transport.calls.at(-1)).toEqual({ endpoint: "getBookmarks", params: {} });

    await client.createBookmark("7", 42123.6, "chorus");
    expect(transport.calls.at(-1)).toEqual({
      endpoint: "createBookmark",
      params: { id: "7", position: 42124, comment: "chorus" },
    });

    await client.deleteBookmark("7");
    expect(transport.calls.at(-1)).toEqual({ endpoint: "deleteBookmark", params: { id: "7" } });
  });

  it("treats a missing bookmark list as empty", async () => {
    const client = new SubsonicClient({ transport: new FakeTransport() });
    expect(await client.bookmarks()).toEqual([]);
  });
});
