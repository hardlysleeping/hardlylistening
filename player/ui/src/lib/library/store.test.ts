/* P1's acceptance: opening the app asks for one page of albums and nothing else.
 *
 * These are assertions about the store against a counted fake, not about the markup. The
 * interesting failures in the old bridge were all of the same shape — a boot that walked the
 * whole library before the first screen — so the fake counts every call and each test states
 * exactly which calls the action is allowed to make.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { Library, HISTORY_CHANGED_MESSAGE, HISTORY_FRESH_MS } from "./store.svelte";
import type { Album, Artist, MusicServer, Playlist, SearchResults } from "../subsonic";
import { SubsonicError, TransportError } from "../subsonic";
import { HISTORY_REASONS, type PlayHistory } from "../hardly/history";
import { INCOGNITO_UPDATE_MESSAGE } from "../hardly/incognito";
import { SHARE_UPDATE_MESSAGE } from "../hardly/social";
import { filterUnheard } from "../hardly/shuffleRules";

function album(id: string): Album {
  return { id, name: `Album ${id}` };
}

function page(ids: string[], offset = 0, maybeMore = false) {
  return { albums: ids.map(album), offset, maybeMore };
}

const EMPTY_RESULTS: SearchResults = { artists: [], albums: [], songs: [] };

/** Every method counted, nothing answered from a real server. */
function fake(overrides: Partial<MusicServer> = {}): MusicServer & Record<string, ReturnType<typeof vi.fn>> {
  return {
    ping: vi.fn(async () => ({ version: "1.16.1", type: "navidrome", openSubsonic: true })),
    artists: vi.fn(async () => [] as Artist[]),
    artist: vi.fn(async (id: string) => ({ id, name: `Artist ${id}` }) as Artist),
    albums: vi.fn(async () => page([])),
    album: vi.fn(async (id: string) => ({ ...album(id), song: [] }) as Album),
    playlists: vi.fn(async () => [] as Playlist[]),
    playlist: vi.fn(async (id: string) => ({ id, name: `List ${id}`, entry: [] }) as Playlist),
    createPlaylist: vi.fn(async (name: string) => ({ id: "p9", name, entry: [] }) as Playlist),
    updatePlaylist: vi.fn(async () => {}),
    search: vi.fn(async () => EMPTY_RESULTS),
    star: vi.fn(async () => {}),
    unstar: vi.fn(async () => {}),
    starred: vi.fn(async () => EMPTY_RESULTS),
    source: vi.fn(async (id: string) => ({ url: `stream/${id}`, format: "mp3" })),
    cover: vi.fn(async () => null),
    historySupport: vi.fn(() => "plain" as const),
    history: vi.fn(async () => null),
    ...overrides,
  } as never;
}

const CALLS = ["ping", "artists", "artist", "albums", "album", "playlists", "playlist", "search", "starred", "cover", "createPlaylist", "updatePlaylist"];

function assertOnly(server: MusicServer & Record<string, ReturnType<typeof vi.fn>>, allowed: string[]): void {
  const used = CALLS.filter((name) => (server[name]?.mock.calls.length ?? 0) > 0);
  expect(used.sort()).toEqual(allowed.slice().sort());
}

