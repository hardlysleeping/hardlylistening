import { describe, expect, it, vi } from "vitest";
import { Library } from "./store.svelte";
import type { Album, MusicServer, Playlist, SearchResults } from "../subsonic";
import type { HardlyPin } from "../hardly/pins";

const EMPTY: SearchResults = { artists: [], albums: [], songs: [] };

function pin(kind: HardlyPin["kind"], target: string, name = ""): HardlyPin {
  return kind === "track"
    ? { kind, target, song: { id: target, title: name || "Song", artist: "Artist" } }
    : { kind, target, name: name || target };
}

function server(overrides: Partial<MusicServer> = {}) {
  return {
    ping: vi.fn(async () => ({ version: "1.16.1", type: "hardlylistening", openSubsonic: true })),
    artists: vi.fn(async () => []),
    artist: vi.fn(async (id: string) => ({ id, name: id })),
    albums: vi.fn(async (options = {}) => ({ albums: [] as Album[], offset: options.offset ?? 0, maybeMore: false })),
    album: vi.fn(async (id: string) => ({ id, name: id, song: [] })),
    randomSongs: vi.fn(async () => []),
    playlists: vi.fn(async () => [] as Playlist[]),
    playlist: vi.fn(async (id: string) => ({ id, name: id, entry: [] })),
    createPlaylist: vi.fn(async (name: string) => ({ id: "p9", name, entry: [] })),
    updatePlaylist: vi.fn(async () => {}),
    search: vi.fn(async () => EMPTY),
    star: vi.fn(async () => {}),
    unstar: vi.fn(async () => {}),
    starred: vi.fn(async () => EMPTY),
    source: vi.fn(async () => ({ url: "stream/1", format: "mp3" })),
    cover: vi.fn(async () => null),
    pinsSupport: vi.fn(() => "available" as const),
    getHardlyPins: vi.fn(async () => [] as HardlyPin[]),
    setHardlyPin: vi.fn(async () => [] as HardlyPin[]),
    ...overrides,
  } as unknown as MusicServer & Record<string, ReturnType<typeof vi.fn>>;
}

describe("library pins", () => {
  it("resets pins on attach and reports support from the server", () => {
    const fake = server();
    const library = new Library();
    library.attach(fake, { refresh: false });
    expect(library.pinsSupported).toBe(true);
    expect(library.pins).toEqual([]);
    expect(fake.getHardlyPins).not.toHaveBeenCalled();
  });

  it("hydrates pins on refresh and toggles through setHardlyPin", async () => {
    const first = [pin("track", "9", "Night Drive"), pin("album", "a".repeat(64), "Drive")];
    const afterPin = [...first, pin("playlist", "favorites", "Favorites")];
    const fake = server({
      getHardlyPins: vi.fn(async () => first),
      setHardlyPin: vi.fn(async () => afterPin),
    });
    const library = new Library();
    library.attach(fake, { refresh: false });

    expect(await library.refreshPins()).toEqual(first);
    expect(library.pins).toEqual(first);
    expect(library.pinsSupported).toBe(true);

    expect(await library.togglePin("playlist", "favorites", true)).toEqual(afterPin);
    expect(fake.setHardlyPin).toHaveBeenCalledWith("playlist", "favorites", true);
    expect(library.pins).toEqual(afterPin);
    expect(library.pinsError).toBe("");
  });

  it("refreshes pins when the session syncs the library", async () => {
    const fake = server({ getHardlyPins: vi.fn(async () => [pin("track", "9")]) });
    const library = new Library();
    library.attach(fake, { refresh: false });
    await library.sync();
    expect(fake.getHardlyPins).toHaveBeenCalled();
    expect(library.pins).toEqual([pin("track", "9")]);
  });

  it("ignores a pin answer that arrives after the account detached", async () => {
    let settle: (pins: HardlyPin[]) => void = () => {};
    const pending = new Promise<HardlyPin[]>((resolve) => { settle = resolve; });
    const fake = server({ getHardlyPins: vi.fn(async () => pending) });
    const library = new Library();
    library.attach(fake, { refresh: false });
    const read = library.refreshPins();
    library.detach();
    settle([pin("track", "9")]);
    expect(await read).toBeNull();
    expect(library.pins).toEqual([]);
    expect(library.pinsSupported).toBe(false);
  });

  it("stays off on a plain server and exposes a pin failure sentence", async () => {
    const plain = server({
      pinsSupport: vi.fn(() => "plain" as const),
      getHardlyPins: undefined,
      setHardlyPin: undefined,
    });
    const library = new Library();
    library.attach(plain, { refresh: false });
    expect(library.pinsSupported).toBe(false);
    expect(await library.refreshPins()).toBeNull();
    expect(await library.togglePin("track", "9", true)).toBeNull();
    expect(library.pins).toEqual([]);

    const failing = server({
      getHardlyPins: vi.fn(async () => { throw new Error("pins are busy"); }),
    });
    library.attach(failing, { refresh: false });
    expect(await library.refreshPins()).toBeNull();
    expect(library.pinsError).toBe("pins are busy");
  });

  it("routes discussion calls through the server and is quiet when absent", async () => {
    const summary = { score: 1, up: 1, down: 0, vote: 1, comments: 0, voters: [] };
    const fake = server({
      socialSupport: vi.fn(() => "available" as const),
      getHardlySocial: vi.fn(async () => ({ kind: "track" as const, target: "9", summary, items: [], nextAfter: null })),
      voteHardlySocial: vi.fn(async () => ({ kind: "track" as const, target: "9", summary })),
      commentHardlySocial: vi.fn(async () => ({ kind: "track" as const, target: "9", summary })),
      likeHardlySocialComment: vi.fn(async () => ({ kind: "track" as const, target: "9", summary })),
    });
    const library = new Library();
    library.attach(fake, { refresh: false });
    expect(library.socialSupport()).toBe("available");
    expect(await library.discussion("track", "9")).toMatchObject({ target: "9", summary });
    expect(fake.getHardlySocial).toHaveBeenCalledWith("track", "9", 0);
    expect(await library.voteDiscussion("track", "9", 1)).toMatchObject({ summary });
    expect(await library.commentDiscussion("track", "9", "hi", 4, false)).toMatchObject({ summary });
    expect(await library.likeDiscussionComment("track", "9", 4)).toMatchObject({ summary });

    const plain = server({ socialSupport: vi.fn(() => "plain" as const) });
    library.attach(plain, { refresh: false });
    expect(library.socialSupport()).toBe("plain");
    expect(await library.discussion("track", "9")).toBeNull();
    expect(await library.voteDiscussion("track", "9", 1)).toBeNull();
    expect(await library.commentDiscussion("track", "9", "hi")).toBeNull();
    expect(await library.likeDiscussionComment("track", "9", 4)).toBeNull();
  });
});
