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

/**
 * One thing that was opened, with its contents.
 *
 * The walls are only half an offline library: an album card's play, queue and keep buttons all
 * ask the server for the album's tracks first, so without this a wall you can read but not touch
 * is what a phone in a tunnel gets. Capped, because this is a browse record and not the
 * catalogue — the catalogue is `albums`, `artists` and `playlists` above.
 */
export interface Details {
  albums: Record<string, Album>;
  artists: Record<string, Artist>;
  playlists: Record<string, Playlist>;
}

/** How many opened items of each kind are kept. Two hundred albums is a few hundred kilobytes
 *  and covers what a person actually revisits; the cap exists so the file cannot grow without
 *  end, because nothing else prunes it. */
export const DETAIL_LIMIT = 200;

export function emptyDetails(): Details {
  return { albums: {}, artists: {}, playlists: {} };
}

/**
 * Remember one opened item, evicting the oldest when the cap is reached.
 *
 * Insertion order is the record: a plain object keeps string keys in the order they were added,
 * so the front is the least recently *added*. Re-remembering something moves it to the back,
 * which makes this least-recently-opened without a counter or a timestamp.
 */
export function rememberDetail<T>(
  map: Record<string, T>,
  id: string,
  value: T,
  limit = DETAIL_LIMIT,
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, held] of Object.entries(map)) {
    if (key !== id) out[key] = held;
  }
  out[id] = value;
  const keys = Object.keys(out);
  for (let index = 0; index < keys.length - limit; index += 1) {
    const key = keys[index];
    if (key !== undefined) delete out[key];
  }
  return out;
}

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
  /** Opened items, for the screens the walls lead to. Absent in a snapshot written before it
   *  existed, which is why it is optional rather than version 2: discarding a snapshot would
   *  throw away a catalogue that an offline launch has no way to fetch again. */
  details?: Details;
}

/** The one command surface this needs, so a test can pass a fake. */
export type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

const KEY = "library";

function emptyResults(): SearchResults {
  return { artists: [], albums: [], songs: [] };
}

/** Older snapshots may contain duplicate ids after an album moves between server pages. */
function catalogRows<T extends { id: string }>(value: unknown): T[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.filter((row): row is T => {
    if (typeof row !== "object" || !row || typeof row.id !== "string" || seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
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

  const albums = catalogRows<Album>(value["albums"]);
  const artists = catalogRows<Artist>(value["artists"]);
  const playlists = catalogRows<Playlist>(value["playlists"]);
  const songs = catalogRows<Song>(value["songs"]);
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
    details: readDetails(value["details"]),
  };
}

/** The opened items, tolerant of a snapshot written before this existed and of a damaged map. */
export function readDetails(raw: unknown): Details {
  const details = emptyDetails();
  if (typeof raw !== "object" || raw === null) return details;
  const value = raw as Record<string, unknown>;
  const take = <T>(kind: "albums" | "artists" | "playlists"): Record<string, T> => {
    const held = value[kind];
    if (typeof held !== "object" || held === null || Array.isArray(held)) return {};
    const out: Record<string, T> = {};
    for (const [id, entry] of Object.entries(held as Record<string, unknown>)) {
      if (typeof entry === "object" && entry !== null) out[id] = entry as T;
    }
    return out;
  };
  details.albums = take<Album>("albums");
  details.artists = take<Artist>("artists");
  details.playlists = take<Playlist>("playlists");
  return details;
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
  const out = [...new Map(fetched.map((album) => [album.id, album])).values()];
  const seen = new Set(out.map((album) => album.id));
  for (let index = fetched.length; index < cached.length; index += 1) {
    const kept = cached[index];
    if (kept && !seen.has(kept.id)) {
      out.push(kept);
      seen.add(kept.id);
    }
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

/** Write the snapshot; report whether it reached disk so a full device cannot promise offline use. */
export async function saveSnapshot(
  invoke: Invoke | null,
  accountId: string,
  snapshot: Snapshot,
): Promise<boolean> {
  if (!invoke || !accountId) return false;
  try {
    await invoke("cache_put", { accountId, key: KEY, value: JSON.stringify(snapshot) });
    return true;
  } catch {
    return false;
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