describe("the library loads lazily", () => {
  it("asks for nothing when it is merely attached", () => {
    const server = fake();
    new Library().attach(server, { refresh: false });
    assertOnly(server, []);
  });

  it("asks for one page of albums, and only that page", async () => {
    const server = fake({ albums: vi.fn(async (options = {}) => page(["a", "b"], options.offset ?? 0, true)) });
    const library = new Library();
    library.attach(server, { refresh: false });

    await library.loadAlbums({ reset: true });

    expect(server.albums).toHaveBeenCalledTimes(1);
    expect(server.albums).toHaveBeenCalledWith({ type: "alphabeticalByName", offset: 0, size: 50 });
    assertOnly(server, ["albums"]);
    expect(library.albums.map((entry) => entry.id)).toEqual(["a", "b"]);
    // A full page means another page *may* exist; it does not mean one is fetched.
    expect(library.albumsDone).toBe(false);
  });

  it("walks pages only when asked, and keeps the server's ids", async () => {
    let offset = 0;
    const server = fake({
      albums: vi.fn(async (options = {}) => {
        offset = options.offset ?? 0;
        return page(offset === 0 ? ["a"] : ["b"], offset, offset === 0);
      }),
    });
    const library = new Library();
    library.attach(server, { refresh: false });

    await library.loadAlbums({ reset: true });
    expect(library.albums.map((entry) => entry.id)).toEqual(["a"]);

    await library.loadAlbums();
    expect(server.albums).toHaveBeenCalledTimes(2);
    // The second request continues from where the first page ended, not from a new numbering.
    expect(server.albums).toHaveBeenLastCalledWith({ type: "alphabeticalByName", offset: 1, size: 50 });
    expect(library.albums.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(library.albumsDone).toBe(true);
  });

  it("treats a repeated page as the end, for servers that ignore offset", async () => {
    const server = fake({ albums: vi.fn(async () => page(["a", "b"], 0, true)) });
    const library = new Library();
    library.attach(server, { refresh: false });

    await library.loadAlbums({ reset: true });
    await library.loadAlbums();

    expect(library.albumsDone).toBe(true);
    expect(library.albums.map((entry) => entry.id)).toEqual(["a", "b"]);
    // Once it is done, asking again does not reach the server at all.
    await library.loadAlbums();
    expect(server.albums).toHaveBeenCalledTimes(2);
  });

  it("fetches an album's songs only when the album is opened", async () => {
    const server = fake();
    const library = new Library();
    library.attach(server, { refresh: false });
    await library.loadAlbums({ reset: true });

    expect(server.album).not.toHaveBeenCalled();

    await library.openAlbum("a1");
    expect(server.album).toHaveBeenCalledWith("a1");
    expect(library.album?.id).toBe("a1");
  });

  it("fetches an artist's albums and a playlist's entries only when opened", async () => {
    const server = fake();
    const library = new Library();
    library.attach(server, { refresh: false });

    await library.loadArtists();
    expect(server.artists).toHaveBeenCalledTimes(1);
    expect(server.artist).not.toHaveBeenCalled();

    await library.openArtist("ar1");
    expect(server.artist).toHaveBeenCalledWith("ar1");

    await library.loadPlaylists();
    expect(server.playlists).toHaveBeenCalledTimes(1);
    expect(server.playlist).not.toHaveBeenCalled();

    await library.openPlaylist("p1");
    expect(server.playlist).toHaveBeenCalledWith("p1");
  });

  it("loads visible playlist previews once and keeps full details without opening a page", async () => {
    const server = fake({
      playlists: vi.fn(async () => [{ id: "p1", name: "Mix", songCount: 1 }, { id: "p2", name: "Other" }]),
      playlist: vi.fn(async (id: string) => ({ id, name: "Mix", songCount: 1, entry: [{ id: "s1", title: "Song", coverArt: "art" }] })),
    });
    const library = new Library();
    library.attach(server, { refresh: false });
    await library.loadPlaylists();

    expect(server.playlist).not.toHaveBeenCalled();
    const summary = library.playlists[0]!;
    library.ensurePlaylistPreview(summary);
    library.ensurePlaylistPreview(summary);

    await vi.waitFor(() => expect(library.playlistPreview(summary)?.entry?.[0]?.coverArt).toBe("art"));
    expect(server.playlist).toHaveBeenCalledTimes(1);
    expect(server.playlist).toHaveBeenCalledWith("p1");
    expect(library.playlist).toBeNull();
    expect(library.snapshot().details?.playlists["p1"]?.entry?.[0]?.id).toBe("s1");
  });

  it("discards delayed playlist artwork from a previously attached account", async () => {
    let resolve!: (playlist: Playlist) => void;
    const request = new Promise<Playlist>((done) => { resolve = done; });
    const server = fake({ playlist: vi.fn(() => request) });
    const library = new Library();
    library.attach(server, { refresh: false, accountId: "old" });
    library.playlists = [{ id: "shared", name: "Old" }];
    library.ensurePlaylistPreview(library.playlists[0]!);
    await vi.waitFor(() => expect(server.playlist).toHaveBeenCalledTimes(1));

    library.attach(fake(), { refresh: false, accountId: "new" });
    library.playlists = [{ id: "shared", name: "New" }];
    resolve({ id: "shared", name: "Old", entry: [{ id: "private", title: "Private" }] });
    await request;
    await Promise.resolve();
    expect(library.playlistPreview(library.playlists[0]!)).toBeNull();
    expect(library.snapshot().details?.playlists["shared"]).toBeUndefined();
  });

  it("asks for favourites and search only when they are used", async () => {
    const server = fake();
    const library = new Library();
    library.attach(server, { refresh: false });

    expect(server.starred).not.toHaveBeenCalled();
    await library.loadStarred();
    expect(server.starred).toHaveBeenCalledTimes(1);

    expect(server.search).not.toHaveBeenCalled();
    await library.search("  nevermind  ");
    expect(server.search).toHaveBeenCalledWith("nevermind", { artistCount: 20, albumCount: 20, songCount: 50 });
    // The screen names the term these results answer, not whatever is in the box now.
    expect(library.lastQuery).toBe("nevermind");
  });

  it("reports a failed page without wedging the list", async () => {
    const server = fake({ albums: vi.fn(async () => Promise.reject(new Error("gateway timeout"))) });
    const library = new Library();
    library.attach(server, { refresh: false });

    await library.loadAlbums({ reset: true });

    expect(library.error).toBe("gateway timeout");
    expect(library.albumsDone).toBe(true);
    expect(library.loadingAlbums).toBe(false);
  });
});

describe("a playlist is the one thing this client writes", () => {
  it("makes one, then opens what the server made", async () => {
    const server = fake();
    const library = new Library();
    library.attach(server, { refresh: false });

    const made = await library.createPlaylist("  Road trip  ");

    // The name is trimmed before it is sent: a playlist called "  Road trip  " is a typo the
    // server would store forever, since nothing here can rename it afterwards by itself.
    expect(server.createPlaylist).toHaveBeenCalledWith("Road trip");
    expect(made?.id).toBe("p9");
    // Opened, not merely listed: a new playlist with no screen behind the tap reads as a no-op.
    expect(server.playlist).toHaveBeenCalledWith("p9");
    expect(library.playlist?.id).toBe("p9");
    expect(library.playlists.map((row) => row.id)).toContain("p9");
  });

  it("refuses a name that is only space, and asks the server for nothing", async () => {
    const server = fake();
    const library = new Library();
    library.attach(server, { refresh: false });

    expect(await library.createPlaylist("   ")).toBeNull();
    expect(server.createPlaylist).not.toHaveBeenCalled();
    expect(library.error).toBe("A playlist needs a name");
  });

  it("re-reads the server after an edit, so the screen is never a local guess", async () => {
    const server = fake();
    const library = new Library();
    library.attach(server, { refresh: false });
    await library.openPlaylist("p1");
    (server.playlist as ReturnType<typeof vi.fn>).mockClear();
    (server.playlists as ReturnType<typeof vi.fn>).mockClear();

    expect(await library.editPlaylist({ add: "s1" })).toBe(true);

    expect(server.updatePlaylist).toHaveBeenCalledWith("p1", { add: "s1" });
    // Both screens follow the write: the open list and the index behind the tab.
    expect(server.playlist).toHaveBeenCalledWith("p1");
    expect(server.playlists).toHaveBeenCalledTimes(1);
  });

  it("reads a playlist by id without replacing a different open detail", async () => {
    const target = { id: "p2", name: "Other list", entry: [{ id: "s2", title: "Song 2" }] } as Playlist;
    const server = fake({ playlist: vi.fn(async (id: string) => id === "p2" ? target : { id, name: `List ${id}`, entry: [] }) });
    const library = new Library();
    library.attach(server, { refresh: false });
    await library.openPlaylist("p1");

    const read = await library.readPlaylistById("p2");

    expect(server.playlist).toHaveBeenLastCalledWith("p2");
    expect(read).toEqual(target);
    expect(library.playlist?.id).toBe("p1");
  });

  it("treats an omitted entry on a successfully fetched empty playlist as an empty list", async () => {
    const server = fake({ playlist: vi.fn(async (id: string) => ({ id, name: "Empty" }) as Playlist) });
    const library = new Library();
    library.attach(server, { refresh: false });

    const read = await library.readPlaylistById("p-empty");

    expect(read?.entry).toEqual([]);
    expect(library.error).toBeNull();
  });

  it("keeps the screen as it was when the server refuses the edit", async () => {
    const server = fake({
      updatePlaylist: vi.fn(async () => {
        throw new Error("That song is already in the playlist");
      }),
    });
    const library = new Library();
    library.attach(server, { refresh: false });
    await library.openPlaylist("p1");
    const before = library.playlist;
    (server.playlist as ReturnType<typeof vi.fn>).mockClear();

    expect(await library.editPlaylist({ add: "s1" })).toBe(false);
    expect(library.error).toBe("That song is already in the playlist");
    // Nothing re-read: a refusal changed nothing, so there is nothing new to show.
    expect(server.playlist).not.toHaveBeenCalled();
    expect(library.playlist).toBe(before);
  });
});

/* ---- what this device remembers ------------------------------------------------------------
 *
 * The other half of the contract: an attach paints the last sync and then refreshes it. The
 * assertions are about order and about what reaches the folder, not about markup.
 */

function device(snapshot: unknown | null) {
  const calls: { command: string; args: Record<string, unknown> | undefined }[] = [];
  const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "cache_get") return snapshot === null ? null : JSON.stringify(snapshot);
    return null;
  });
  return { invoke, calls };
}

function saved(ids: string[]) {
  return {
    version: 1,
    savedAt: 5,
    listType: "alphabeticalByName",
    albums: ids.map(album),
    albumsDone: true,
    artists: [],
    playlists: [],
    songs: [],
    starred: EMPTY_RESULTS,
    starredIds: [],
  };
}

