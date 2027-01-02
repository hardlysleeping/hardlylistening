/* The two ways a playback failure is recorded.
 *
 * Two surfaces draw `player.error` — the shell above the content, the fullscreen player under
 * the title — and both are only as good as this store keeping it. Nothing wrote to it before
 * that was noticed, and a stream that could not be started left the screen unchanged: a Play
 * button that did nothing. So the paths that set it are pinned here.
 */

import { describe, expect, it, vi } from "vitest";
import { PlayerStore } from "./store.svelte";
import { LYRICS_ENABLED } from "./store.svelte";
import type { AudioEngine } from "./engine";
import type { MusicServer, Song } from "../subsonic";

const SONG: Song = { id: "song-1", title: "A song", duration: 200 };

function stubEngine(): AudioEngine {
  return {
    kind: "web",
    ownsQueue: false,
    setSource: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    seekFraction: vi.fn(),
    setVolume: vi.fn(),
    setMuted: vi.fn(),
    setRepeat: vi.fn(),
    preload: vi.fn(),
    recover: vi.fn(),
    destroy: vi.fn(),
  };
}

/** A server that answers, for the tests that are about the order rather than the failure. */
function okServer(): MusicServer {
  return {
    source: vi.fn(async (id: string) => ({ url: `http://stub/${id}` })),
    cover: vi.fn(async () => null),
    lyrics: vi.fn(async () => null),
  } as unknown as MusicServer;
}

/** A server whose stream address cannot be resolved — a deleted file, or JSON where audio is. */
function brokenServer(): MusicServer {
  return {
    source: vi.fn(async () => {
      throw new Error("This track could not be played");
    }),
    cover: vi.fn(async () => null),
    lyrics: vi.fn(async () => null),
  } as unknown as MusicServer;
}

function store(server: MusicServer): { player: PlayerStore; engine: AudioEngine } {
  // The store reads the saved volume at construction; the rest of the tree runs in a browser.
  (globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: () => null,
    setItem: () => {},
  };
  const engine = stubEngine();
  const player = new PlayerStore(engine);
  player.attach(server);
  return { player, engine };
}

describe("a track that will not play", () => {
  it("records why, instead of leaving a Play button that does nothing", async () => {
    const { player, engine } = store(brokenServer());

    await player.playQueue([SONG], 0);

    expect(player.error).toBe("This track could not be played");
    // Nothing was handed to the engine, so there is no address to leak or retry by accident.
    expect(engine.setSource).not.toHaveBeenCalled();
  });

  it("records what the engine itself reports, since that path never touches the server", () => {
    const { player } = store(brokenServer());

    player.engineEvents.error("the file is gone");

    expect(player.error).toBe("the file is gone");
  });

  it("clears a stream error only once playback actually resumes", async () => {
    const { player } = store(okServer());
    await player.playQueue([SONG], 0);
    player.engineEvents.error("Playback failed");
    await player.toggle();
    expect(player.error).toBe("Playback failed");
    player.engineEvents.milestone?.("playing");
    expect(player.error).toBeNull();
    player.engineEvents.error("Playback failed");
    player.error = "Favourite did not save";
    player.engineEvents.milestone?.("playing");
    expect(player.error).toBe("Favourite did not save");
  });

  it("asks the engine to recover when the page or head unit comes back", () => {
    const { player, engine } = store(okServer());

    player.recoverPlayback();

    expect(engine.recover).toHaveBeenCalledTimes(1);
  });
});

describe("system controlled phone volume", () => {
  it("overrides an old zero app volume without replacing the saved preference", () => {
    const writes: Array<[string, string]> = [];
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: (key: string) => key === "hl.player.volume" ? "0" : null,
      setItem: (key: string, value: string) => writes.push([key, value]),
    };
    const engine = stubEngine();
    const player = new PlayerStore(engine);

    expect(player.volume).toBe(0);
    player.useSystemVolume();

    expect(player.volume).toBe(1);
    expect(player.muted).toBe(false);
    expect(engine.setVolume).toHaveBeenLastCalledWith(1);
    expect(engine.setMuted).toHaveBeenLastCalledWith(false);
    expect(writes).toEqual([]);
  });
});

describe("player Like requests", () => {
  it("does not apply a slow Like result to the next track", async () => {
    const { player } = store(okServer());
    const songA = { id: "song-a", title: "A", duration: 100 };
    const songB = { id: "song-b", title: "B", duration: 100 };
    let finishLike!: (liked: boolean) => void;
    player.useLikeHandler(() => new Promise<boolean>((resolve) => {
      finishLike = resolve;
    }));

    await player.playQueue([songA, songB], 0);
    const pendingLike = player.toggleLike();
    expect(player.liked).toBe(true); // optimistic update for A

    await player.playQueue([songA, songB], 1);
    expect(player.track?.id).toBe(songB.id);
    expect(player.liked).toBe(false);

    finishLike(true);
    await pendingLike;

    expect(player.track?.id).toBe(songB.id);
    expect(player.liked).toBe(false);
  });
});

describe("player bookmark requests", () => {
  const BOOKMARK = { song: SONG, position: 42000, comment: "chorus" };

  it("reads the member's bookmarks and reports unsupported servers as null", async () => {
    const bookmarks = vi.fn(async () => [BOOKMARK]);
    const server = {
      source: vi.fn(async (id: string) => ({ url: `http://stub/${id}` })),
      cover: vi.fn(async () => null),
      lyrics: vi.fn(async () => null),
      bookmarks,
    } as unknown as MusicServer;
    const { player } = store(server);

    expect(await player.bookmarks()).toEqual([BOOKMARK]);
    expect(bookmarks).toHaveBeenCalledTimes(1);

    const { player: plain } = store(okServer());
    expect(await plain.bookmarks()).toBeNull();
  });

  it("writes cue seconds as bookmark milliseconds and clears by track id", async () => {
    const createBookmark = vi.fn(async () => {});
    const deleteBookmark = vi.fn(async () => {});
    const server = {
      source: vi.fn(async (id: string) => ({ url: `http://stub/${id}` })),
      cover: vi.fn(async () => null),
      lyrics: vi.fn(async () => null),
      createBookmark,
      deleteBookmark,
    } as unknown as MusicServer;
    const { player } = store(server);

    await player.setBookmark("song-1", 12.3456);
    expect(createBookmark).toHaveBeenCalledWith("song-1", 12346);
    await player.clearBookmark("song-1");
    expect(deleteBookmark).toHaveBeenCalledWith("song-1");

    // A local song has no server bookmark to change.
    await player.setBookmark("ll:aaa", 3);
    await player.clearBookmark("ll:aaa");
    expect(createBookmark).toHaveBeenCalledTimes(1);
    expect(deleteBookmark).toHaveBeenCalledTimes(1);
  });

  it("keeps local cues when the bookmark server fails", async () => {
    const server = {
      source: vi.fn(async (id: string) => ({ url: `http://stub/${id}` })),
      cover: vi.fn(async () => null),
      lyrics: vi.fn(async () => null),
      bookmarks: vi.fn(async () => {
        throw new Error("offline");
      }),
      createBookmark: vi.fn(async () => {
        throw new Error("offline");
      }),
      deleteBookmark: vi.fn(async () => {
        throw new Error("offline");
      }),
    } as unknown as MusicServer;
    const { player } = store(server);

    expect(await player.bookmarks()).toBeNull();
    await expect(player.setBookmark("song-1", 1)).resolves.toBeUndefined();
    await expect(player.clearBookmark("song-1")).resolves.toBeUndefined();
  });
});

