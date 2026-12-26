import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_WIDGET_PINNED,
  MAX_WIDGET_PLAYLIST_SONGS,
  MAX_WIDGET_PLAYLISTS,
  WidgetStore,
  validWidgetSongId,
} from "./store.svelte";
import type { Playlist, Song } from "../subsonic";

class MemoryStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
  clear(): void {
    this.values.clear();
  }
}

function useStorage(): MemoryStorage {
  const storage = new MemoryStorage();
  (globalThis as unknown as { localStorage: unknown }).localStorage = storage;
  return storage;
}

function song(id: string, title = "A song"): Song {
  return {
    id,
    title,
    artist: "Someone",
    album: "Somewhere",
    albumArtist: "Someone",
    duration: 180,
    coverArt: "cover-1",
  };
}

function harness() {
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    return args?.config;
  });
  return { invoke, calls };
}

afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("widget song id validation", () => {
  it("mirrors the Rust id rule, including local ids and traversal", () => {
    for (const id of ["42", "al-123", "a_b.c-d", "ll:local-1", "ll:a:b"]) {
      expect(validWidgetSongId(id)).toBe(true);
    }
    for (const id of ["", " ", ".", "..", "a..b", "a/b", "https://x", "a:b", "ll:", " ll:x", "x".repeat(129)]) {
      expect(validWidgetSongId(id)).toBe(false);
    }
  });
});