describe("the library opens from this device", () => {
  it("paints the saved snapshot, then replaces it with what the server has", async () => {
    const server = fake({
      albums: vi.fn(async () => page(["n1", "n2"], 0, false)),
    });
    const { invoke } = device(saved(["c1", "c2"]));
    const library = new Library();

    library.attach(server, { accountId: "acc_1", invoke });
    await vi.waitFor(() => expect(library.albums.map((entry) => entry.id)).toEqual(["n1", "n2"]));
    expect(library.syncing).toBe(false);
    expect(library.fromDevice).toBe(false);
  });

  it("writes the snapshot after a sync, under the signed-in account", async () => {
    const server = fake({ albums: vi.fn(async () => page(["n1"], 0, false)) });
    const { invoke, calls } = device(null);
    const library = new Library();

    library.attach(server, { accountId: "acc_1", invoke });
    await vi.waitFor(() => expect(calls.some((call) => call.command === "cache_put")).toBe(true));

    const put = calls.find((call) => call.command === "cache_put");
    expect(put?.args?.["accountId"]).toBe("acc_1");
    const written = JSON.parse(String(put?.args?.["value"]));
    expect(written.albums.map((entry: Album) => entry.id)).toEqual(["n1"]);
  });

  it("reports a refused cache write without claiming a new saved copy, then recovers", async () => {
    let full = true;
    const invoke = vi.fn(async (command: string) => {
      if (command === "cache_put" && full) throw new Error("No space left on device");
      return null;
    });
    const library = new Library();
    library.attach(fake(), { accountId: "acc_1", invoke, refresh: false });
    library.savedAt = 5;
    await library.save();
    expect(library.savedAt).toBe(5);
    expect(library.error).toContain("could not save the library for offline use");
    full = false;
    await library.save();
    expect(library.savedAt).toBeGreaterThan(5);
    expect(library.error).toBeNull();
  });

  it("keeps the wall when the refresh fails, and only errors with nothing to show", async () => {
    const offline = fake({
      albums: vi.fn(async () => {
        throw new Error("Could not reach the server");
      }),
      artists: vi.fn(async () => {
        throw new Error("Could not reach the server");
      }),
      playlists: vi.fn(async () => {
        throw new Error("Could not reach the server");
      }),
      starred: vi.fn(async () => {
        throw new Error("Could not reach the server");
      }),
    });
    const { invoke } = device(saved(["c1"]));
    const library = new Library();

    library.attach(offline, { accountId: "acc_1", invoke });
    // The snapshot is on the wall first; the failed refresh is what has to leave it alone.
    await vi.waitFor(() => expect(library.fromDevice).toBe(true));
    await vi.waitFor(() => expect(library.syncing).toBe(false));
    expect(library.albums.map((entry) => entry.id)).toEqual(["c1"]);
    expect(library.error).toBeNull();

    const empty = new Library();
    empty.attach(offline, {});
    // With nothing on the device there is nothing to fall back to, so the failure is the screen.
    await vi.waitFor(() => expect(empty.error).toBe("Could not reach the server"));
  });

  it("asks the device for artwork before the network, and fetches what is missing", async () => {
    const server = fake({ cover: vi.fn(async () => "https://music.example/cover?id=al-1&size=300") });
    const { invoke, calls } = device(null);
    const library = new Library();
    library.attach(server, { accountId: "acc_1", invoke, refresh: false });

    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      calls.push({ command, args });
      if (command === "art_cached") return null;
      if (command === "art_keep") return "http://127.0.0.1:9/art/al-1-1-300.img";
      return null;
    });

    expect(await library.rememberCover("al-1", 300)).toBe("http://127.0.0.1:9/art/al-1-1-300.img");
    expect(server.cover).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(library.covers["al-1"]).toBe("http://127.0.0.1:9/art/al-1-1-300.img"));
    expect(calls.some((call) => call.command === "art_keep")).toBe(true);
  });

  it("fills the display map from the server when the device cannot keep the artwork", async () => {
    const server = fake({ cover: vi.fn(async () => "https://music.example/cover?id=al-1&size=300") });
    const { invoke } = device(null);
    const library = new Library();
    library.attach(server, { accountId: "acc_1", invoke, refresh: false });

    invoke.mockImplementation(async (command: string) => {
      if (command === "art_cached") return null;
      if (command === "art_keep") throw new Error("The artwork could not be fetched");
      return null;
    });

    expect(await library.rememberCover("al-1", 300)).toBe("https://music.example/cover?id=al-1&size=300");
    expect(library.covers["al-1"]).toBe("https://music.example/cover?id=al-1&size=300");
    expect(server.cover).toHaveBeenCalledWith("al-1", 300);
  });

  it("asks for the fullscreen cover at its own size without touching the wall's 300 px map", async () => {
    const server = fake({ cover: vi.fn(async () => "https://music.example/cover?id=al-1&size=640") });
    const { invoke, calls } = device(null);
    const library = new Library();
    library.attach(server, { accountId: "acc_1", invoke, refresh: false });

    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      calls.push({ command, args });
      if (command === "art_cached") return null;
      if (command === "art_keep") return "http://127.0.0.1:9/art/al-1-1-640.img";
      return null;
    });

    expect(await library.rememberCover("al-1", 640)).toBe("http://127.0.0.1:9/art/al-1-1-640.img");
    expect(library.covers["al-1"]).toBeUndefined();
    expect(calls.some((call) => call.command === "art_keep" && call.args?.["size"] === 640)).toBe(true);
    expect(await library.rememberCover("al-1", 640)).toBe("http://127.0.0.1:9/art/al-1-1-640.img");
    expect(server.cover).not.toHaveBeenCalled();
  });
});

/* ---- the screens behind the walls ----------------------------------------------------------
 *
 * A wall you can read but not touch is not an offline library: every album card's play, queue
 * and keep button asks for the album's tracks first. These tests are about that second hop.
 */

describe("opening one thing with no server", () => {
  const saved = {
    version: 1,
    savedAt: 9,
    listType: "alphabeticalByName",
    albums: [album("al-1")],
    albumsDone: false,
    artists: [],
    playlists: [],
    songs: [],
    starred: EMPTY_RESULTS,
    starredIds: [],
    details: {
      albums: { "al-1": { id: "al-1", name: "Held Album", song: [{ id: "s1", title: "One" }, { id: "s2", title: "Two" }] } },
      artists: {},
      playlists: {},
    },
  };

  function deviceWith(snapshot: unknown | null) {
    const calls: { command: string; args: Record<string, unknown> | undefined }[] = [];
    const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      calls.push({ command, args });
      if (command === "cache_get") return snapshot === null ? null : JSON.stringify(snapshot);
      return null;
    });
    return { invoke, calls };
  }

  it.each(["unreachable", "rate-limited"])("opens the copy this device holds when the server is %s", async (failure) => {
    const server = fake({
      album: vi.fn(async () => {
        if (failure === "rate-limited") throw new SubsonicError(10, "Rate limit exceeded", "getAlbum");
        throw new Error("Could not reach https://music.example.com");
      }),
    });
    const { invoke } = deviceWith(saved);
    const library = new Library();
    library.attach(server, { accountId: "acc_1", invoke, refresh: false });
    // `refresh: false` keeps the fake free of the sync; the snapshot still has to be read, so
    // it is read here the way resume would read it.
    await library.resume();

    const open = await library.openAlbum("al-1");
    expect(open?.name).toBe("Held Album");
    expect(open?.song?.map((song) => song.id)).toEqual(["s1", "s2"]);
    expect(library.album?.name).toBe("Held Album");
    expect(library.detailFromDevice).toBe(true);
    expect(library.error).toBeNull();
  });

  it("opens a saved detail before the server responds and then paints the fresh detail", async () => {
    let finish!: (answer: Album) => void;
    const pending = new Promise<Album>((resolve) => { finish = resolve; });
    const { invoke } = deviceWith(saved);
    const library = new Library();
    library.attach(fake({ album: () => pending }), { accountId: "acc_1", invoke, refresh: false });
    await library.resume();

    const opening = library.openAlbum("al-1");
    try {
      expect(library.album?.name).toBe("Held Album");
      expect(library.loadingDetail).toBe(false);
    } finally {
      finish({ ...album("al-1"), name: "Fresh Album", song: [] });
    }
    await opening;
    expect(library.album?.name).toBe("Fresh Album");
  });

  it("still reports a refusal from the server", async () => {
    const server = fake({
      album: vi.fn(async () => {
        throw new SubsonicError(70, "Album not found", "getAlbum");
      }),
    });
    const { invoke } = deviceWith(saved);
    const library = new Library();
    library.attach(server, { accountId: "acc_1", invoke, refresh: false });
    await library.resume();

    await library.openAlbum("al-1");
    expect(library.album).toBeNull();
    expect(library.error).toBe("Album not found");
    expect(library.detailFromDevice).toBe(false);
  });

  it("retries the screen that failed, not the wall behind it", async () => {
    let attempt = 0;
    const server = fake({
      album: vi.fn(async (id: string) => {
        attempt += 1;
        if (attempt === 1) throw new Error("Could not reach https://music.example.com");
        return { ...album(id), name: "Answered", song: [] } as Album;
      }),
    });
    const library = new Library();
    library.attach(server, { accountId: "acc_1", refresh: false });

    expect(await library.openAlbum("al-7")).toBeNull();
    expect(library.failedDetail).toEqual({ kind: "album", id: "al-7" });

    expect(await library.retryFailed()).toBe(true);
    expect(library.album?.name).toBe("Answered");
    expect(library.failedDetail).toBeNull();
    expect(library.error).toBeNull();
  });

  it("has nothing to fall back to for an album it never opened", async () => {
    const server = fake({
      album: vi.fn(async () => {
        throw new Error("Could not reach https://music.example.com");
      }),
    });
    const { invoke } = deviceWith(saved);
    const library = new Library();
    library.attach(server, { accountId: "acc_1", invoke, refresh: false });
    await library.resume();

    expect(await library.openAlbum("al-2")).toBeNull();
    expect(library.error).toBe("Could not reach https://music.example.com");
  });

  it("keeps the wall on screen when a reset fails with no connection", async () => {
    // "Try again" on an offline wall resets the album list first, so a failed request used to
    // leave a blank library — the device copy is what has to come back.
    let alive = true;
    const server = fake({
      albums: vi.fn(async () => {
        if (!alive) throw new Error("Could not reach https://music.example.com");
        return page(["al-1"]);
      }),
      artists: vi.fn(async () => {
        if (!alive) throw new Error("Could not reach https://music.example.com");
        return [] as Artist[];
      }),
      playlists: vi.fn(async () => {
        if (!alive) throw new Error("Could not reach https://music.example.com");
        return [] as Playlist[];
      }),
      starred: vi.fn(async () => {
        if (!alive) throw new Error("Could not reach https://music.example.com");
        return EMPTY_RESULTS;
      }),
      randomSongs: vi.fn(async () => {
        if (!alive) throw new Error("Could not reach https://music.example.com");
        return [];
      }),
    });
    const { invoke } = deviceWith(saved);
    const library = new Library();
    library.attach(server, { accountId: "acc_1", invoke, refresh: false });
    await library.restore();
    expect(library.albums.map((entry) => entry.id)).toEqual(["al-1"]);

    alive = false;
    await library.loadAlbums({ reset: true });

    expect(library.albums.map((entry) => entry.id)).toEqual(["al-1"]);
    expect(library.error).toContain("Could not reach");
  });

  it("remembers what it opened, and writes it once for a run of opens", async () => {
    const server = fake({ album: vi.fn(async (id: string) => ({ ...album(id), name: `Full ${id}`, song: [] }) as Album) });
    const { invoke, calls } = deviceWith(null);
    const library = new Library();
    library.attach(server, { accountId: "acc_1", invoke, refresh: false });

    await library.openAlbum("al-1");
    await library.openAlbum("al-2");

    expect(Object.keys(library.snapshot().details?.albums ?? {}).sort()).toEqual(["al-1", "al-2"]);
    await vi.waitFor(() => expect(calls.filter((call) => call.command === "cache_put")).toHaveLength(1));
    const put = calls.find((call) => call.command === "cache_put");
    const written = JSON.parse(String(put?.args?.["value"]));
    expect(written.details.albums["al-1"].name).toBe("Full al-1");
  });
});

