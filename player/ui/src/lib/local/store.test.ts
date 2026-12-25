/* What the page is allowed to know and ask of the on-device library. */

import { describe, expect, it, vi } from "vitest";
import { LocalLibraryStore } from "./store.svelte";
import { isLocalId, normaliseListing, uploadSummary } from "./types";
import { nativeInvoke } from "../subsonic";

const READY_RAW = {
  id: "ll:aaa",
  sourceId: "src:one",
  title: "Ready Song",
  artist: "The Artist",
  album: "The Album",
  albumArtist: "The Album Artist",
  trackNumber: 2,
  discNumber: 1,
  year: 2024,
  durationMs: 185000,
  suffix: "mp3",
  bytes: 2_500_000,
  status: "ready",
  reason: "",
  hasCover: true,
};

const LISTING_RAW = {
  tracks: [
    READY_RAW,
    { ...READY_RAW, id: "ll:cloud", title: "Cloud Song", status: "cloud", reason: "That file could not be downloaded.", hasCover: false },
    { ...READY_RAW, id: "ll:missing", title: "Missing Song", status: "missing", reason: "That file is no longer there." },
    { ...READY_RAW, id: "ll:unreadable", title: "Broken Song", status: "unreadable", reason: "That file could not be read." },
    { ...READY_RAW, id: "ll:stripped", title: "Extra Fields", path: "/secret/folder/file.mp3", relativePath: "folder/file.mp3", bookmark: "bookmark-secret", location: "file:///secret", url: "https://secret.example/file" },
    null,
    { ...READY_RAW, id: "" },
    { ...READY_RAW, id: "ll:bad", status: "downloading" },
    { ...READY_RAW, id: "ll:notitle", title: 42 },
    "nope",
  ],
  sources: [
    { id: "src:one", kind: "folder", label: "Music", lastOkAt: 1700000000000, trackCount: 5, readyCount: 2, path: "/secret/folder", bookmark: "bookmark-secret" },
    { id: "src:two", kind: "file", label: "Song.mp3", lastOkAt: null, trackCount: 1, readyCount: 1 },
    { id: "src:bad", kind: "url", label: "Remote", trackCount: 1, readyCount: 1 },
    { id: "", kind: "folder", label: "Empty" },
  ],
};

function harness(answers: Record<string, unknown> = {}) {
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command in answers) {
      const answer = answers[command];
      return typeof answer === "function" ? (answer as (a?: unknown) => unknown)(args) : answer;
    }
    return undefined;
  });
  return { invoke, calls };
}

