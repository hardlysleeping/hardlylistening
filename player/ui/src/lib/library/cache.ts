/* What the library remembers between launches, and what it does with it.
 *
 * The rule this file exists to keep: **opening the app paints before it asks.** A snapshot of the
 * last sync is on disk, so a phone in a tunnel still shows its albums, artists and playlists; the
 * refresh that follows is what turns "what I had" into "what is there now". Titles and ids are the
 * snapshot's only job — the bytes behind a `<img>` are `cache.rs`'s, served from the loopback
 * listener so no page code ever handles a path.
 *
 * A snapshot is never trusted: it is parsed, checked and thrown away whole if it is not the shape
 * this version writes. Half a catalogue is worse than none.
 */

import type { Album, AlbumListType, Artist, Playlist, SearchResults, Song } from "../subsonic";

/** The shape written to disk. `version` is the contract: an unknown version is discarded. */
export interface Snapshot {
  version: 1;
  savedAt: number;
  listType: AlbumListType;
  albums: Album[];
  albumsDone: boolean;
  artists: Artist[];
  playlists: Playlist[];
  songs: Song[];
  starred: SearchResults;
  starredIds: string[];
}

/** The one command surface this needs, so a test can pass a fake. */
export type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

const KEY = "library";

function emptyResults(): SearchResults {
  return { artists: [], albums: [], songs: [] };
}

/** Read one snapshot out of whatever was in the file. `null` means "nothing usable here". */
export function readSnapshot(raw: string | null): Snapshot | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const value = parsed as Record<string, unknown>;
  if (value["version"] !== 1) return null;

  const albums = Array.isArray(value["albums"]) ? (value["albums"] as Album[]) : [];
  const artists = Array.isArray(value["artists"]) ? (value["artists"] as Artist[]) : [];
  const playlists = Array.isArray(value["playlists"]) ? (value["playlists"] as Playlist[]) : [];
  const songs = Array.isArray(value["songs"]) ? (value["songs"] as Song[]) : [];
  const starredRaw = value["starred"];
  const starred =
    typeof starredRaw === "object" && starredRaw !== null
      ? {
          artists: Array.isArray((starredRaw as Record<string, unknown>)["artists"])
            ? ((starredRaw as Record<string, unknown>)["artists"] as SearchResults["artists"])
            : [],
          albums: Array.isArray((starredRaw as Record<string, unknown>)["albums"])
            ? ((starredRaw as Record<string, unknown>)["albums"] as SearchResults["albums"])
            : [],
          songs: Array.isArray((starredRaw as Record<string, unknown>)["songs"])
            ? ((starredRaw as Record<string, unknown>)["songs"] as SearchResults["songs"])
            : [],
        }
      : emptyResults();
  const starredIds = Array.isArray(value["starredIds"])
    ? (value["starredIds"] as unknown[]).filter((id): id is string => typeof id === "string")
    : starred.songs.map((song) => song.id);

  return {
    version: 1,
    savedAt: typeof value["savedAt"] === "number" ? value["savedAt"] : 0,
    listType: typeof value["listType"] === "string" ? (value["listType"] as AlbumListType) : "alphabeticalByName",
    albums,
    albumsDone: value["albumsDone"] === true,
    artists,
    playlists,
    songs,
    starred,
    starredIds,
  };
}

/**
 * The album list after a run of freshly fetched pages.
 *
 * The server's order wins for the stretch it answered: those positions are replaced, not merged
 * by id, so an album that moved in the catalogue moves here too. Whatever the cached list held
 * beyond the fetched stretch is kept — the tail is still the last answer the server gave for it,
 * and keeping it is what makes an interrupted sync useful instead of destructive.
 */
export function applyAlbumPages(cached: Album[], pages: Album[][]): Album[] {
  const fetched = pages.flat();
  if (!fetched.length) return cached;
  const out = fetched.slice();
  for (let index = fetched.length; index < cached.length; index += 1) {
    const kept = cached[index];
    if (kept) out.push(kept);
  }
  return out;
}

/** Load the account's snapshot, or `null` when there is none (or no native side). */
export async function loadSnapshot(invoke: Invoke | null, accountId: string): Promise<Snapshot | null> {
  if (!invoke || !accountId) return null;
  try {
    const raw = await invoke("cache_get", { accountId, key: KEY });
    return typeof raw === "string" ? readSnapshot(raw) : null;
  } catch {
    // A build without the cache commands (or a read the platform refused) is not an error the
    // person can act on: the network answer is still coming.
    return null;
  }
}

/** Write the snapshot. Failure is silent for the same reason: the session is unaffected. */
export async function saveSnapshot(
  invoke: Invoke | null,
  accountId: string,
  snapshot: Snapshot,
): Promise<void> {
  if (!invoke || !accountId) return;
  try {
    await invoke("cache_put", { accountId, key: KEY, value: JSON.stringify(snapshot) });
  } catch {
    /* a full disk, a locked folder: the next sync tries again */
  }
}

/** Forget everything this account saved on the device. */
export async function clearSnapshot(invoke: Invoke | null, accountId: string): Promise<void> {
  if (!invoke || !accountId) return;
  try {
    await invoke("cache_clear", { accountId });
  } catch {
    /* nothing to tell a person who is signing out */
  }
}