describe("independent library refreshes", () => {
  it("waits for one song request shared by the Songs tab and header shuffle", async () => {
    let release!: (songs: {id:string;title:string}[]) => void;
    const server = fake({randomSongs: vi.fn(() => new Promise<{id:string;title:string}[]>(resolve => {release=resolve;}))});
    const library = new Library(); library.attach(server,{refresh:false});
    const first=library.loadSongs(), second=library.loadSongs();
    await vi.waitFor(()=>expect(server.randomSongs).toHaveBeenCalledTimes(1));
    release([{id:"s1",title:"One"}]);
    expect(await Promise.all([first,second])).toEqual([true, true]);
    expect(library.songs.map(song=>song.id)).toEqual(["s1"]);
  });

  it("reports whether a remote song request verified server availability", async () => {
    const server = fake({
      randomSongs: vi.fn()
        .mockResolvedValueOnce([{ id: "s1", title: "Remote song" }])
        .mockRejectedValueOnce(new Error("Server unreachable")),
    });
    const library = new Library();
    library.attach(server, { refresh: false });

    expect(await library.loadSongs(true)).toBe(true);
    expect(await library.loadSongs(true)).toBe(false);
    expect(library.songs.map((song) => song.id)).toEqual(["s1"]);
  });

  it("refreshes playlists and songs before a slow album catalogue finishes", async () => {
    let release!: () => void;
    const wait=new Promise<void>(resolve=>{release=resolve;});
    const server=fake({albums:vi.fn(async()=>{await wait;return page([]);}),playlists:vi.fn(async()=>[{id:"fresh",name:"New playlist"}]),randomSongs:vi.fn(async()=>[{id:"new",title:"New song"}])});
    const library=new Library();library.attach(server,{refresh:false});
    library.playlists=[{id:"stale",name:"Old playlist"}];library.songs=[{id:"old",title:"Old song"}];
    const syncing=library.sync();
    await vi.waitFor(()=>expect(library.playlists[0]?.id).toBe("fresh"));
    expect(library.songs[0]?.id).toBe("new");
    expect(library.syncing).toBe(true);
    release();await syncing;
  });

  it("still loads playlists if album paging fails", async () => {
    const server=fake({albums:vi.fn(async()=>{throw new Error("Album request failed");}),playlists:vi.fn(async()=>[{id:"p",name:"My playlist"}])});
    const library=new Library();library.attach(server,{refresh:false});await library.sync();
    expect(library.playlists[0]?.id).toBe("p");
  });

  it("retains cached playlists and exposes a refresh failure", async () => {
    const server=fake({playlists:vi.fn(async()=>{throw new Error("Server unreachable");})});
    const library=new Library();library.attach(server,{refresh:false});library.playlists=[{id:"p",name:"Saved playlist"}];
    await library.loadPlaylists(true);
    expect(library.playlists[0]?.name).toBe("Saved playlist");
    expect(library.playlistsError).toBe("Server unreachable");
  });

  it("fetches full offline collections without changing the open page", async () => {
    const server=fake({playlist:vi.fn(async id=>({id,name:"Mix",entry:[{id:"s1",title:"One"}]}))});
    const library=new Library();library.attach(server,{refresh:false});
    expect((await library.offlinePlaylist("p")).entry?.[0]?.id).toBe("s1");
    expect(library.playlist).toBeNull();
    expect(library.snapshot().details?.playlists["p"]?.entry?.[0]?.id).toBe("s1");
    await library.offlineAlbum("a");expect(library.album).toBeNull();
  });
});