describe("widget configuration storage and lifecycle", () => {
  it("loads the account's saved configuration and pushes it to Rust", async () => {
    const storage = useStorage();
    storage.setItem("hl.widgets.acct-a", JSON.stringify({
      content: "pinned",
      pinned: [{ id: "a", title: "First", artist: "The Artist", duration: 200, artwork: "cover-a" }],
      playlists: [],
    }));
    const { invoke, calls } = harness();
    const widgets = new WidgetStore();
    widgets.attach(invoke, "acct-a");

    expect(widgets.ready).toBe(true);
    expect(widgets.content).toBe("pinned");
    expect(widgets.pinned[0]).toEqual({
      id: "a", title: "First", artist: "The Artist", album: "", albumArtist: "",
      duration: 200, artwork: "cover-a",
    });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({
      command: "widget_configure",
      args: {
        config: {
          content: "pinned",
          pinned: [{ id: "a", title: "First", artist: "The Artist", album: "", albumArtist: "", duration: 200, artwork: "cover-a" }],
          playlists: [],
        },
      },
    });
  });

  it("drops malformed saved entries instead of handing Rust a rejected payload", async () => {
    const storage = useStorage();
    storage.setItem("hl.widgets.acct", JSON.stringify({
      content: "video",
      pinned: [
        { id: "a", title: "First", duration: 10 },
        { id: "a", title: "Duplicate" },
        { id: "https://x", title: "Bad" },
        { id: "b", title: "Negative", duration: -1 },
        { id: "c", title: "C", artwork: 4 },
      ],
      playlists: [
        { id: "pl", name: "Road", songs: [{ id: "a", title: "First" }, { id: "a", title: "Again" }, { id: "bad:id" }] },
        { id: "pl", name: "Another", songs: [{ id: "b" }] },
        { id: "empty", name: "Empty", songs: [] },
        { id: "noname", name: "", songs: [{ id: "b" }] },
      ],
    }));
    const { invoke, calls } = harness();
    const widgets = new WidgetStore();
    widgets.attach(invoke, "acct");

    expect(widgets.content).toBe("queue");
    expect(widgets.pinned.map((entry) => entry.id)).toEqual(["a", "c"]);
    expect(widgets.playlists).toHaveLength(1);
    expect(widgets.playlists[0]!.name).toBe("Road");
    expect(widgets.playlists[0]!.songs.map((entry) => entry.id)).toEqual(["a"]);

    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.args?.config).toEqual({
      content: "queue",
      pinned: widgets.pinned,
      playlists: widgets.playlists,
    });
  });

  it("keeps each account's choice apart and resets the widget when detached", async () => {
    const storage = useStorage();
    storage.setItem("hl.widgets.a", JSON.stringify({
      content: "pinned",
      pinned: [{ id: "a1", title: "A one" }],
      playlists: [],
    }));
    storage.setItem("hl.widgets.b", JSON.stringify({
      content: "playlists",
      pinned: [],
      playlists: [{ id: "pl", name: "B road", songs: [{ id: "b1", title: "B one" }] }],
    }));
    const { invoke, calls } = harness();
    const widgets = new WidgetStore();
    widgets.attach(invoke, "a");
    expect(widgets.content).toBe("pinned");
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    widgets.detach();
    expect(widgets.ready).toBe(false);
    expect(widgets.content).toBe("queue");
    expect(widgets.pinned).toEqual([]);
    expect(widgets.playlists).toEqual([]);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.args?.config).toEqual({ content: "queue", pinned: [], playlists: [] });

    widgets.attach(invoke, "b");
    expect(widgets.content).toBe("playlists");
    expect(widgets.playlists[0]!.name).toBe("B road");
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2]!.args?.config).toMatchObject({
      content: "playlists",
      playlists: [{ id: "pl", name: "B road", songs: [{ id: "b1", title: "B one" }] }],
    });
    expect(storage.getItem("hl.widgets.a")).toContain("A one");
    expect(storage.getItem("hl.widgets.b")).toContain("B road");
  });

  it("serializes pushes so an account switch cannot be overwritten by an earlier one", async () => {
    useStorage();
    const pending: Array<() => void> = [];
    const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
    const invoke = vi.fn((command: string, args?: Record<string, unknown>) => {
      calls.push({ command, args });
      return new Promise<void>((resolve) => pending.push(resolve));
    });
    const widgets = new WidgetStore();
    widgets.attach(invoke, "a");
    widgets.setContent("pinned");
    widgets.detach();
    widgets.attach(invoke, "b");

    for (let index = 0; index < 4; index++) {
      await vi.waitFor(() => expect(pending.length).toBe(index + 1));
      expect(calls).toHaveLength(index + 1);
      pending[index]!();
    }
    await vi.waitFor(() => expect(calls).toHaveLength(4));
    expect(calls.map((call) => (call.args?.config as { content: string }).content))
      .toEqual(["queue", "pinned", "queue", "queue"]);
    expect(calls[1]!.args?.config).toMatchObject({ content: "pinned" });
    expect(calls[2]!.args?.config).toEqual({ content: "queue", pinned: [], playlists: [] });
  });

  it("surfaces a refused configure call and clears it on the next change", async () => {
    useStorage();
    const invoke = vi.fn(async () => {
      throw new Error("widget_configure is not a command");
    });
    const widgets = new WidgetStore();
    widgets.attach(invoke, "acct");
    await vi.waitFor(() => expect(widgets.error).toContain("widget_configure"));
    widgets.setContent("pinned");
    expect(widgets.error).toBeNull();
  });
});