describe("cueing without a wait", () => {
  const [a, b, c] = ["a", "b", "c"].map((id) => ({ id, title: id.toUpperCase(), duration: 100 }));

  it("fetches the song that follows while this one plays", async () => {
    /* The press used to be the first thing that asked for bytes. The store now warms the next
       song's address, so the engine can swap a buffer in rather than open a request in silence. */
    const { player, engine } = store(okServer());
    await player.playQueue([a!, b!, c!], 0);
    await vi.waitFor(() => expect(engine.preload).toHaveBeenCalledWith("http://stub/b"));
  });

  it("warms the first song again when repeat-all wraps", async () => {
    const { player, engine } = store(okServer());
    await player.playQueue([a!, b!], 0);
    player.cycleRepeat(); // off -> all
    await player.playQueue([a!, b!], 1);
    await vi.waitFor(() => expect(engine.preload).toHaveBeenLastCalledWith("http://stub/a"));
  });

  it("drops the warm copy when nothing follows", async () => {
    const { player, engine } = store(okServer());
    await player.playQueue([a!, b!], 0);
    await vi.waitFor(() => expect(engine.preload).toHaveBeenCalledWith("http://stub/b"));

    await player.playQueue([a!, b!], 1);
    await vi.waitFor(() => expect(engine.preload).toHaveBeenLastCalledWith(null));
  });

  it("re-warms when the order changes under it", async () => {
    const { player, engine } = store(okServer());
    await player.playQueue([a!, b!, c!], 0);
    await vi.waitFor(() => expect(engine.preload).toHaveBeenCalledWith("http://stub/b"));

    player.moveUpNext(0, 1); // c now follows a
    await vi.waitFor(() => expect(engine.preload).toHaveBeenLastCalledWith("http://stub/c"));
  });

  it("says nothing when the next song's bytes cannot be resolved", async () => {
    const { player } = store(brokenServer());
    await player.playQueue([a!], 0);
    // The failure belongs to the track that was asked for, not to a copy fetched in advance.
    await Promise.resolve();
    expect(player.error).toBe("This track could not be played");
  });
});

describe("phone stream format", () => {
  it("hands the engine's stream options to the server for the current and warmed song", async () => {
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: () => null,
      setItem: () => {},
    };
    const server = okServer();
    const engine = stubEngine();
    engine.streamOptions = { format: "mp3" };
    const player = new PlayerStore(engine);
    player.attach(server);

    await player.playQueue([
      { id: "a", title: "A", duration: 100 },
      { id: "b", title: "B", duration: 100 },
    ], 0);
    await vi.waitFor(() => expect(server.source).toHaveBeenCalledWith("b", { format: "mp3" }));
    expect(server.source).toHaveBeenCalledWith("a", { format: "mp3" });
  });

  it("leaves stream options off when the engine wants the original file", async () => {
    const server = okServer();
    const { player } = store(server);

    await player.playQueue([SONG], 0);

    expect(server.source).toHaveBeenCalledWith(SONG.id);
  });
});

describe("editing the queue", () => {
  const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => ({ id, title: id.toUpperCase(), duration: 100 }));

  it("drops one queued song without moving the playhead", async () => {
    /* The row's `×` calls this. `upNext` is an offset from the playhead into a second list
       (`#order`), so removing from the wrong one, or forgetting the index shift, would play the
       wrong song next — a queue that lies about what is coming. */
    const { player } = store(okServer());
    await player.playQueue([a!, b!, c!, d!], 1);

    expect(player.track?.id).toBe("b");
    expect(player.upNext.map((song) => song.id)).toEqual(["c", "d"]);

    player.removeUpNext(0);

    expect(player.upNext.map((song) => song.id)).toEqual(["d"]);
    expect(player.queue.map((song) => song.id)).toEqual(["a", "b", "d"]);
    expect(player.track?.id).toBe("b");
  });

  it("keeps the playhead and the next song straight when the order is shuffled", async () => {
    /* The plain queue's order is the queue's own numbering, so the index shift on removal looks
       after itself. Under shuffle the order is a permutation: removing a song moves the queue
       position of entries that sit *before* the playhead too, and the playhead is a position in
       the order, not in the queue. Nothing exercised that branch. */
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    const { player } = store(okServer());
    await player.playQueue([a!, b!, c!, d!], 0);
    player.toggleShuffle();
    random.mockRestore();

    // Fixed shuffle: a, then c, d, b.
    expect(player.track?.id).toBe("a");
    expect(player.upNext.map((song) => song.id)).toEqual(["c", "d", "b"]);

    player.removeUpNext(1);

    expect(player.queue.map((song) => song.id)).toEqual(["a", "b", "c"]);
    expect(player.upNext.map((song) => song.id)).toEqual(["c", "b"]);
    expect(player.track?.id).toBe("a");

    // And the order the player now holds still says: next is c, the song that was after d.
    await player.next();

    expect(player.track?.id).toBe("c");
  });

  it("moves an up-next song without touching the playhead or the queue", async () => {
    /* The host's Alt+Arrow reorder writes the order, not the queue: a reorder is not an edit of
       what is queued, it is a different reading of the same list. Removing and re-inserting the
       song would renumber the queue and, with a playhead, move the thing that is playing. */
    const { player } = store(okServer());
    await player.playQueue([a!, b!, c!, d!], 1);

    // Up next is c, d; the last of them moves to the front.
    player.moveUpNext(1, 0);

    expect(player.queue.map((song) => song.id)).toEqual(["a", "b", "c", "d"]);
    expect(player.upNext.map((song) => song.id)).toEqual(["d", "c"]);
    expect(player.track?.id).toBe("b");

    // Out of range is a no-op rather than a wrap-around, which is what a row at the end needs.
    player.moveUpNext(0, 2);
    player.moveUpNext(-1, 0);
    expect(player.upNext.map((song) => song.id)).toEqual(["d", "c"]);

    // The order is what `next` reads, so the moved song is now the one that plays.
    await player.next();
    expect(player.track?.id).toBe("d");
  });

  it("moves a row the same way when the order is shuffled", async () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    const { player } = store(okServer());
    await player.playQueue([a!, b!, c!, d!], 0);
    player.toggleShuffle();
    random.mockRestore();
    // Fixed shuffle: a, then c, d, b.
    expect(player.upNext.map((song) => song.id)).toEqual(["c", "d", "b"]);

    player.moveUpNext(2, 0);

    expect(player.upNext.map((song) => song.id)).toEqual(["b", "c", "d"]);
    expect(player.queue.map((song) => song.id)).toEqual(["a", "b", "c", "d"]);
    expect(player.track?.id).toBe("a");

    await player.next();
    expect(player.track?.id).toBe("b");
  });

  it("keeps one song queued twice as two entries", async () => {
    // "Queue next" on a song that is already up next is allowed; the queue is an order, not a set.
    // The list has to draw both, which is why it cannot be keyed by the song's id.
    const { player } = store(okServer());
    await player.playQueue([a!, b!], 0);
    player.enqueue([b!], { next: true });
    player.enqueue([b!], { next: true });

    expect(player.upNext.map((song) => song.id)).toEqual(["b", "b", "b"]);
  });

  it("puts the new song in front of the next one instead of replacing it", async () => {
    /* Found by walking the queue: with `a` playing, one `+` on a playlist row left Up Next
       reading `x, x, c` — the song that was going to play next had vanished and the one just
       added was listed twice, so the queue silently skipped `b` and played `x` again. The
       reindex asked "is this entry new?" by comparing index *values*, and an old entry that
       happened to land on the inserted number was not shifted. */
    const { player } = store(okServer());
    await player.playQueue([a!, b!, c!], 0);
    const x = { id: "x", title: "X", duration: 100 };

    player.enqueue([x], { next: true });

    expect(player.queue.map((song) => song.id)).toEqual(["a", "x", "b", "c"]);
    expect(player.upNext.map((song) => song.id)).toEqual(["x", "b", "c"]);
    expect(player.track?.id).toBe("a");
  });
});