describe("play history cache", () => {
  const AS_OF = 1_000_000;
  const historyOf = (lastPlayed: Record<string, number> = {}): PlayHistory => ({ asOf: AS_OF, lastPlayed });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("answers availability from support and cache without fetching", () => {
    const history = vi.fn(async () => historyOf());
    const plain = fake({ history, historySupport: () => "plain" });
    const library = new Library();
    library.attach(plain, { refresh: false });
    expect(library.historyAvailability()).toEqual({ state: "plain", reason: HISTORY_REASONS.plain });
    expect(library.historyAvailability(true)).toEqual({ state: "offline", reason: HISTORY_REASONS.offline });

    const outdated = fake({ history, historySupport: () => "outdated" });
    const old = new Library();
    old.attach(outdated, { refresh: false });
    expect(old.historyAvailability()).toEqual({ state: "outdated", reason: HISTORY_REASONS.outdated });
    expect(old.historyAvailability(true)).toEqual({ state: "offline", reason: HISTORY_REASONS.offline });
    expect(history).not.toHaveBeenCalled();
  });

  it("stays available offline once a history is cached", async () => {
    const history = vi.fn(async () => historyOf({ "1": AS_OF - 10 }));
    const server = fake({ history, historySupport: () => "available" });
    const library = new Library();
    library.attach(server, { refresh: false });
    await library.loadHistory();
    expect(library.historyAvailability(true)).toEqual({ state: "available", reason: "" });
  });

  it("reuses a history read for ten minutes and advances its clock", async () => {
    expect(HISTORY_FRESH_MS).toBe(600_000);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(1_000_000_000));
    const history = vi.fn(async () => historyOf({ "1": AS_OF - 100 }));
    const server = fake({ history, historySupport: () => "available" });
    const library = new Library();
    library.attach(server, { refresh: false });

    const first = await library.loadHistory();
    expect(first).toEqual({ history: historyOf({ "1": AS_OF - 100 }), now: AS_OF });

    vi.setSystemTime(new Date(1_000_000_000 + 9 * 60_000));
    const second = await library.loadHistory();
    expect(history).toHaveBeenCalledTimes(1);
    expect(second.now).toBe(AS_OF + 540);
  });

  it("refreshes after ten minutes and refuses to pass stale history off as fresh", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(1_000_000_000));
    const history = vi.fn()
      .mockResolvedValueOnce(historyOf({ "1": AS_OF - 100 }))
      .mockRejectedValueOnce(new Error("server down"));
    const server = fake({ history, historySupport: () => "available" });
    const library = new Library();
    library.attach(server, { refresh: false });

    await library.loadHistory();
    vi.setSystemTime(new Date(1_000_000_000 + 10 * 60_000));
    await expect(library.loadHistory()).rejects.toThrow("server down");
    expect(history).toHaveBeenCalledTimes(2);
  });

  it("serves an old cache offline but rejects a library with no history offline", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(1_000_000_000));
    const history = vi.fn(async () => historyOf({ "1": AS_OF - 100 }));
    const server = fake({ history, historySupport: () => "available" });
    const library = new Library();
    library.attach(server, { refresh: false });
    await library.loadHistory();

    vi.setSystemTime(new Date(1_000_000_000 + 2 * 60 * 60_000));
    const offline = await library.loadHistory(true);
    expect(offline).toEqual({ history: historyOf({ "1": AS_OF - 100 }), now: AS_OF + 7200 });
    expect(history).toHaveBeenCalledTimes(1);

    const fresh = new Library();
    fresh.attach(server, { refresh: false });
    await expect(fresh.loadHistory(true)).rejects.toThrow(HISTORY_REASONS.offline);
  });

  it("shares one in-flight history read between concurrent callers", async () => {
    let resolve!: (value: PlayHistory) => void;
    const history = vi.fn(() => new Promise<PlayHistory>((done) => { resolve = done; }));
    const server = fake({ history, historySupport: () => "available" });
    const library = new Library();
    library.attach(server, { refresh: false });

    const first = library.loadHistory();
    const second = library.loadHistory();
    expect(history).toHaveBeenCalledTimes(1);
    resolve(historyOf({ "1": AS_OF - 50 }));
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b);
    expect(a.now).toBe(AS_OF);
  });

  it("drops a stale history response after the account changed", async () => {
    let resolveOld!: (value: PlayHistory) => void;
    const oldHistory = vi.fn(() => new Promise<PlayHistory>((done) => { resolveOld = done; }));
    const serverA = fake({ history: oldHistory, historySupport: () => "available" });
    const newHistory = vi.fn(async () => historyOf({ "2": AS_OF - 20 }));
    const serverB = fake({ history: newHistory, historySupport: () => "available" });
    const library = new Library();
    library.attach(serverA, { refresh: false });
    const pending = library.loadHistory().catch((error: unknown) => error);

    library.attach(serverB, { refresh: false });
    resolveOld(historyOf({ "1": AS_OF - 10 }));
    expect(await pending).toEqual(new Error(HISTORY_CHANGED_MESSAGE));
    expect(library.historyAvailability(true)).toEqual({ state: "offline", reason: HISTORY_REASONS.offline });

    const next = await library.loadHistory();
    expect(newHistory).toHaveBeenCalledTimes(1);
    expect(next.history).toEqual(historyOf({ "2": AS_OF - 20 }));
  });

  it("forgets the cached history on detach and account switch", async () => {
    const history = vi.fn(async () => historyOf({ "1": 900 }));
    const server = fake({ history, historySupport: () => "available" });
    const library = new Library();
    library.attach(server, { refresh: false });
    await library.loadHistory();

    library.detach();
    expect(library.historyAvailability(true)).toEqual({ state: "offline", reason: HISTORY_REASONS.offline });
    library.attach(server, { refresh: false });
    expect(library.historyAvailability(true)).toEqual({ state: "offline", reason: HISTORY_REASONS.offline });
    await library.loadHistory();
    expect(history).toHaveBeenCalledTimes(2);

    library.attach(fake({ history, historySupport: () => "available" }), { refresh: false });
    expect(library.historyAvailability(true)).toEqual({ state: "offline", reason: HISTORY_REASONS.offline });
  });

  it("patches the cached history for the song that just scrobbled", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(1_000_000_000));
    const history = vi.fn(async () => historyOf({ "1": AS_OF - 100 }));
    const server = fake({ history, historySupport: () => "available" });
    const library = new Library();
    library.attach(server, { refresh: false });
    const loaded = await library.loadHistory();

    vi.setSystemTime(new Date(1_000_000_000 + 60_000));
    library.noteScrobble("s-new");
    const after = await library.loadHistory();
    expect(after.history.lastPlayed).toEqual({ "1": AS_OF - 100, "s-new": AS_OF + 60 });
    expect(after.now).toBe(AS_OF + 60);
    expect(history).toHaveBeenCalledTimes(1);
    expect(filterUnheard([{ id: "s-new" }], "week", after.now, after.history)).toEqual([]);
    expect(loaded.history.lastPlayed).toEqual({ "1": AS_OF - 100 });
  });

  it("records a play on this device even before any history was read", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(1_000_000_000));
    const history = vi.fn(async () => historyOf({ "1": 900 }));
    const server = fake({ history, historySupport: () => "available" });
    const library = new Library();
    library.attach(server, { refresh: false });

    library.noteScrobble("s-new");
    expect(library.historyAvailability(true)).toEqual({ state: "available", reason: "" });
    const offline = await library.loadHistory(true);
    expect(offline.history.lastPlayed).toEqual({ "s-new": AS_OF });
    expect(history).not.toHaveBeenCalled();
  });

  it("merges a play recorded before any read with the server's history", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(1_000_000_000));
    const history = vi.fn(async () => historyOf({ "1": 900 }));
    const server = fake({ history, historySupport: () => "available" });
    const library = new Library();
    library.attach(server, { refresh: false });

    library.noteScrobble("s-new");
    const loaded = await library.loadHistory();
    expect(history).toHaveBeenCalledTimes(1);
    expect(loaded.history.lastPlayed).toEqual({ "1": 900, "s-new": AS_OF });
    expect(loaded.now).toBe(AS_OF);
  });

  it("does not enable shuffle rules on a server with no history extension", () => {
    const library = new Library();
    library.attach(fake({ historySupport: () => "plain" }), { refresh: false });
    library.noteScrobble("s-new");
    expect(library.historyAvailability()).toEqual({ state: "plain", reason: HISTORY_REASONS.plain });
    expect(library.snapshot().history).toBeUndefined();
  });

  it("writes history into the snapshot and restores it for an offline launch", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(1_000_000_000));
    let stored: string | null = null;
    const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      if (command === "cache_get") return stored;
      if (command === "cache_put") stored = String(args?.["value"] ?? "");
      return null;
    });
    const server = fake({ history: vi.fn(async () => historyOf({ "1": AS_OF - 100 })), historySupport: () => "available" });
    const library = new Library();
    library.attach(server, { accountId: "acc_1", invoke, refresh: false });
    await library.loadHistory();
    vi.setSystemTime(new Date(1_000_000_000 + 60_000));
    library.noteScrobble("s-new");
    await library.save();
    expect(library.snapshot().history).toMatchObject({ fetchedAt: 1_000_000_000, lastPlayed: { "s-new": AS_OF + 60 } });
    library.detach();

    vi.setSystemTime(new Date(1_000_000_000 + 120_000));
    const offline = new Library();
    offline.attach(fake({ history: vi.fn(async () => null), historySupport: () => "available" }), { accountId: "acc_1", invoke, refresh: false });
    await offline.restore();
    expect(offline.historyAvailability(true)).toEqual({ state: "available", reason: "" });
    const restored = await offline.loadHistory(true);
    expect(restored.history.lastPlayed).toEqual({ "1": AS_OF - 100, "s-new": AS_OF + 60 });
    expect(restored.now).toBe(AS_OF + 120);
  });
});