async function opened(answers: Record<string, unknown> = {}) {
  const { invoke, calls } = harness({
    local_status: { available: true, platform: "ios" },
    local_list: LISTING_RAW,
    ...answers,
  });
  const store = new LocalLibraryStore();
  store.attach(invoke);
  await store.open();
  return { store, invoke, calls };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("capability", () => {
  it("is unavailable without an invoke", async () => {
    const store = new LocalLibraryStore();
    store.attach(null);
    expect(await store.status()).toBe(false);
    expect(store.available).toBe(false);
    expect(store.ready).toBe(false);
    expect(store.tracks).toEqual([]);
    expect(store.sources).toEqual([]);
  });

  it("is unavailable when local_status throws, with no error raised", async () => {
    const { invoke } = harness({
      local_status: () => {
        throw new Error("command local_status not found");
      },
    });
    const store = new LocalLibraryStore();
    store.attach(invoke);
    expect(await store.status()).toBe(false);
    expect(store.available).toBe(false);
    expect(store.error).toBeNull();
  });

  it("does not attach in a plain browser where nativeInvoke() is absent", () => {
    delete (globalThis as { __TAURI__?: unknown }).__TAURI__;
    expect(nativeInvoke()).toBeNull();
  });

  it("reads availability and platform from local_status", async () => {
    const { invoke, calls } = harness({ local_status: { available: true, platform: "ios" } });
    const store = new LocalLibraryStore();
    store.attach(invoke);
    expect(await store.status()).toBe(true);
    expect(store.available).toBe(true);
    expect(store.platform).toBe("ios");
    expect(calls[0]?.command).toBe("local_status");
    expect(calls[0]?.args).toBeUndefined();
  });
});

describe("opening and the listing", () => {
  it("normalises tracks and sources and preserves unavailable reasons", async () => {
    const { store, calls } = await opened();
    expect(calls.map((call) => call.command)).toEqual(["local_status", "local_list"]);
    expect(store.tracks.map((track) => track.id)).toEqual([
      "ll:aaa", "ll:cloud", "ll:missing", "ll:unreadable", "ll:stripped",
    ]);
    const cloud = store.tracks.find((track) => track.id === "ll:cloud");
    expect(cloud?.status).toBe("cloud");
    expect(cloud?.reason).toBe("That file could not be downloaded.");
    expect(store.tracks.find((track) => track.id === "ll:missing")?.reason)
      .toBe("That file is no longer there.");
    expect(store.sources.map((source) => source.id)).toEqual(["src:one", "src:two"]);
    expect(store.ready).toBe(true);
    expect(store.loading).toBe(false);
    expect(store.error).toBeNull();
  });

  it("keeps no path, bookmark or location on any page-facing object", async () => {
    const { store } = await opened();
    const serialized = JSON.stringify({ tracks: store.tracks, sources: store.sources });
    for (const forbidden of ["path", "relativePath", "bookmark", "location", "url", "/secret", "secret.example"]) {
      expect(serialized).not.toContain(forbidden);
    }
    expect(Object.keys(store.tracks[0]!).sort()).toEqual([
      "album", "albumArtist", "artist", "bytes", "discNumber", "durationMs", "hasCover",
      "id", "reason", "sourceId", "status", "suffix", "title", "trackNumber", "year",
    ]);
  });

  it("returns an empty listing from a malformed catalog answer", () => {
    expect(normaliseListing(null)).toEqual({ tracks: [], sources: [] });
    expect(normaliseListing("garbage")).toEqual({ tracks: [], sources: [] });
    expect(normaliseListing({ tracks: [{ id: "ll:x", sourceId: "s", title: "T", status: "ready" }] }).tracks)
      .toEqual([{
        id: "ll:x", sourceId: "s", title: "T", artist: "", album: "", albumArtist: "",
        trackNumber: null, discNumber: null, year: null, durationMs: 0, suffix: "", bytes: 0,
        status: "ready", reason: "", hasCover: false,
      }]);
  });
});

describe("adding and refreshing", () => {
  it("maps a cancelled file picker with no refresh", async () => {
    const { store, calls } = await opened({
      local_add_files: { cancelled: true, added: 0, skipped: 0, errors: [] },
    });
    const result = await store.addFiles();
    expect(result).toEqual({ cancelled: true, added: 0, skipped: 0, errors: [] });
    expect(calls.map((call) => call.command)).toEqual(["local_status", "local_list", "local_add_files"]);
  });

  it("adds files, reports skipped rows and refreshes the listing", async () => {
    const refreshed = { tracks: [READY_RAW], sources: [LISTING_RAW.sources[0]] };
    const { store, calls } = await opened({
      local_add_files: { cancelled: false, added: 2, skipped: 1, errors: ["one file was unreadable"] },
      local_refresh: refreshed,
    });
    const result = await store.addFiles();
    expect(result).toEqual({ cancelled: false, added: 2, skipped: 1, errors: ["one file was unreadable"] });
    expect(calls.map((call) => call.command))
      .toEqual(["local_status", "local_list", "local_add_files", "local_refresh"]);
    expect(store.tracks.map((track) => track.id)).toEqual(["ll:aaa"]);
  });

  it("adds a folder and surfaces a command failure as an error sentence", async () => {
    const { store } = await opened({
      local_add_folder: { cancelled: false, added: 3, skipped: 0, errors: [] },
      local_refresh: LISTING_RAW,
    });
    expect((await store.addFolder()).added).toBe(3);

    const failing = await opened({
      local_add_folder: () => {
        throw { kind: "config", status: null, message: "The picker is not available." };
      },
    });
    const failed = await failing.store.addFolder();
    expect(failed.added).toBe(0);
    expect(failed.errors).toEqual(["The picker is not available."]);
    expect(failing.store.error).toBe("The picker is not available.");
  });

  it("refuses add actions before the store is available", async () => {
    const { invoke, calls } = harness({});
    const store = new LocalLibraryStore();
    store.attach(invoke);
    const result = await store.addFiles();
    expect(result.added).toBe(0);
    expect(result.errors).toHaveLength(1);
    expect(calls).toHaveLength(0);
  });
});

describe("removing", () => {
  it("removes a track by id and takes the returned listing", async () => {
    const { store, calls } = await opened({
      local_remove: { tracks: [READY_RAW], sources: [LISTING_RAW.sources[0]] },
    });
    expect(store.tracks).toHaveLength(5);
    expect(await store.remove("ll:cloud")).toBe(true);
    const call = calls.find((entry) => entry.command === "local_remove");
    expect(call?.args).toEqual({ trackId: "ll:cloud" });
    expect(store.tracks.map((track) => track.id)).toEqual(["ll:aaa"]);
    expect(store.error).toBeNull();
  });

  it("removes a source by id and reports refusal without throwing", async () => {
    const { store, calls } = await opened({
      local_remove_source: { tracks: [], sources: [] },
    });
    expect(await store.removeSource("src:one")).toBe(true);
    expect(calls.find((entry) => entry.command === "local_remove_source")?.args)
      .toEqual({ sourceId: "src:one" });
    expect(store.sources).toEqual([]);

    const failing = await opened({
      local_remove_source: () => {
        throw { kind: "config", status: null, message: "The source is already gone." };
      },
    });
    expect(await failing.store.removeSource("src:one")).toBe(false);
    expect(failing.store.error).toBe("The source is already gone.");
  });
});

describe("source and cover addresses", () => {
  it("returns the loopback URL for a ready track and null for a missing one", async () => {
    const { store, calls } = await opened({
      local_source: (args?: unknown) => {
        const trackId = (args as { trackId?: string } | undefined)?.trackId;
        if (trackId === "ll:aaa") return "http://127.0.0.1:9/abc123/local/ll:aaa";
        throw { kind: "config", status: null, message: "That file is missing." };
      },
    });
    expect(await store.sourceFor("ll:aaa")).toBe("http://127.0.0.1:9/abc123/local/ll:aaa");
    expect(calls.find((entry) => entry.command === "local_source")?.args).toEqual({ trackId: "ll:aaa" });
    expect(await store.sourceFor("ll:missing")).toBeNull();
    expect(await store.sourceFor("server-42")).toBeNull();
  });

  it("resolves a local cover data URL or null without throwing", async () => {
    const { store, calls } = await opened({
      local_cover: (args?: unknown) => {
        const trackId = (args as { trackId?: string } | undefined)?.trackId;
        if (trackId === "ll:aaa") return "data:image/png;base64,AAAA";
        if (trackId === "ll:cloud") return null;
        throw new Error("cover failed");
      },
    });
    expect(await store.coverFor("ll:aaa")).toBe("data:image/png;base64,AAAA");
    expect(calls.find((entry) => entry.command === "local_cover")?.args).toEqual({ trackId: "ll:aaa" });
    expect(await store.coverFor("ll:cloud")).toBeNull();
    expect(await store.coverFor("ll:missing")).toBeNull();
    expect(await store.coverFor("not-local")).toBeNull();
  });
});

describe("uploading", () => {
  it("marks the row in flight, sends camelCase ids and maps the result counts", async () => {
    const pending = deferred<unknown>();
    const { invoke, calls } = harness({
      local_status: { available: true, platform: "ios" },
      local_list: LISTING_RAW,
      local_upload: () => pending.promise,
    });
    const store = new LocalLibraryStore();
    store.attach(invoke);
    await store.open();

    const upload = store.upload("acct-1", "ll:aaa");
    expect(store.uploads.get("ll:aaa")).toBe("uploading");
    expect(calls.find((entry) => entry.command === "local_upload")?.args)
      .toEqual({ accountId: "acct-1", trackId: "ll:aaa" });
    expect(await store.upload("acct-1", "ll:aaa")).toBeNull();
    expect(calls.filter((entry) => entry.command === "local_upload")).toHaveLength(1);

    const answer = {
      imported: 1, skipped: 0, failed: 0, files: ["Ready.wav"], errors: [],
      trackIds: ["t1"], playlistIds: ["p1"],
    };
    pending.resolve(answer);
    const result = await upload;
    expect(result).toEqual(answer);
    expect(store.uploads.get("ll:aaa")).toBe("done");
    expect(store.uploadNote.get("ll:aaa")).toBe(uploadSummary({
      imported: 1, skipped: 0, failed: 0, files: ["Ready.wav"], errors: [],
      trackIds: ["t1"], playlistIds: ["p1"],
    }));
    expect(store.uploadNote.get("ll:aaa")).toContain("1 imported");
  });

  it("reports a failure sentence and allows retry", async () => {
    let attempt = 0;
    const { invoke } = harness({
      local_status: { available: true, platform: "ios" },
      local_list: LISTING_RAW,
      local_upload: () => {
        attempt++;
        if (attempt === 1) throw { kind: "config", status: null, message: "that file is empty" };
        return {
          imported: 0, skipped: 1, failed: 0, files: [], errors: [], trackIds: [], playlistIds: [],
        };
      },
    });
    const store = new LocalLibraryStore();
    store.attach(invoke);
    await store.open();

    expect(await store.upload("acct-1", "ll:aaa")).toBeNull();
    expect(store.uploads.get("ll:aaa")).toBe("error");
    expect(store.uploadNote.get("ll:aaa")).toBe("that file is empty");

    const retry = await store.upload("acct-1", "ll:aaa");
    expect(attempt).toBe(2);
    expect(retry?.skipped).toBe(1);
    expect(store.uploads.get("ll:aaa")).toBe("done");
    expect(store.uploadNote.get("ll:aaa")).toBe("0 imported, 1 skipped");
  });

  it("refuses without an account or local id and reports an invalid result", async () => {
    const { store, calls } = await opened({
      local_upload: { nope: true },
    });
    expect(await store.upload("", "ll:aaa")).toBeNull();
    expect(await store.upload("acct-1", "server-42")).toBeNull();
    expect(calls.filter((entry) => entry.command === "local_upload")).toHaveLength(0);

    expect(await store.upload("acct-1", "ll:aaa")).toBeNull();
    expect(store.uploads.get("ll:aaa")).toBe("error");
    expect(store.uploadNote.get("ll:aaa")).toBe("The server did not return an import result.");
  });
});

describe("mapping a local track to a Song", () => {
  it("maps metadata, duration, suffix and cover marker, never a path", async () => {
    const { store } = await opened();
    const track = store.tracks.find((row) => row.id === "ll:aaa")!;
    const song = store.toSong(track);
    expect(song).toEqual({
      id: "ll:aaa",
      title: "Ready Song",
      artist: "The Artist",
      album: "The Album",
      albumArtist: "The Album Artist",
      duration: 185,
      suffix: "mp3",
      size: 2_500_000,
      track: 2,
      discNumber: 1,
      year: 2024,
      coverArt: "ll:aaa",
    });
    expect("path" in song).toBe(false);
  });

  it("omits absent numbers and has no cover marker without cover art", async () => {
    const { store } = await opened();
    const cloud = store.tracks.find((row) => row.id === "ll:cloud")!;
    const song = store.toSong(cloud);
    expect(song.coverArt).toBeUndefined();
    expect(song.track).toBe(2);
    const bare = normaliseListing({
      tracks: [{ id: "ll:bare", sourceId: "s", title: "Bare", status: "ready" }],
    }).tracks[0]!;
    const mapped = store.toSong(bare);
    expect(mapped.track).toBeUndefined();
    expect(mapped.discNumber).toBeUndefined();
    expect(mapped.year).toBeUndefined();
    expect(mapped.duration).toBe(0);
    expect(mapped.coverArt).toBeUndefined();
  });

  it("recognises only the ll: prefix", () => {
    expect(isLocalId("ll:abc")).toBe(true);
    expect(isLocalId("ll:")).toBe(false);
    expect(isLocalId("local:abc")).toBe(false);
    expect(isLocalId("42")).toBe(false);
    expect(isLocalId(undefined)).toBe(false);
    expect(isLocalId(null)).toBe(false);
  });
});