describe("signing out", () => {
  it("leaves no queue, no song, and nothing to explain", async () => {
    /* Song ids are names the *server* issued, so a queue outlives its meaning the moment the
       account ends. It also kept the failure line: signing out of one server and in to another
       showed "This track could not be played" over a library that had just loaded fine. */
    const { player, engine } = store(brokenServer());
    await player.playQueue([SONG], 0);
    expect(player.error).toBe("This track could not be played");
    player.lyrics = { value: "someone's words" };
    player.lyricsOpen = true;

    player.detach();

    expect(player.track).toBeNull();
    expect(player.queue).toEqual([]);
    expect(player.upNext).toEqual([]);
    expect(player.index).toBe(-1);
    expect(player.error).toBeNull();
    // The words too: another account's lyric sheet is as meaningless as its queue, and a closed
    // overlay left open would reappear over a library that has just loaded.
    expect(player.lyrics).toBeNull();
    expect(player.lyricsOpen).toBe(false);
    expect(engine.pause).toHaveBeenCalled();
    expect(engine.setSource).toHaveBeenLastCalledWith(null);
  });
});

describe("words", () => {
  /* OpenSubsonic answers line timing in milliseconds; the store's clock is seconds, because
     that is what every engine reports. The conversion happens in the client, and these cases
     hold the store to the result: a line shows while the song is inside it, and the last line
     stays up to the end rather than falling back to the first. */
  const TIMED = {
    synced: true,
    line: [
      { start: 0, value: "first" },
      { start: 2, value: "second" },
      { start: 5, value: "third" },
    ],
  };

  function at(player: PlayerStore, seconds: number): number {
    player.engineEvents.time(seconds, 200);
    return player.lyricsLine;
  }

  it("follows the clock, line by line", () => {
    const { player } = store(okServer());
    player.lyrics = TIMED;

    expect(at(player, 0)).toBe(0);
    expect(at(player, 1.9)).toBe(0);
    expect(at(player, 2)).toBe(1);
    expect(at(player, 4.99)).toBe(1);
    expect(at(player, 5)).toBe(2);
    expect(at(player, 180)).toBe(2);
  });

  it("has nothing to follow when no line is timed", () => {
    const { player } = store(okServer());
    player.lyrics = { value: "just words" };
    expect(player.lyricsLine).toBe(-1);

    player.lyrics = { synced: false, line: TIMED.line };
    expect(player.lyricsLine).toBe(-1);

    player.lyrics = null;
    expect(player.lyricsLine).toBe(-1);
  });

  it.runIf(LYRICS_ENABLED)("keeps a slow answer for the old track off the new one", async () => {
    /* Two requests are in flight whenever a listener skips: the words for the song they left
       and the words for the one playing. Painting the first one over the second is the visible
       bug — lyrics that belong to the wrong song, against the wrong clock. */
    const pending: Array<(value: unknown) => void> = [];
    const slow = {
      ...okServer(),
      lyrics: vi.fn(
        () =>
          new Promise((resolve) => {
            pending.push(resolve);
          }),
      ),
    } as unknown as MusicServer;

    const { player } = store(slow);
    await player.playQueue([SONG, { ...SONG, id: "song-2", title: "Next" }], 0);

    // Skip before the first answer arrives; the second track asks its own question.
    await player.playQueue(player.queue, 1);
    expect(player.track?.id).toBe("song-2");
    expect(pending).toHaveLength(2);

    const flush = async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    };

    // The song left behind answers last, and does not get to paint.
    pending[0]?.({ synced: true, line: [{ start: 0, value: "words for the song before" }] });
    await flush();
    expect(player.lyrics).toBeNull();

    // The song playing answers, and does.
    pending[1]?.({ synced: true, line: [{ start: 0, value: "words for the one playing" }] });
    await flush();
    expect(player.lyrics?.line?.[0]?.value).toBe("words for the one playing");
  });

  it.runIf(LYRICS_ENABLED)("closes when the next track has no words of its own", async () => {
    /* The host hides its overlay on `loadstart`, and for the same reason: the reading belongs
       to the track. Left open across a skip it is an empty panel covering the disc — no lines,
       no status, just a close button — because the words were cleared with the old song. */
    const { player } = store(okServer());
    await player.playQueue([SONG], 0);
    player.lyrics = { synced: true, line: [{ start: 0, value: "words" }] };
    player.toggleLyrics();
    expect(player.lyricsOpen).toBe(true);

    await player.playQueue([{ ...SONG, id: "song-2", title: "Next" }], 0);

    expect(player.lyricsOpen).toBe(false);
    expect(player.lyrics).toBeNull();
  });

  it.runIf(LYRICS_ENABLED)("opens only when there is something to read", () => {
    const { player } = store(okServer());

    player.toggleLyrics();
    expect(player.lyricsOpen).toBe(false);

    player.lyrics = { synced: false, line: [] };
    player.toggleLyrics();
    expect(player.lyricsOpen).toBe(false);

    player.lyrics = { value: "plain words" };
    player.toggleLyrics();
    expect(player.lyricsOpen).toBe(true);

    player.toggleLyrics();
    expect(player.lyricsOpen).toBe(false);
  });

  /* Switched off on 2026-12-07 with the button (see `LYRICS_ENABLED`): the point of the switch
     is that the server is not asked at all, so that it is not paying for words nothing draws.
     This case turns into the ones above the day the switch goes back to `true`. */
  it.runIf(!LYRICS_ENABLED)("asks the server for no words at all", async () => {
    const server = okServer();
    const { player } = store(server);
    await player.playQueue([SONG], 0);
    expect(server.lyrics).not.toHaveBeenCalled();
    expect(player.lyrics).toBeNull();
  });
});

