import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import LocalLibrary from "./LocalLibrary.svelte";
import { LocalLibraryStore, type LocalTrack } from "../lib/local/store.svelte";
import type { PlayerStore } from "../lib/player/store.svelte";
import {
  EMPTY_EXPLANATION,
  REMOVE_SOURCE_CONFIRM,
  REMOVE_TRACK_CONFIRM,
  statusNote,
} from "../lib/local/copy";

const PLAYER = { track: null, playing: false } as unknown as PlayerStore;

function track(patch: Partial<LocalTrack> & { id: string; title: string }): LocalTrack {
  return {
    sourceId: "src:one",
    artist: "Artist",
    album: "Album",
    albumArtist: "Artist",
    trackNumber: null,
    discNumber: null,
    year: null,
    durationMs: 185000,
    suffix: "mp3",
    bytes: 2_500_000,
    status: "ready",
    reason: "",
    hasCover: false,
    ...patch,
  };
}

function store(tracks: LocalTrack[] = [], sources = [] as LocalLibraryStore["sources"]) {
  const local = new LocalLibraryStore();
  local.available = true;
  local.platform = "ios";
  local.tracks = tracks;
  local.sources = sources;
  return local;
}

function renderLibrary(
  local: LocalLibraryStore,
  options: { connected?: boolean; canUpload?: boolean; accountId?: string } = {},
): string {
  return render(LocalLibrary, {
    props: {
      local,
      player: PLAYER,
      connected: options.connected ?? false,
      canUpload: options.canUpload ?? false,
      accountId: options.accountId ?? "",
    },
  }).body;
}

describe("LocalLibrary", () => {
  it("renders the header, summary, actions and empty state without showing paths", () => {
    const html = renderLibrary(store());
    expect(html).toContain("On this device");
    expect(html).toContain("0 songs");
    expect(html).toContain("Add files…");
    expect(html).toContain("Add folder…");
    expect(html).toContain("Refresh");
    expect(html).toContain(EMPTY_EXPLANATION);
    expect(html).toContain("Files stay where they are");
    expect(html).toContain("separate from Downloads");
    expect(html).not.toContain("/Users/");
    expect(html).not.toContain("file://");
  });

  it("lists tracks with metadata and unavailable reasons", () => {
    const local = store([
      track({ id: "ll:ready", title: "Ready Song", hasCover: true }),
      track({
        id: "ll:cloud", title: "Cloud Song", status: "cloud", reason: "",
      }),
      track({
        id: "ll:missing", title: "Missing Song", status: "missing",
        reason: "That file is no longer there.",
      }),
      track({
        id: "ll:unreadable", title: "Broken Song", status: "unreadable",
        reason: "That file could not be read.",
      }),
    ]);
    const html = renderLibrary(local);
    expect(html).toContain("4 songs");
    expect(html).toContain("Ready Song");
    expect(html).toContain("Artist");
    expect(html).toContain("Album");
    expect(html).toContain("Cloud Song");
    expect(html).toContain("In iCloud");
    expect(html).toContain("Missing Song");
    expect(html).toContain("That file is no longer there.");
    expect(html).toContain("Broken Song");
    expect(html).toContain("That file could not be read.");
    expect(html).not.toContain("download");
  });

  it("shows Upload to server only when connected, allowed and bound to an account", () => {
    const local = store([track({ id: "ll:one", title: "A Song" })]);

    const connected = renderLibrary(local, {
      connected: true, canUpload: true, accountId: "acc-1",
    });
    expect(connected).toContain("Upload to server");
    expect(connected).toContain("Remove from library");

    for (const options of [
      { connected: false, canUpload: true, accountId: "acc-1" },
      { connected: true, canUpload: false, accountId: "acc-1" },
      { connected: true, canUpload: true, accountId: "" },
    ]) {
      const html = renderLibrary(local, options);
      expect(html).not.toContain("Upload to server");
      expect(html).toContain("Remove from library");
    }
  });

  it("lists sources with a Remove source action", () => {
    const local = store([], [
      {
        id: "src:one", kind: "folder", label: "Music", lastOkAt: 1,
        trackCount: 5, readyCount: 2,
      },
    ]);
    const html = renderLibrary(local, { connected: true });
    expect(html).toContain("Music");
    expect(html).toContain("Remove source");
  });

  it("explains cloud, missing and unreadable rows and uses never-deletes wording for removal", () => {
    expect(statusNote({ status: "cloud", reason: "" })).toContain("In iCloud");
    expect(statusNote({ status: "missing", reason: "Gone now." })).toBe("Gone now.");
    expect(statusNote({ status: "unreadable", reason: "" })).toContain("could not be read");
    expect(statusNote({ status: "ready", reason: "" })).toBe("");

    const copy = `${REMOVE_TRACK_CONFIRM} ${REMOVE_SOURCE_CONFIRM}`.toLowerCase();
    expect(copy).toContain("stays where it is");
    expect(copy).toContain("files stay where they are");
    expect(copy).not.toMatch(/\b(delete|deletes|deleted|erase|destroy|trash)\b/);
  });
});