describe("writes accepted on this device", () => {
  it("keeps a like when the network drops, coalesces toggles, and replays it on reconnect", async () => {
    let offline = true;
    const serverStars = new Set<string>();
    const star = vi.fn(async (id: string) => {
      if (offline) throw new TransportError("The server is unreachable");
      serverStars.add(id);
    });
    const unstar = vi.fn(async (id: string) => {
      if (offline) throw new TransportError("The server is unreachable");
      serverStars.delete(id);
    });
    const starred = vi.fn(async () => ({
      artists: [],
      albums: [],
      songs: [...serverStars].map((id) => ({ id, title: `Song ${id}` })),
    }));
    const server = fake({ star, unstar, starred });
    const { invoke } = device(null);
    const library = new Library();
    library.attach(server, { accountId: "acc_1", invoke, refresh: false });

    expect(await library.toggleStar("song", "s1")).toBe(true);
    expect(await library.toggleStar("song", "s1")).toBe(false);
    expect(await library.toggleStar("song", "s1")).toBe(true);
    expect(library.starredIds.has("s1")).toBe(true);
    expect(library.pendingCount).toBe(1);
    expect(library.pending).toEqual([{ type: "star", target: "song", id: "s1", on: true }]);
    expect(library.error).toBeNull();

    offline = false;
    await library.flushPending();
    expect(star).toHaveBeenLastCalledWith("s1");
    expect(library.pendingCount).toBe(0);
    expect(library.starredIds.has("s1")).toBe(true);
    expect(library.error).toBeNull();
  });

  it("restores a queued like from the device snapshot", async () => {
    let stored: string | null = null;
    const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      if (command === "cache_get") return stored;
      if (command === "cache_put") stored = String(args?.["value"] ?? "");
      return null;
    });
    const server = fake({
      star: vi.fn(async () => { throw new TransportError("The server is unreachable"); }),
      starred: vi.fn(async () => EMPTY_RESULTS),
    });
    const library = new Library();
    library.attach(server, { accountId: "acc_1", invoke, refresh: false });
    await library.toggleStar("song", "s1");
    await library.save();
    library.detach();

    const restored = new Library();
    restored.attach(fake({ starred: vi.fn(async () => EMPTY_RESULTS) }), { accountId: "acc_1", invoke, refresh: false });
    await restored.restore();
    expect(restored.pendingCount).toBe(1);
    expect(restored.starredIds.has("s1")).toBe(true);
    expect(restored.snapshot().pending).toEqual([{ type: "star", target: "song", id: "s1", on: true }]);
  });

  it("drops and reverts a queued like when the server refuses it", async () => {
    let offline = true;
    const server = fake({
      star: vi.fn(async () => {
        if (offline) throw new TransportError("The server is unreachable");
        throw new SubsonicError(70, "That song is gone");
      }),
      starred: vi.fn(async () => EMPTY_RESULTS),
    });
    const library = new Library();
    library.attach(server, { refresh: false });

    await library.toggleStar("song", "s1");
    expect(library.pendingCount).toBe(1);
    offline = false;
    await library.flushPending();
    expect(library.pendingCount).toBe(0);
    expect(library.error).toBe("That song is gone");
    expect(library.starredIds.has("s1")).toBe(false);
  });

  it("keeps a new playlist and its songs on this device, then replays both in order", async () => {
    let offline = true;
    const updatePlaylist = vi.fn(async () => {
      if (offline) throw new TransportError("The server is unreachable");
    });
    const server = fake({
      createPlaylist: vi.fn(async (name: string) => {
        if (offline) throw new TransportError("The server is unreachable");
        return { id: "real1", name, entry: [] };
      }),
      updatePlaylist,
      playlist: vi.fn(async (id: string) => ({
        id, name: "Road trip", entry: [{ id: "s1", title: "Song 1" }], songCount: 1,
      })),
      playlists: vi.fn(async () => [{ id: "real1", name: "Road trip", songCount: 1 }]),
    });
    const { invoke } = device(null);
    const library = new Library();
    library.attach(server, { accountId: "acc_1", invoke, refresh: false });
    library.songs = [{ id: "s1", title: "Song 1" }];

    const made = await library.createPlaylist("Road trip");
    expect(made?.id).toMatch(/^pending-playlist-/);
    expect(library.playlist?.id).toBe(made?.id);
    expect(library.pendingCount).toBe(1);

    expect(await library.editPlaylistById(made!.id, { add: "s1" })).toBe(true);
    expect(updatePlaylist).not.toHaveBeenCalled();
    expect(library.playlist?.entry?.map((song) => song.id)).toEqual(["s1"]);
    expect(library.pendingCount).toBe(2);

    // A server list refresh while offline keeps the locally-made playlist, and opening it or
    // refreshing its detail does not ask the server for an id it cannot know.
    await library.loadPlaylists(true);
    expect(library.playlists.some((entry) => entry.id === made!.id)).toBe(true);
    expect(await library.openPlaylist(made!.id)).toMatchObject({ id: made!.id });
    await library.refreshPlaylist(made!.id);
    expect(library.error).toBeNull();
    expect(library.playlist?.entry?.map((song) => song.id)).toEqual(["s1"]);

    offline = false;
    await library.flushPending();
    expect(server.createPlaylist).toHaveBeenCalledWith("Road trip");
    expect(updatePlaylist).toHaveBeenCalledWith("real1", { add: "s1" });
    expect(library.pendingCount).toBe(0);
    expect(library.playlist?.id).toBe("real1");
    expect(library.playlist?.entry?.map((song) => song.id)).toEqual(["s1"]);
    expect(library.error).toBeNull();
  });

  it("keeps a queued like painted when the liked list refreshes", async () => {
    const server = fake({
      star: vi.fn(async () => { throw new TransportError("The server is unreachable"); }),
      starred: vi.fn(async () => EMPTY_RESULTS),
    });
    const library = new Library();
    library.attach(server, { refresh: false });
    library.songs = [{ id: "s1", title: "Song 1" }];

    expect(await library.toggleStar("song", "s1")).toBe(true);
    expect(library.pendingCount).toBe(1);
    await library.loadStarred(true);
    expect(library.starredIds.has("s1")).toBe(true);
    expect(library.starred.songs.map((song) => song.id)).toEqual(["s1"]);
  });

  it("leaves ambiguous restore writes for reconciliation rather than replaying them", async () => {
    const updatePlaylist = vi.fn(async () => { throw new TransportError("Lost response"); });
    const library = new Library();
    library.attach(fake({ updatePlaylist }), { refresh: false });
    expect(await library.restorePlaylistStep("p1", { add: "s1" })).toBe(false);
    expect(await library.restorePlaylistStep("p1", { removeIndex: 0 })).toBe(false);
    expect(library.pendingCount).toBe(0);
    await library.flushPending();
    expect(updatePlaylist).toHaveBeenCalledTimes(2);

    expect(await library.editPlaylistById("p1", { add: "s2" })).toBe(true);
    expect(await library.restorePlaylistStep("p1", { removeIndex: 0 })).toBe(false);
    expect(library.pendingCount).toBe(1);
    expect(updatePlaylist).toHaveBeenCalledTimes(3);
  });

  it("keeps queued playlist edits on a refreshed list and reopened detail", async () => {
    let offline = true;
    const server = fake({
      updatePlaylist: vi.fn(async () => {
        if (offline) throw new TransportError("The server is unreachable");
      }),
      playlist: vi.fn(async (id: string) => ({ id, name: "List p1", entry: [], songCount: 0 })),
      playlists: vi.fn(async () => [{ id: "p1", name: "List p1", songCount: 0 }]),
    });
    const library = new Library();
    library.attach(server, { refresh: false });
    library.songs = [{ id: "s2", title: "Song 2" }];
    await library.openPlaylist("p1");

    expect(await library.editPlaylistById("p1", { name: "Renamed" })).toBe(true);
    expect(await library.editPlaylistById("p1", { add: "s2" })).toBe(true);
    expect(library.pendingCount).toBe(2);

    await library.loadPlaylists(true);
    expect(library.playlists.find((entry) => entry.id === "p1")).toMatchObject({
      name: "Renamed", songCount: 1,
    });
    await library.openPlaylist("p1");
    expect(library.playlist).toMatchObject({ name: "Renamed" });
    expect(library.playlist?.entry?.map((song) => song.id)).toEqual(["s2"]);

    offline = false;
    await library.flushPending();
    expect(library.pendingCount).toBe(0);
  });

  it("applies and replays an edit to an existing playlist while offline", async () => {
    let offline = true;
    const updatePlaylist = vi.fn(async () => {
      if (offline) throw new TransportError("The server is unreachable");
    });
    const server = fake({
      updatePlaylist,
      playlist: vi.fn(async (id: string) => ({
        id, name: "List p1",
        entry: offline ? [{ id: "s1", title: "Song 1" }] : [{ id: "s1", title: "Song 1" }, { id: "s2", title: "Song 2" }],
      })),
      playlists: vi.fn(async () => [{ id: "p1", name: "List p1", songCount: 2 }]),
    });
    const { invoke } = device(null);
    const library = new Library();
    library.attach(server, { accountId: "acc_1", invoke, refresh: false });
    library.songs = [{ id: "s2", title: "Song 2" }];
    await library.openPlaylist("p1");

    expect(await library.editPlaylist({ add: "s2" })).toBe(true);
    expect(library.pendingCount).toBe(1);
    expect(library.playlist?.entry?.map((song) => song.id)).toEqual(["s1", "s2"]);
    expect(library.error).toBeNull();

    offline = false;
    await library.flushPending();
    expect(updatePlaylist).toHaveBeenLastCalledWith("p1", { add: "s2" });
    expect(library.pendingCount).toBe(0);
    expect(library.playlist?.entry?.map((song) => song.id)).toEqual(["s1", "s2"]);
  });
});