describe("the queue comes back", () => {
  /** Storage that survives the two stores in a case, the way a page reload does. */
  function sharedStorage(): Storage {
    const map = new Map<string, string>();
    return {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, String(value)),
      removeItem: (key: string) => void map.delete(key),
      clear: () => map.clear(),
      key: (at: number) => [...map.keys()][at] ?? null,
      get length() {
        return map.size;
      },
    } as Storage;
  }

  function boot(server: MusicServer, origin: string) {
    const engine = stubEngine();
    const player = new PlayerStore(engine);
    player.attach(server, origin);
    return { player, engine };
  }

  const songs: Song[] = [
    { id: "a", title: "A", duration: 100 },
    { id: "b", title: "B", duration: 120 },
    { id: "c", title: "C", duration: 140 },
  ];

  it("returns the list and the playhead, paused, without asking for audio", async () => {
    /* The player's queue lives inside the fullscreen player, which only exists once there is a
       track, so a restored list without a playhead would be a queue nobody could reach. The
       track comes back too — and stays silent until the person presses play. */
    (globalThis as unknown as { localStorage: unknown }).localStorage = sharedStorage();
    const first = boot(okServer(), "http://one");
    await first.player.playQueue(songs, 1);

    const server = okServer();
    const second = boot(server, "http://one");

    expect(second.player.queue.map((song) => song.id)).toEqual(["a", "b", "c"]);
    expect(second.player.upNext.map((song) => song.id)).toEqual(["c"]);
    expect(second.player.track?.id).toBe("b");
    expect(second.player.playing).toBe(false);
    expect(second.player.position).toBe(0);
    // Restoring is not playing: the server was never asked for bytes and the engine never started.
    expect(server.source).not.toHaveBeenCalled();
    expect(second.engine.setSource).not.toHaveBeenCalled();
    expect(second.engine.play).not.toHaveBeenCalled();

    // The first press is the one that resolves the source, because there is none yet.
    await second.player.toggle();
    expect(server.source).toHaveBeenCalledWith("b");
    expect(second.engine.setSource).toHaveBeenCalledWith("http://stub/b");
    expect(second.engine.play).toHaveBeenCalled();
    // `playing` itself follows the engine's event, which a stub never raises.
  });

  it("does not adopt a queue that belongs to another server", async () => {
    /* A song id is only a name on the server that issued it. Adopting another server's ids
       would either play the wrong song or draw rows for tracks that do not exist. */
    (globalThis as unknown as { localStorage: unknown }).localStorage = sharedStorage();
    const first = boot(okServer(), "http://one");
    await first.player.playQueue(songs, 1);

    const other = boot(okServer(), "http://two");

    expect(other.player.queue).toEqual([]);
    expect(other.player.track).toBeNull();
    expect(other.player.index).toBe(-1);
  });

  it("leaves an empty saved queue behind when the account is signed out", async () => {
    // Signing out empties the queue for this session; the saved copy has to agree, or the next
    // sign-in resurrects a list the person cleared by leaving.
    (globalThis as unknown as { localStorage: unknown }).localStorage = sharedStorage();
    const first = boot(okServer(), "http://one");
    await first.player.playQueue(songs, 0);
    first.player.detach();

    const again = boot(okServer(), "http://one");

    expect(again.player.queue).toEqual([]);
    expect(again.player.track).toBeNull();
  });

  it("ignores a saved order that is not the queue", async () => {
    /* A permutation with a hole, a repeat, or an index past the end is a queue that plays the
       wrong song. Dropped rather than repaired — there is nothing to repair it from. */
    const storage = sharedStorage();
    (globalThis as unknown as { localStorage: unknown }).localStorage = storage;
    storage.setItem(
      "hl.player.queue.v1",
      JSON.stringify({
        server: "http://one",
        queue: songs,
        order: [0, 0, 1],
        index: 0,
      }),
    );

    const { player } = boot(okServer(), "http://one");

    expect(player.queue).toEqual([]);
    expect(player.track).toBeNull();
  });
});

describe("the modes come back", () => {
  function sharedStorage(): Storage {
    const map = new Map<string, string>();
    return {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, String(value)),
      removeItem: (key: string) => void map.delete(key),
      clear: () => map.clear(),
      key: (at: number) => [...map.keys()][at] ?? null,
      get length() {
        return map.size;
      },
    } as Storage;
  }

  function boot(server: MusicServer) {
    const engine = stubEngine();
    const player = new PlayerStore(engine);
    player.attach(server, "http://one");
    return { player, engine };
  }

  const songs: Song[] = [
    { id: "a", title: "A", duration: 100 },
    { id: "b", title: "B", duration: 120 },
    { id: "c", title: "C", duration: 140 },
    { id: "d", title: "D", duration: 160 },
  ];

  it("adopts shuffle and repeat as states, without shuffling the queue again", async () => {
    /* The host hands its persisted modes to `attach` for exactly this reason: calling
       `setShuffle(true)` at boot reorders a queue the listener never touched. The saved order
       is the shuffled order, so adopting the flag must not touch it. */
    (globalThis as unknown as { localStorage: unknown }).localStorage = sharedStorage();
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    const first = boot(okServer());
    await first.player.playQueue(songs, 0);
    first.player.toggleShuffle();
    first.player.cycleRepeat();
    random.mockRestore();
    const shuffledOrder = first.player.upNext.map((song) => song.id);
    expect(shuffledOrder).toEqual(["c", "d", "b"]);

    const second = boot(okServer());

    expect(second.player.shuffle).toBe(true);
    expect(second.player.repeat).toBe("all");
    // Same order as it was left: the queue was not shuffled a second time on the way in.
    expect(second.player.upNext.map((song) => song.id)).toEqual(shuffledOrder);
    // The engine is told the mode, because it owns the advance when it has the queue.
    expect(second.engine.setRepeat).toHaveBeenCalledWith("all");
  });

  it("files both modes when they change", () => {
    const storage = sharedStorage();
    (globalThis as unknown as { localStorage: unknown }).localStorage = storage;
    const { player } = boot(okServer());

    player.toggleShuffle();
    player.cycleRepeat();
    player.cycleRepeat();

    expect(JSON.parse(storage.getItem("hl.player.modes.v1") ?? "null")).toEqual({
      shuffle: true,
      repeat: "one",
    });
  });

  it("ignores a stored mode it does not recognise", () => {
    const storage = sharedStorage();
    (globalThis as unknown as { localStorage: unknown }).localStorage = storage;
    storage.setItem("hl.player.modes.v1", JSON.stringify({ shuffle: "yes", repeat: "sometimes" }));

    const { player } = boot(okServer());

    expect(player.shuffle).toBe(false);
    expect(player.repeat).toBe("off");
  });
});