describe("pinned songs and playlists", () => {
  it("pins and unpins songs, refuses an invalid id and enforces the cap", async () => {
    const storage = useStorage();
    const { invoke, calls } = harness();
    const widgets = new WidgetStore();
    widgets.attach(invoke, "acct");
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    expect(widgets.pin(song("a", "First"))).toBe(true);
    expect(widgets.isPinned("a")).toBe(true);
    expect(await (async () => JSON.parse(storage.getItem("hl.widgets.acct") ?? "{}"))()).toMatchObject({
      content: "queue",
      pinned: [{ id: "a", title: "First", artwork: "cover-1" }],
    });
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.args?.config).toMatchObject({ pinned: [{ id: "a", title: "First" }] });

    expect(widgets.pin({ id: "https://x", title: "Remote" })).toBe(false);
    expect(widgets.error).toContain("cannot be pinned");
    expect(widgets.pinned.map((entry) => entry.id)).toEqual(["a"]);
    expect(calls).toHaveLength(2);

    for (let index = 1; index < MAX_WIDGET_PINNED; index++) {
      expect(widgets.pin(song(`song-${index}`))).toBe(true);
    }
    expect(widgets.pin(song("over-cap"))).toBe(false);
    expect(widgets.error).toContain(`at most ${MAX_WIDGET_PINNED}`);
    expect(widgets.pinned).toHaveLength(MAX_WIDGET_PINNED);

    expect(widgets.unpin("a")).toBe(true);
    expect(widgets.isPinned("a")).toBe(false);
    expect(widgets.error).toBeNull();
    await vi.waitFor(() => expect(calls).toHaveLength(2 + MAX_WIDGET_PINNED));
    expect((calls.at(-1)?.args?.config as { pinned: unknown[] }).pinned).toHaveLength(MAX_WIDGET_PINNED - 1);
  });

  it("chooses and removes playlists with their songs, capped and validated", async () => {
    useStorage();
    const { invoke, calls } = harness();
    const widgets = new WidgetStore();
    widgets.attach(invoke, "acct");
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    const road: Playlist = {
      id: "pl-1",
      name: "Road",
      entry: [song("a", "First"), song("b", "Second")],
      songCount: 2,
    };
    expect(widgets.addPlaylist(road)).toBe(true);
    expect(widgets.isPlaylistChosen("pl-1")).toBe(true);
    expect(widgets.playlists[0]!.songs.map((entry) => entry.id)).toEqual(["a", "b"]);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.args?.config).toMatchObject({
      playlists: [{ id: "pl-1", name: "Road", songs: [{ id: "a" }, { id: "b" }] }],
    });

    expect(widgets.addPlaylist({ id: "empty", name: "Empty", entry: [] })).toBe(false);
    expect(widgets.error).toContain("no songs");
    expect(widgets.addPlaylist({ id: "https://x", name: "Bad", entry: [song("a")] })).toBe(false);
    expect(widgets.error).toContain("cannot be used");
    expect(widgets.addPlaylist({ id: "nameless", name: " ", entry: [song("a")] })).toBe(false);
    expect(widgets.error).toContain("needs a name");

    const long: Playlist = {
      id: "long",
      name: "Long",
      entry: Array.from({ length: MAX_WIDGET_PLAYLIST_SONGS + 5 }, (_, index) => song(`s-${index}`)),
    };
    expect(widgets.addPlaylist(long)).toBe(true);
    expect(widgets.playlists.find((entry) => entry.id === "long")?.songs).toHaveLength(MAX_WIDGET_PLAYLIST_SONGS);

    for (let index = widgets.playlists.length; index < MAX_WIDGET_PLAYLISTS; index++) {
      expect(widgets.addPlaylist({
        id: `extra-${index}`,
        name: `Extra ${index}`,
        entry: [song(`x-${index}`)],
      })).toBe(true);
    }
    expect(widgets.addPlaylist({ id: "over-cap", name: "Over", entry: [song("z")] })).toBe(false);
    expect(widgets.error).toContain(`at most ${MAX_WIDGET_PLAYLISTS}`);
    expect(widgets.playlists).toHaveLength(MAX_WIDGET_PLAYLISTS);

    expect(widgets.removePlaylist("pl-1")).toBe(true);
    expect(widgets.isPlaylistChosen("pl-1")).toBe(false);
    expect(widgets.error).toBeNull();
  });

  it("changes the widget content and persists the choice", async () => {
    const storage = useStorage();
    const { invoke, calls } = harness();
    const widgets = new WidgetStore();
    widgets.attach(invoke, "acct");
    expect(widgets.setContent("playlists")).toBe(true);
    expect(widgets.content).toBe("playlists");
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.args?.config).toMatchObject({ content: "playlists" });
    expect(JSON.parse(storage.getItem("hl.widgets.acct") ?? "{}")).toMatchObject({ content: "playlists" });
  });
});