describe("incognito setting", () => {
  const capable = (overrides: Partial<MusicServer> = {}) =>
    fake({
      incognitoSupport: vi.fn(() => "available" as const),
      incognito: vi.fn(async () => false),
      setIncognito: vi.fn(async (on: boolean) => on),
      ...overrides,
    });

  it("loads the account setting from the server", async () => {
    const server = capable({ incognito: vi.fn(async () => true) });
    const library = new Library();
    library.attach(server, { refresh: false });
    expect(library.incognito).toMatchObject({
      available: true, support: "available", enabled: false, busy: false, error: "",
    });
    expect(library.incognitoSupport()).toBe("available");

    expect(await library.loadIncognito()).toBe(true);
    expect(library.incognito).toMatchObject({
      available: true, support: "available", enabled: true, busy: false, error: "",
    });
    expect(server.incognito).toHaveBeenCalledTimes(1);
  });

  it("updates the setting through the server and clears a previous error", async () => {
    const setIncognito = vi.fn(async (on: boolean) => on);
    const server = capable({ incognito: vi.fn(async () => true), setIncognito });
    const library = new Library();
    library.attach(server, { refresh: false });
    await library.loadIncognito();

    expect(await library.setIncognito(false)).toBe(false);
    expect(setIncognito).toHaveBeenCalledWith(false);
    expect(library.incognito).toMatchObject({ enabled: false, busy: false, error: "" });

    expect(await library.setIncognito(true)).toBe(true);
    expect(setIncognito).toHaveBeenLastCalledWith(true);
    expect(library.incognito.enabled).toBe(true);
  });

  it("drops a stale load response after the account changed", async () => {
    let resolveOld!: (value: boolean | null) => void;
    const oldIncognito = vi.fn(() => new Promise<boolean | null>((done) => { resolveOld = done; }));
    const serverA = capable({ incognito: oldIncognito });
    const newIncognito = vi.fn(async () => false);
    const serverB = capable({ incognito: newIncognito });
    const library = new Library();
    library.attach(serverA, { refresh: false });
    const pending = library.loadIncognito();

    library.attach(serverB, { refresh: false });
    resolveOld(true);
    expect(await pending).toBe(false);
    expect(library.incognito.enabled).toBe(false);
    expect(library.incognito.error).toBe("");

    expect(await library.loadIncognito()).toBe(false);
    expect(newIncognito).toHaveBeenCalledTimes(1);
    expect(library.incognito.enabled).toBe(false);
  });

  it("keeps the previous state and shows an error when saving fails", async () => {
    const server = capable({
      incognito: vi.fn(async () => true),
      setIncognito: vi.fn(async () => { throw new Error("Could not save incognito setting."); }),
    });
    const library = new Library();
    library.attach(server, { refresh: false });
    await library.loadIncognito();

    expect(await library.setIncognito(false)).toBe(true);
    expect(library.incognito).toMatchObject({
      available: true, support: "available", enabled: true, busy: false,
      error: "Could not save incognito setting.",
    });
  });

  it("ignores a second toggle while one is in flight", async () => {
    let resolveSet!: (value: boolean | null) => void;
    const setIncognito = vi.fn(() => new Promise<boolean | null>((done) => { resolveSet = done; }));
    const server = capable({ incognito: vi.fn(async () => true), setIncognito });
    const library = new Library();
    library.attach(server, { refresh: false });
    await library.loadIncognito();

    const first = library.setIncognito(false);
    expect(library.incognito.busy).toBe(true);
    expect(library.incognito.enabled).toBe(true);
    expect(await library.setIncognito(true)).toBe(true);
    expect(setIncognito).toHaveBeenCalledTimes(1);

    resolveSet(false);
    expect(await first).toBe(false);
    expect(library.incognito).toMatchObject({ enabled: false, busy: false, error: "" });
  });

  it("resets on detach and when another account attaches", async () => {
    const server = capable({ incognito: vi.fn(async () => true) });
    const library = new Library();
    library.attach(server, { refresh: false });
    await library.loadIncognito();
    expect(library.incognito.enabled).toBe(true);

    library.detach();
    expect(library.incognito).toMatchObject({
      available: false, support: "plain", enabled: false, busy: false, error: "",
    });

    library.attach(server, { refresh: false });
    expect(library.incognito).toMatchObject({
      available: true, support: "available", enabled: false, busy: false, error: "",
    });
    await library.loadIncognito();
    expect(library.incognito.enabled).toBe(true);

    library.attach(capable({ incognito: vi.fn(async () => false) }), { refresh: false });
    expect(library.incognito).toMatchObject({ enabled: false, error: "" });
  });

  it("reports an older HardlyListening server as outdated instead of failing", async () => {
    const server = capable({
      incognitoSupport: vi.fn(() => "outdated" as const),
      incognito: vi.fn(async () => { throw new Error(INCOGNITO_UPDATE_MESSAGE); }),
      setIncognito: vi.fn(async () => true),
    });
    const library = new Library();
    library.attach(server, { refresh: false });
    expect(library.incognito).toMatchObject({ available: false, support: "outdated" });

    expect(await library.loadIncognito()).toBe(false);
    expect(library.incognito).toMatchObject({
      available: false, support: "outdated", enabled: false, busy: false, error: "",
    });
    expect(await library.setIncognito(true)).toBe(false);
    expect(server.setIncognito).not.toHaveBeenCalled();
  });

  it("hides the control on ordinary Subsonic servers", async () => {
    const server = capable({
      incognitoSupport: vi.fn(() => "plain" as const),
      incognito: vi.fn(async () => null),
    });
    const library = new Library();
    library.attach(server, { refresh: false });
    expect(await library.loadIncognito()).toBe(false);
    expect(library.incognito).toMatchObject({
      available: false, support: "plain", enabled: false, busy: false, error: "",
    });
  });
});