describe("ending one song and starting the next", () => {
  /* The defect this pins: the handover asked the server for an address it had already fetched.
     On a phone that is not just latency — the track has ended, so no audio is playing while the
     request is in flight, and a WebView that is not playing audio can be suspended mid-`await`.
     A queue that stops dead at the end of a song with the screen off is what that looks like. */
  const pair = [
    { id: "one", title: "One", duration: 100 },
    { id: "two", title: "Two", duration: 110 },
  ];

  it("hands the next song over without asking the server twice", async () => {
    const server = okServer();
    const { player, engine } = store(server);

    await player.playQueue(pair, 0);
    await Promise.resolve();
    await Promise.resolve();
    // One address for the song playing and one warmed ahead of it.
    expect(server.source).toHaveBeenCalledTimes(2);

    await player.next();

    expect(player.track?.id).toBe("two");
    // The warm copy was used, so nothing was asked for.
    expect(server.source).toHaveBeenCalledTimes(2);
    expect(engine.setSource).toHaveBeenLastCalledWith("http://stub/two");
    expect(engine.play).toHaveBeenCalledTimes(2);
  });

  it("starts the next song synchronously, so an eager engine has it before any await", async () => {
    /* `next()` on the browser path resolves without a microtask once the address is warm: the
       address is handed over inside the call, which is what leaves nothing for a suspended page
       to interrupt. A promise that needs settling first would be the bug again. */
    const server = okServer();
    const { player, engine } = store(server);
    await player.playQueue(pair, 0);
    await Promise.resolve();
    await Promise.resolve();

    let started = false;
    (engine.setSource as unknown as { mockImplementation: (fn: () => void) => void })
      .mockImplementation(() => {
        started = true;
      });
    const pending = player.next();
    expect(started).toBe(true);
    await pending;
  });

  it("still asks when the warm copy belongs to another song", async () => {
    // Skipping far enough that nothing was warmed must not reuse the wrong address.
    const server = okServer();
    const { player, engine } = store(server);
    const queue = [
      { id: "a", title: "A", duration: 100 },
      { id: "b", title: "B", duration: 100 },
      { id: "c", title: "C", duration: 100 },
    ];
    await player.playQueue(queue, 0);
    await Promise.resolve();
    await Promise.resolve();

    await player.playQueue(queue, 2);

    expect(player.track?.id).toBe("c");
    expect(engine.setSource).toHaveBeenLastCalledWith("http://stub/c");
  });
});

describe("a row tap", () => {
  /* The host's rule, quoted in its own source: "Tapping one song plays that song and leaves the
     queue exactly as it was: a song played from the library sits on top of it, it does not
     replace it. Only play this album/playlist (`playQueue`) builds a queue." The app replaced the
     queue with whatever wall was on screen, which is why a press looked like it queued nothing. */
  const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => ({ id, title: id.toUpperCase(), duration: 100 }));

  it("plays a song that is already queued where it sits, and leaves the rest up next", async () => {
    const { player, engine } = store(okServer());
    await player.playQueue([a!, b!, c!], 0);

    await player.playSong(c!);

    expect(player.track?.id).toBe("c");
    expect(player.upNext).toEqual([]);
    expect(engine.setSource).toHaveBeenLastCalledWith("http://stub/c");
  });

  it("plays a new song without erasing the queue history or what was up next", async () => {
    const { player } = store(okServer());
    await player.playQueue([a!, b!, c!], 1);

    await player.playSong(d!);

    expect(player.track?.id).toBe("d");
    expect(player.queuePast.map((song) => song.id)).toEqual(["a"]);
    // The interrupted song stays next, and the rest of Up next keeps its order.
    expect(player.upNext.map((song) => song.id)).toEqual(["b", "c"]);
  });

  it("starts a queue that was empty, with the pressed song current", async () => {
    const { player, engine } = store(okServer());

    await player.playSong(a!);

    expect(player.track?.id).toBe("a");
    expect(engine.setSource).toHaveBeenLastCalledWith("http://stub/a");
    expect(player.upNext).toEqual([]);
  });
});

describe("now-playing metadata milestones", () => {
  it("clears the previous song's cover before the next song's cover resolves", async () => {
    let resolveB!: (url: string | null) => void;
    const cover = vi.fn((id?: string) => {
      if (id === "art-a") return Promise.resolve("https://server/art-a");
      return new Promise<string | null>((resolve) => { resolveB = resolve; });
    });
    const server = { ...okServer(), cover } as unknown as MusicServer;
    const { player } = store(server);
    const a: Song = { id: "a", title: "A", duration: 100, coverArt: "art-a" };
    const b: Song = { id: "b", title: "B", duration: 100, coverArt: "art-b" };

    await player.playQueue([a, b], 0);
    await vi.waitFor(() => expect(player.cover).toBe("https://server/art-a"));

    await player.playQueue([a, b], 1);

    expect(player.track?.id).toBe("b");
    // The media tag is built from player.cover the moment the track changes: the previous song's
    // artwork must never stand in for the new one while the new cover is still being fetched.
    expect(player.cover).toBeNull();
    resolveB("https://server/art-b");
    await vi.waitFor(() => expect(player.cover).toBe("https://server/art-b"));
  });

  it("requests the large fullscreen copy through the cover source", async () => {
    const server = okServer();
    const { player } = store(server);
    const source = vi.fn(async () => "https://server/big-art");
    player.useCoverSource(source);
    const song: Song = { id: "a", title: "A", duration: 100, coverArt: "art-a" };

    await player.playQueue([song], 0);

    await vi.waitFor(() => expect(player.cover).toBe("https://server/big-art"));
    expect(source).toHaveBeenCalledWith("art-a", 640);
    expect(server.cover).not.toHaveBeenCalledWith("art-a", 300);
  });

  it("falls back to album artwork when the cover URL cannot be decoded", async () => {
    const { player } = store(okServer());
    const source = vi.fn(async (id?: string) => id === "album" ? "album.jpg" : "broken.jpg");
    player.useCoverSource(source);
    await player.playQueue([{ id: "a", title: "A", coverArt: "art", albumId: "album" }], 0);
    await vi.waitFor(() => expect(player.cover).toBe("broken.jpg"));
    await player.recoverCover("broken.jpg");
    expect(player.cover).toBe("album.jpg");
    await player.recoverCover("broken.jpg");
    expect(player.cover).toBe("album.jpg");
    await player.recoverCover("album.jpg");
    expect(player.cover).toBeNull();
  });

  it("ignores a late artwork retry after the song changes", async () => {
    const { player } = store(okServer());
    let finish!: (url: string) => void;
    player.useCoverSource(async (id, size) => size === 300
      ? new Promise<string>(resolve => { finish = resolve; }) : id ?? null);
    await player.playQueue([{ id: "a", title: "A", coverArt: "one" }, { id: "b", title: "B", coverArt: "two" }], 0);
    await vi.waitFor(() => expect(player.cover).toBe("one"));
    const retry = player.recoverCover("one");
    await player.next();
    finish("stale.jpg");
    await retry;
    await vi.waitFor(() => expect(player.cover).toBe("two"));
  });

  it("keeps artwork when the next song is on the same album", async () => {
    const { player } = store(okServer());
    player.useCoverSource(async () => "data:image/png;base64,AA==");
    const a = { id: "a", title: "A", albumId: "album", duration: 100 };
    const b = { id: "b", title: "B", albumId: "album", duration: 100 };
    await player.playQueue([a, b], 0);
    await vi.waitFor(() => expect(player.cover).toBe("data:image/png;base64,AA=="));
    await player.next();
    expect(player.track?.title).toBe("B");
    expect(player.cover).toBe("data:image/png;base64,AA==");
  });

  it("forwards an engine milestone to the registered handler and stops after unregistering", () => {
    const { player } = store(okServer());
    const handler = vi.fn();
    const stop = player.useMilestoneHandler(handler);

    player.engineEvents.milestone!("emptied");
    expect(handler).toHaveBeenCalledWith("emptied");

    stop();
    player.engineEvents.milestone!("loadedmetadata");
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe("listening activity", () => {
  it("reports each track once, only after a third of its duration has played", async () => {
    const server = okServer();
    server.scrobble = vi.fn(async () => {});
    const { player } = store(server);
    const next = { ...SONG, id: "song-2", title: "Second" };
    await player.playQueue([SONG, next], 0);
    expect(server.scrobble).not.toHaveBeenCalled();
    player.engineEvents.playing(true);
    player.engineEvents.time(1, 200);
    player.engineEvents.time(66, 200);
    expect(server.scrobble).not.toHaveBeenCalled();
    player.engineEvents.time(70, 200);
    player.engineEvents.time(80, 200);
    player.engineEvents.playing(false);
    player.engineEvents.playing(true);
    player.engineEvents.time(90, 200);
    expect(server.scrobble).toHaveBeenCalledTimes(1);
    expect(server.scrobble).toHaveBeenLastCalledWith(SONG.id, { listenedMs: 70000, durationMs: 200000 });
    await player.next();
    player.engineEvents.playing(true);
    player.engineEvents.time(1, 200);
    expect(server.scrobble).toHaveBeenCalledTimes(1);
    player.engineEvents.time(70, 200);
    expect(server.scrobble).toHaveBeenCalledTimes(2);
    expect(server.scrobble).toHaveBeenLastCalledWith(next.id, { listenedMs: 70000, durationMs: 200000 });
  });

  it("counts playback across seeks without adding skipped audio", async () => {
    const server = okServer();
    server.scrobble = vi.fn(async () => {});
    const { player } = store(server);
    await player.playQueue([SONG], 0);
    player.engineEvents.playing(true);
    player.engineEvents.time(10, 200);
    player.seekTo(0.75);
    player.engineEvents.time(160, 200);
    expect(server.scrobble).not.toHaveBeenCalled();
    player.engineEvents.time(5, 200, true);
    player.engineEvents.time(55, 200);
    expect(server.scrobble).toHaveBeenCalledWith(SONG.id, { listenedMs: 70000, durationMs: 200000 });
  });

  it("does not turn a seek to the end into a completed listen", async () => {
    const server = okServer();
    server.scrobble = vi.fn(async () => {});
    const { player } = store(server);
    await player.playQueue([SONG], 0);
    player.engineEvents.playing(true);
    player.engineEvents.time(199, 200, true);
    player.engineEvents.playing(false);
    player.engineEvents.ended();
    expect(server.scrobble).not.toHaveBeenCalled();
  });

  it("counts a song that reaches its end even before the clock reaches a third", async () => {
    const server = okServer();
    server.scrobble = vi.fn(async () => {});
    const { player } = store(server);
    await player.playQueue([SONG], 0);
    player.engineEvents.playing(true);
    player.engineEvents.time(10, 200);
    player.engineEvents.playing(false);
    player.engineEvents.ended();
    expect(server.scrobble).toHaveBeenCalledTimes(1);
    expect(server.scrobble).toHaveBeenLastCalledWith(SONG.id, { listenedMs: 200000, durationMs: 200000 });
  });

  it("falls back to four minutes when a song carries no duration", async () => {
    const server = okServer();
    server.scrobble = vi.fn(async () => {});
    const { player } = store(server);
    const untimed = { id: "untimed", title: "Unknown length", duration: 0 };
    await player.playQueue([untimed], 0);
    player.engineEvents.playing(true);
    player.engineEvents.time(239, 0);
    expect(server.scrobble).not.toHaveBeenCalled();
    player.engineEvents.time(240, 0);
    expect(server.scrobble).toHaveBeenCalledTimes(1);
    expect(server.scrobble).toHaveBeenLastCalledWith(untimed.id, { listenedMs: 240000 });
  });

  it("sends the media duration and retries a failed scrobble without repeating the handler", async () => {
    let attempts = 0;
    const server = okServer();
    server.scrobble = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("offline");
    });
    const { player } = store(server);
    const handler = vi.fn();
    player.useScrobbleHandler(handler);
    await player.playQueue([SONG], 0);
    player.engineEvents.playing(true);
    player.engineEvents.time(70, 200);
    await vi.waitFor(() => expect(server.scrobble).toHaveBeenCalledTimes(1));
    expect(server.scrobble).toHaveBeenLastCalledWith(SONG.id, { listenedMs: 70000, durationMs: 200000 });
    expect(handler).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    player.engineEvents.playing(false);
    player.engineEvents.ended();
    await vi.waitFor(() => expect(server.scrobble).toHaveBeenCalledTimes(2));
    expect(server.scrobble).toHaveBeenLastCalledWith(SONG.id, { listenedMs: 200000, durationMs: 200000 });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("tells the scrobble handler once the play qualifies, without waiting for the server", async () => {
    let settle!: () => void;
    const server = okServer();
    server.scrobble = vi.fn(() => new Promise<void>((resolve) => { settle = resolve; }));
    const { player } = store(server);
    const handler = vi.fn();
    player.useScrobbleHandler(handler);
    await player.playQueue([SONG], 0);
    player.engineEvents.playing(true);
    player.engineEvents.time(10, 200);
    expect(handler).not.toHaveBeenCalled();
    player.engineEvents.time(70, 200);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(SONG.id);
    expect(server.scrobble).toHaveBeenCalledTimes(1);
    settle();
    await Promise.resolve();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("still tells the handler when the server scrobble fails, but not after unregistering", async () => {
    const server = okServer();
    server.scrobble = vi.fn(async () => { throw new Error("refused"); });
    const { player } = store(server);
    const handler = vi.fn();
    const stop = player.useScrobbleHandler(handler);
    await player.playQueue([SONG, { ...SONG, id: "song-2", title: "Second" }], 0);
    player.engineEvents.playing(true);
    player.engineEvents.time(70, 200);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(SONG.id);
    await vi.waitFor(() => expect(server.scrobble).toHaveBeenCalledTimes(1));

    server.scrobble = vi.fn(async () => {});
    stop();
    await player.next();
    player.engineEvents.playing(true);
    player.engineEvents.time(70, 200);
    expect(handler).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(server.scrobble).toHaveBeenCalledTimes(1));
  });
});

describe("queue history", () => {
  it("keeps played and skipped entries before the playhead, in order", async () => {
    const a = { ...SONG, id: "a" }, b = { ...SONG, id: "b" };
    const c = { ...SONG, id: "c" }, d = { ...SONG, id: "d" };
    const { player } = store(okServer());

    await player.playQueue([a, b, c, d], 0);
    expect(player.queuePast).toEqual([]);

    await player.playUpNext(1); // absolute order position 2 -> c, skipping b
    expect(player.queuePast.map((song) => song.id)).toEqual(["a", "b"]);
    expect(player.track?.id).toBe("c");
    expect(player.upNext.map((song) => song.id)).toEqual(["d"]);
  });

  it("keeps duplicate songs as separate history and upcoming entries", async () => {
    const a = { ...SONG, id: "a" }, b = { ...SONG, id: "b" };
    const { player } = store(okServer());
    await player.playQueue([a, b, a], 2);

    expect(player.track?.id).toBe("a");
    expect(player.queuePast.map((song) => song.id)).toEqual(["a", "b"]);

    await player.playQueueAt(0);
    expect(player.track?.id).toBe("a");
    expect(player.queuePast).toEqual([]);
    expect(player.upNext.map((song) => song.id)).toEqual(["b", "a"]);
    expect(player.queue).toHaveLength(3);
  });

  it("plays any absolute order position forward and backward", async () => {
    const a = { ...SONG, id: "a" }, b = { ...SONG, id: "b" };
    const c = { ...SONG, id: "c" }, d = { ...SONG, id: "d" };
    const { player } = store(okServer());
    await player.playQueue([a, b, c, d], 0);

    await player.playQueueAt(3);
    expect(player.track?.id).toBe("d");
    expect(player.queuePast.map((song) => song.id)).toEqual(["a", "b", "c"]);
    expect(player.upNext).toEqual([]);

    await player.playQueueAt(0);
    expect(player.track?.id).toBe("a");
    expect(player.queuePast).toEqual([]);
    expect(player.upNext.map((song) => song.id)).toEqual(["b", "c", "d"]);
  });

  it("uses shuffled order for history and jumps", async () => {
    const a = { ...SONG, id: "a" }, b = { ...SONG, id: "b" };
    const c = { ...SONG, id: "c" }, d = { ...SONG, id: "d" };
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    const { player } = store(okServer());
    await player.playQueue([a, b, c, d], 0);
    player.toggleShuffle(); // fixed order: a, c, d, b
    random.mockRestore();

    await player.playQueueAt(3); // b
    expect(player.queuePast.map((song) => song.id)).toEqual(["a", "c", "d"]);
    expect(player.track?.id).toBe("b");

    await player.playQueueAt(1); // c
    expect(player.queuePast.map((song) => song.id)).toEqual(["a"]);
    expect(player.upNext.map((song) => song.id)).toEqual(["d", "b"]);
    expect(player.track?.id).toBe("c");
  });

  it("ignores an order index outside the queue", async () => {
    const a = { ...SONG, id: "a" }, b = { ...SONG, id: "b" };
    const c = { ...SONG, id: "c" }, d = { ...SONG, id: "d" };
    const { player, engine } = store(okServer());
    await player.playQueue([a, b, c, d], 0);
    const before = engine.setSource as ReturnType<typeof vi.fn>;
    const calls = before.mock.calls.length;

    await player.playQueueAt(-1);
    await player.playQueueAt(1.5);
    await player.playQueueAt(4);
    await player.playQueueAt(Number.NaN);

    expect(player.track?.id).toBe("a");
    expect(player.index).toBe(0);
    expect(player.queuePast).toEqual([]);
    expect(player.upNext.map((song) => song.id)).toEqual(["b", "c", "d"]);
    expect(before.mock.calls.length).toBe(calls);
  });
});

describe("local tracks without a server", () => {
  function sharedStorage(): Storage {
    const map = new Map<string, string>();
    return {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, String(value)),
      removeItem: (key: string) => void map.delete(key),
      clear: () => map.clear(),
      key: (at: number) => [...map.keys()][at] ?? null,
      get length() {
        return map.size;
      },
    } as Storage;
  }

  function localEngine(): AudioEngine {
    return { ...stubEngine(), preload: vi.fn() };
  }

  function standalone() {
    (globalThis as unknown as { localStorage: unknown }).localStorage = sharedStorage();
    const engine = localEngine();
    const player = new PlayerStore(engine);
    player.attachStandalone();
    return { player, engine };
  }

  const LOCAL_A: Song = { id: "ll:aaa", title: "Local A", artist: "A", duration: 100, coverArt: "ll:aaa" };
  const LOCAL_B: Song = { id: "ll:bbb", title: "Local B", artist: "B", duration: 120, coverArt: "ll:bbb" };

  it("plays a local song from the resolver with no server attached", async () => {
    const { player, engine } = standalone();
    const resolver = vi.fn(async (id: string) =>
      id === "ll:aaa" ? "http://127.0.0.1:9/cap/local/ll:aaa" : null);
    player.useLocalSource(resolver);

    await player.playQueue([LOCAL_A], 0);

    expect(resolver).toHaveBeenCalledWith("ll:aaa");
    expect(engine.setSource).toHaveBeenCalledWith("http://127.0.0.1:9/cap/local/ll:aaa");
    expect(engine.play).toHaveBeenCalled();
    expect(player.error).toBeNull();
    expect(player.track?.id).toBe("ll:aaa");
  });

  it("preloads the next local song with no server attached", async () => {
    const { player, engine } = standalone();
    player.useLocalSource(async (id) => `http://127.0.0.1:9/cap/local/${id}`);

    await player.playQueue([LOCAL_A, LOCAL_B], 0);
    await Promise.resolve();
    await Promise.resolve();

    expect(engine.preload).toHaveBeenCalledWith("http://127.0.0.1:9/cap/local/ll:bbb");
  });

  it("reports the device error for a local id that cannot resolve and never asks a server", async () => {
    (globalThis as unknown as { localStorage: unknown }).localStorage = sharedStorage();
    const server = okServer();
    const engine = localEngine();
    const player = new PlayerStore(engine);
    player.attach(server, "http://one");
    player.useLocalSource(async () => null);

    await player.playQueue([{ id: "ll:missing", title: "Gone", duration: 90 }], 0);

    expect(player.error).toBe("That file is not available on this device");
    expect(server.source).not.toHaveBeenCalled();
    expect(engine.setSource).not.toHaveBeenCalled();
    expect(engine.play).not.toHaveBeenCalled();
  });

  it("prefers the local resolver over kept and server sources for a local id", async () => {
    (globalThis as unknown as { localStorage: unknown }).localStorage = sharedStorage();
    const server = okServer();
    const engine = localEngine();
    const player = new PlayerStore(engine);
    player.attach(server, "http://one");
    const resolver = vi.fn(async (id: string) =>
      id === "ll:aaa" ? "http://127.0.0.1:9/cap/local/ll:aaa"
        : id === "kept-1" ? "http://127.0.0.1:9/cap/kept-1" : null);
    player.useLocalSource(resolver);

    await player.playQueue([LOCAL_A], 0);
    expect(engine.setSource).toHaveBeenLastCalledWith("http://127.0.0.1:9/cap/local/ll:aaa");
    expect(server.source).not.toHaveBeenCalled();

    await player.playQueue([{ id: "kept-1", title: "Kept", duration: 100 }], 0);
    expect(engine.setSource).toHaveBeenLastCalledWith("http://127.0.0.1:9/cap/kept-1");
    expect(server.source).not.toHaveBeenCalled();
  });

  it("keeps a non-local id silent when there is no server to stream from", async () => {
    const { player, engine } = standalone();
    player.useLocalSource(async () => null);

    await player.playQueue([{ id: "server-42", title: "Server song", duration: 100 }], 0);

    expect(engine.setSource).not.toHaveBeenCalled();
    expect(player.error).toBeNull();
    expect(player.track?.id).toBe("server-42");
  });

  it("never reports a local play to the server's scrobble, like or handlers", async () => {
    (globalThis as unknown as { localStorage: unknown }).localStorage = sharedStorage();
    const server = okServer();
    server.scrobble = vi.fn(async () => {});
    server.star = vi.fn(async () => {});
    server.unstar = vi.fn(async () => {});
    const engine = localEngine();
    const player = new PlayerStore(engine);
    player.attach(server, "http://one");
    player.useLocalSource(async (id) => `http://127.0.0.1:9/cap/local/${id}`);
    const likeHandler = vi.fn(async () => true);
    const scrobbleHandler = vi.fn();
    player.useLikeHandler(likeHandler);
    player.useScrobbleHandler(scrobbleHandler);

    await player.playQueue([LOCAL_A], 0);
    player.engineEvents.playing(true);
    player.engineEvents.time(1, 100);
    player.engineEvents.time(50, 100);
    await player.toggleLike();

    expect(server.scrobble).not.toHaveBeenCalled();
    expect(server.star).not.toHaveBeenCalled();
    expect(server.unstar).not.toHaveBeenCalled();
    expect(likeHandler).not.toHaveBeenCalled();
    expect(scrobbleHandler).not.toHaveBeenCalled();
    expect(player.liked).toBe(true);

    await player.toggleLike();
    expect(player.liked).toBe(false);
    expect(server.star).not.toHaveBeenCalled();
    expect(server.unstar).not.toHaveBeenCalled();
  });

  it("restores a local queue with no account and starts it on the first press", async () => {
    (globalThis as unknown as { localStorage: unknown }).localStorage = sharedStorage();
    const engine = localEngine();
    const first = new PlayerStore(engine);
    first.attachStandalone();
    first.useLocalSource(async (id) => `http://127.0.0.1:9/cap/local/${id}`);
    await first.playQueue([LOCAL_A, LOCAL_B], 1);

    const nextEngine = localEngine();
    const second = new PlayerStore(nextEngine);
    second.attachStandalone();
    const resolver = vi.fn(async (id: string) => `http://127.0.0.1:9/cap/local/${id}`);
    second.useLocalSource(resolver);

    expect(second.queue.map((song) => song.id)).toEqual(["ll:aaa", "ll:bbb"]);
    expect(second.track?.id).toBe("ll:bbb");
    expect(second.playing).toBe(false);
    expect(resolver).not.toHaveBeenCalled();
    expect(nextEngine.setSource).not.toHaveBeenCalled();

    await second.toggle();
    expect(nextEngine.setSource).toHaveBeenCalledWith("http://127.0.0.1:9/cap/local/ll:bbb");
    expect(nextEngine.play).toHaveBeenCalled();
  });

  it("resolves local artwork with no server through the cover source", async () => {
    const { player } = standalone();
    player.useLocalSource(async (id) => `http://127.0.0.1:9/cap/local/${id}`);
    const coverSource = vi.fn(async (id?: string, _size?: number) =>
      id === "ll:aaa" ? "data:image/png;base64,AAAA" : null);
    player.useCoverSource(coverSource);

    await player.playQueue([LOCAL_A], 0);

    await vi.waitFor(() => expect(player.cover).toBe("data:image/png;base64,AAAA"));
    expect(coverSource).toHaveBeenCalledWith("ll:aaa", 640);
  });
});