describe("activity shares", () => {
  const summary = { score: 2, up: 3, down: 1, vote: 1, comments: 4 };
  const receipt = {
    id: 5,
    ts: 10,
    pinnedUntil: 20,
    track: { id: 9, title: "Song", artist: "Art" },
    summary,
  };
  const thread = { id: 5, summary, items: [], nextAfter: null };
  const answer = { id: 5, summary };
  const capable = (overrides: Partial<MusicServer> = {}) =>
    fake({
      shareSupport: vi.fn(() => "available" as const),
      shareSong: vi.fn(async () => receipt),
      share: vi.fn(async () => thread),
      reactToShare: vi.fn(async () => answer),
      shareComments: vi.fn(async () => thread),
      commentOnShare: vi.fn(async () => answer),
      likeShareComment: vi.fn(async () => answer),
      ...overrides,
    });

  it("forwards every share read and write to the server", async () => {
    const server = capable();
    const library = new Library();
    library.attach(server, { refresh: false });
    expect(library.shareSupport()).toBe("available");

    expect(await library.shareSong("abc")).toEqual(receipt);
    expect(server.shareSong).toHaveBeenCalledWith("abc");
    expect(await library.share(5)).toEqual(thread);
    expect(server.share).toHaveBeenCalledWith(5);
    expect(await library.reactToShare(5, -1)).toEqual(answer);
    expect(server.reactToShare).toHaveBeenCalledWith(5, -1);
    expect(await library.shareComments(5, 11)).toEqual(thread);
    expect(server.shareComments).toHaveBeenCalledWith(5, 11);
    expect(await library.commentOnShare(5, "hi", 11, true)).toEqual(answer);
    expect(server.commentOnShare).toHaveBeenCalledWith(5, "hi", 11, true);
    expect(await library.likeShareComment(5, 11)).toEqual(answer);
    expect(server.likeShareComment).toHaveBeenCalledWith(5, 11);
  });

  it("drops a stale share answer after the account changed", async () => {
    let resolveOld!: (value: typeof receipt) => void;
    const old = capable({
      shareSong: vi.fn(() => new Promise<typeof receipt>((done) => { resolveOld = done; })),
    });
    const fresh = capable();
    const library = new Library();
    library.attach(old, { refresh: false });
    const pending = library.shareSong("1");

    library.attach(fresh, { refresh: false });
    resolveOld(receipt);
    expect(await pending).toBeNull();
    expect(await library.shareSong("1")).toEqual(receipt);
    expect(fresh.shareSong).toHaveBeenCalledTimes(1);
  });

  it("swallows a stale failure after the account changed", async () => {
    let rejectOld!: (error: Error) => void;
    const old = capable({
      share: vi.fn(() => new Promise<typeof thread>((_, fail) => { rejectOld = fail; })),
    });
    const library = new Library();
    library.attach(old, { refresh: false });
    const pending = library.share(5);

    library.attach(capable(), { refresh: false });
    rejectOld(new Error("late refusal"));
    await expect(pending).resolves.toBeNull();
  });

  it("hides share commands on servers without hardlyShare", async () => {
    const plain = fake();
    const library = new Library();
    library.attach(plain, { refresh: false });
    expect(library.shareSupport()).toBe("plain");
    expect(await library.shareSong("1")).toBeNull();
    expect(await library.share(5)).toBeNull();
    expect(await library.reactToShare(5, 1)).toBeNull();
    expect(await library.shareComments(5, 0)).toBeNull();
    expect(await library.commentOnShare(5, "hi")).toBeNull();
    expect(await library.likeShareComment(5, 11)).toBeNull();
    library.detach();
    expect(library.shareSupport()).toBe("plain");

    const outdated = capable({
      shareSupport: vi.fn(() => "outdated" as const),
      shareSong: vi.fn(async () => { throw new Error(SHARE_UPDATE_MESSAGE); }),
    });
    library.attach(outdated, { refresh: false });
    expect(library.shareSupport()).toBe("outdated");
    await expect(library.shareSong("1")).rejects.toThrow(SHARE_UPDATE_MESSAGE);
  });
});

describe("newly accepted star notifications", () => {
  const STARRED_SONG = { id: "s1", title: "Song one", artist: "Someone", album: "Somewhere" };

  function withSong(server: MusicServer & Record<string, ReturnType<typeof vi.fn>>): Library {
    const library = new Library();
    library.attach(server, { refresh: false });
    library.songs = [
      { ...STARRED_SONG },
      { id: "s2", title: "Song two", artist: "Someone", album: "Somewhere" },
      { id: "s3", title: "Song three", artist: "Someone", album: "Somewhere" },
    ];
    return library;
  }

  it("reports a newly starred song after the server accepts it, not optimistic paint", async () => {
    let releaseStar!: () => void;
    const star = vi.fn(async () => { await new Promise<void>((resolve) => { releaseStar = resolve; }); });
    const server = fake({ star, starred: vi.fn(async () => ({ artists: [], albums: [], songs: [{ ...STARRED_SONG }] })) });
    const library = withSong(server);
    const accepted = vi.fn();
    library.useStarHandler(accepted);

    const toggling = library.toggleStar("song", "s1");
    await vi.waitFor(() => expect(star).toHaveBeenCalledWith("s1"));
    expect(accepted).not.toHaveBeenCalled();
    releaseStar();
    expect(await toggling).toBe(true);
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(accepted).toHaveBeenCalledWith(expect.objectContaining(STARRED_SONG));
  });

  it("never reports unstars, album stars, refusals, queued replays, or existing likes from loading", async () => {
    let offline = false;
    let refuse = false;
    const star = vi.fn(async () => {
      if (offline) throw new TransportError("The server is unreachable");
      if (refuse) throw new SubsonicError(70, "refused");
    });
    const server = fake({
      star,
      starred: vi.fn(async () => ({ artists: [], albums: [], songs: [{ ...STARRED_SONG }] })),
    });
    const library = withSong(server);
    const accepted = vi.fn();
    library.useStarHandler(accepted);

    await library.loadStarred();
    expect(accepted).not.toHaveBeenCalled();

    await library.toggleStar("song", "s1");
    expect(accepted).not.toHaveBeenCalled();

    await library.toggleStar("album", "al1");
    expect(accepted).not.toHaveBeenCalled();

    offline = true;
    await library.toggleStar("song", "s2");
    offline = false;
    await library.flushPending();
    expect(accepted).not.toHaveBeenCalled();

    refuse = true;
    await library.toggleStar("song", "s3");
    expect(accepted).not.toHaveBeenCalled();
  });

  it("does not report a refused star and repaints the old state", async () => {
    const server = fake({
      star: vi.fn(async () => { throw new SubsonicError(70, "That song is gone"); }),
      starred: vi.fn(async () => EMPTY_RESULTS),
    });
    const library = withSong(server);
    const accepted = vi.fn();
    library.useStarHandler(accepted);
    expect(await library.toggleStar("song", "s1")).toBe(false);
    expect(accepted).not.toHaveBeenCalled();
    expect(library.starredIds.has("s1")).toBe(false);
  });
});
