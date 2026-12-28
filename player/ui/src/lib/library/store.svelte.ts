/* The library, loaded lazily.
 *
 * The rule this file exists to enforce: **opening the app asks for one page of albums and
 * nothing else.** The old bridge asked for every album, then `getAlbum` for each one, then
 * every playlist and `getPlaylist` for each — a whole library before the first screen. Here a
 * page is a page, an album's tracks arrive when the album is opened, and an artist's albums
 * arrive when the artist is opened.
 *
 * Results are kept by the server's own id. There is no synthetic id, no second numbering, and
 * no snapshot shaped like the old `/api/library`.
 */

import type { Album, AlbumListType, Artist, ListeningActivity, MusicServer, Playlist, PlaylistChange, SearchResults, Song } from "../subsonic";
import { NotSubsonicError, SubsonicError, TransportError } from "../subsonic";
import {
  HISTORY_REASONS,
  applyHistoryPlay,
  historyAvailability as resolveHistoryAvailability,
  historyNow,
  mergeHistory,
  type HistoryAvailability,
  type PlayHistory,
} from "../hardly/history";
import {
  INCOGNITO_REASONS,
  INCOGNITO_UPDATE_MESSAGE,
  incognitoIconState,
  type IncognitoState,
  type IncognitoSupport,
} from "../hardly/incognito";
import type {
  ShareAnswer,
  ShareReceipt,
  ShareSupport,
  ShareThread,
  SocialDiscussionAnswer,
  SocialDiscussionKind,
  SocialDiscussionSupport,
  SocialDiscussionThread,
} from "../hardly/social";
import type { HardlyPin, PinKind, PinSupport } from "../hardly/pins";
import {
  applyAlbumPages,
  clearSnapshot,
  emptyDetails,
  loadSnapshot,
  readDetails,
  rememberDetail,
  saveSnapshot,
  type Details,
  type Invoke,
  type PendingMutation,
  type Snapshot,
} from "./cache";

const PAGE_SIZE = 50;

/** How far one background sync will page. Far past any catalogue this player has seen; the
 *  number exists so a server that never says "no more" cannot spin forever. */
const MAX_SYNC_PAGES = 400;

/** Pages between snapshot writes. Writing after every page would rewrite a megabyte of JSON
 *  dozens of times for a large catalogue, and the page in hand is already on screen. */
const SAVE_EVERY = 10;
const OFFLINE_SAVE_ERROR = "This device could not save the library for offline use. Check free storage and try again.";

/** How long a history read is reused before asking the server again. */
export const HISTORY_FRESH_MS = 600_000;
export const HISTORY_CHANGED_MESSAGE = "The account changed before the play history arrived.";

/** A write that never reached a server answer may be retried; a refusal is final. */
function isTransient(error: unknown): boolean {
  return error instanceof TransportError ||
    error instanceof NotSubsonicError ||
    (error instanceof SubsonicError && error.isRateLimit);
}

export type LibraryView = "albums" | "artists" | "playlists" | "favorites" | "search";

/** Where the snapshot lives. Absent in a browser, where there is no device folder. */
export interface AttachOptions {
  accountId?: string;
  invoke?: Invoke | null;
  /** `false` binds the server without starting the refresh. A preview that seeds its own
   *  library, and the contract test that counts what one page costs, both need that. */
  refresh?: boolean;
}

export class Library {
  albums = $state<Album[]>([]);
  artists = $state<Artist[]>([]);
  playlists = $state<Playlist[]>([]);

  /** Set when the server has no more album pages. */
  albumsDone = $state(false);
  loadingAlbums = $state(false);
  loadingArtists = $state(false);
  loadingPlaylists = $state(false);
  playlistsError = $state<string | null>(null);
  loadingDetail = $state(false);
  error = $state<string | null>(null);

  /** The open album / artist / playlist, with its contents. `null` when nothing is open. */
  album = $state<Album | null>(null);
  artist = $state<Artist | null>(null);
  playlist = $state<Playlist | null>(null);

  results = $state<SearchResults>({ artists: [], albums: [], songs: [] });
  /** The term those results answer. The box can be edited after a search without re-running it,
   * so the screen names what it is showing rather than echoing what is being typed. */
  lastQuery = $state("");
  starred = $state<SearchResults>({ artists: [], albums: [], songs: [] });
  starredLoaded = $state(false);

  /** The flat song pool the Songs view draws: one `getRandomSongs` page, which every server
   *  that speaks the protocol answers. Not the whole catalogue — a page of it, on purpose. */
  songs = $state<Song[]>([]);
  loadingSongs = $state(false);

  /** Cover art addresses, by `coverArt` id. The URL carries its own credential, so an `<img>`
   *  can use it directly; one request per id, remembered for the session. */
  covers = $state<Record<string, string>>({});

  /** Starred song ids, as a Set the rows can ask in O(1). */
  starredIds = $state<Set<string>>(new Set());

  /** True while the wall is showing the last sync from this device rather than a fresh answer. */
  fromDevice = $state(false);
  /** True while a background refresh is running. The wall stays usable throughout. */
  syncing = $state(false);
  /** When the snapshot on screen was written. Zero when it came from the network. */
  savedAt = $state(0);
  /** True when the screen that is open came from this device, not from an answer just now. */
  detailFromDevice = $state(false);
  /** The album, artist or playlist whose open failed, so "Try again" can retry that and not
   *  something else. Null when nothing is pending. */
  failedDetail = $state<{ kind: "album" | "artist" | "playlist"; id: string } | null>(null);

  /** The account-wide incognito switch, read on Activity open and never cached across accounts. */
  incognito = $state<IncognitoState>(incognitoIconState());
  /** Writes accepted on this device that the server has not answered yet. */
  pending = $state<PendingMutation[]>([]);
  /** Whether the connected server advertises HardlyListening pins (`hardlyPins`). */
  pinsSupported = $state(false);
  /** The member's hydrated pins, in the server's saved order. */
  pins = $state<HardlyPin[]>([]);
  pinsError = $state("");

  #server: MusicServer | null = null;
  #generation = 0;
  #flushing: Promise<void> | null = null;
  #localPlaylistSeq = 0;
  #detailRequest = 0;
  #incognitoRequest = 0;
  #pinsRequest = 0;
  #coverRequests = new Map<string, Promise<string | null>>();
  /** Large renders (the fullscreen disc) live apart from the wall's 300 px map. */
  #largeCovers = new Map<string, string>();
  #largeRequests = new Map<string, Promise<string | null>>();
  #artActive = 0;
  #artWaiting: (() => void)[] = [];
  #songsRequest: Promise<boolean> | null = null;
  #playlistsRequest: Promise<void> | null = null;
  /** The member's own play history, plus when it was read. Written to the device snapshot. */
  #history: { data: PlayHistory; fetchedAt: number } | null = null;
  /** Whether `#history` includes a server read, or only plays recorded on this device. */
  #historyComplete = false;
  #historyRequest: { generation: number; promise: Promise<PlayHistory> } | null = null;
  #invoke: Invoke | null = null;
  #accountId = "";
  #details = $state.raw<Details>(emptyDetails());
  #previewedPlaylists = new WeakSet<Playlist>();
  #playlistPreviewQueue: Promise<void> = Promise.resolve();
  /** A pending write of the browse record. Opening five albums in a row is one write, not five. */
  #saveChain: Promise<void> = Promise.resolve();
  #savePending: ReturnType<typeof setTimeout> | null = null;
  #offset = 0;
  #listType: AlbumListType = "alphabeticalByName";
  #lastPageIds = "";

  attach(server: MusicServer, options: AttachOptions = {}): void {
    this.#server = server;
    this.#invoke = options.invoke ?? null;
    this.#accountId = options.accountId ?? "";
    this.#reset();
    // Paint from this device, then ask the server. Both, in that order, always: the order is
    // what makes the app open with a library instead of an empty wall.
    if (options.refresh !== false) void this.resume();
  }

  get ready(): boolean {
    return this.#server !== null;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  /** Sign-out. `attach` is the only way in, so this is the only way back out. */
  detach(): void {
    this.#server = null;
    this.#invoke = null;
    this.#accountId = "";
    this.#reset();
    this.error = null;
    this.fromDevice = false;
    this.syncing = false;
    this.savedAt = 0;
    this.detailFromDevice = false;
    this.failedDetail = null;
    this.#details = emptyDetails();
    this.#cancelSave();
  }

  /** A person removed this account: its catalogue must not outlive it on the device. */
  async forget(accountId: string): Promise<void> {
    await clearSnapshot(this.#invoke, accountId);
  }

  historyAvailability(offline = false): HistoryAvailability {
    const support = this.#server?.historySupport?.() ?? (this.#server?.history ? "available" : "plain");
    return resolveHistoryAvailability(this.#history !== null, offline, support);
  }

  async loadHistory(offline = false): Promise<{ history: PlayHistory; now: number }> {
    const availability = this.historyAvailability(offline);
    if (availability.state !== "available") throw new Error(availability.reason);
    const support = this.#server?.historySupport?.() ?? (this.#server?.history ? "available" : "plain");
    const current = Date.now();
    if (this.#history && (offline || support !== "available" || (this.#historyComplete && current - this.#history.fetchedAt < HISTORY_FRESH_MS))) {
      return {
        history: this.#history.data,
        now: historyNow(this.#history.data, this.#history.fetchedAt, current),
      };
    }
    const generation = this.#generation;
    let request = this.#historyRequest;
    if (!request || request.generation !== generation) {
      const server = this.#server;
      if (!server?.history) throw new Error(HISTORY_REASONS.plain);
      const promise = server.history().then((data) => {
        if (data === null) throw new Error(HISTORY_REASONS.plain);
        return data;
      });
      request = { generation, promise };
      this.#historyRequest = request;
    }
    let data: PlayHistory;
    try {
      data = await request.promise;
    } catch (error) {
      if (this.#historyRequest === request) this.#historyRequest = null;
      if (generation !== this.#generation) throw new Error(HISTORY_CHANGED_MESSAGE);
      throw error;
    }
    if (generation !== this.#generation) throw new Error(HISTORY_CHANGED_MESSAGE);
    if (this.#historyRequest === request) this.#historyRequest = null;
    const fetchedAt = Date.now();
    // Plays recorded on this device while it was offline stay in the history when the server
    // read arrives later: the newest time for each song wins.
    const merged = mergeHistory(data, this.#history?.data ?? null);
    this.#history = { data: merged, fetchedAt };
    this.#historyComplete = true;
    this.#queueSave();
    return { history: merged, now: historyNow(merged, fetchedAt, fetchedAt) };
  }

  /** A play that started on this device counts at the effective local time, online or not. */
  noteScrobble(songId: string): void {
    if (!this.#history) {
      // A server without the history extension has no shuffle rules to keep accurate; playing
      // a song there must not turn the feature on with a one-song history.
      const support = this.#server?.historySupport?.() ?? (this.#server?.history ? "available" : "plain");
      if (support !== "available") return;
      const nowMs = Date.now();
      const asOf = Math.floor(nowMs / 1000);
      this.#history = {
        data: { asOf, lastPlayed: { [songId]: asOf } },
        fetchedAt: nowMs,
      };
    } else {
      const now = historyNow(this.#history.data, this.#history.fetchedAt, Date.now());
      this.#history = {
        data: applyHistoryPlay(this.#history.data, songId, now),
        fetchedAt: this.#history.fetchedAt,
      };
    }
    this.#queueSave();
  }

  #reset(): void {
    this.#generation++;
    this.#flushing = null;
    const incognitoSupport = this.incognitoSupport();
    this.#incognitoRequest++;
    this.incognito = {
      available: incognitoSupport === "available",
      support: incognitoSupport,
      enabled: false,
      busy: false,
      error: "",
    };
    this.#pinsRequest++;
    this.pinsSupported = this.pinsSupport() === "available";
    this.pins = [];
    this.pinsError = "";
    this.#coverRequests.clear();
    this.#largeCovers.clear();
    this.#largeRequests.clear();
    this.covers = {};
    this.#cancelSave();
    this.#songsRequest = null;
    this.#playlistsRequest = null;
    this.#history = null;
    this.#historyComplete = false;
    this.#historyRequest = null;
    this.pending = [];
    this.#details = emptyDetails();
    this.#previewedPlaylists = new WeakSet();
    this.#playlistPreviewQueue = Promise.resolve();
    this.songs = [];
    this.loadingSongs = false;
    this.loadingPlaylists = false;
    this.playlistsError = null;
    this.syncing = false;
    this.albums = [];
    this.artists = [];
    this.playlists = [];
    this.albumsDone = false;
    this.#offset = 0;
    this.#lastPageIds = "";
    this.album = null;
    this.artist = null;
    this.playlist = null;
    this.lastQuery = "";
    this.results = { artists: [], albums: [], songs: [] };
    this.error = null;
    this.fromDevice = false;
    this.savedAt = 0;
    this.detailFromDevice = false;
  }

  /* ---- what this device remembers --------------------------------------------------------- */

  /**
   * Paint the last sync, then refresh it.
   *
   * The snapshot is what the wall shows before the network says anything — the difference
   * between an app that opens in a tunnel and an app that apologises in one. The refresh that
   * follows is what turns it into the current library, and it is deliberately not awaited.
   */
  async resume(): Promise<void> {
    if (!this.#server) return;
    await this.restore();
    void this.sync();
  }

  /**
   * Put the device's own copy back on an empty wall.
   *
   * Called on open, and again when a request empties the wall and then fails — which is what
   * "Try again" with no connection does to the album list, since a reset clears it before it
   * asks. Without this, tapping the one button the offline screen offers leaves a blank library
   * until the app is restarted.
   */
  async restore(): Promise<boolean> {
    if (!this.#server || this.albums.length) return false;
    const generation = this.#generation;
    const snapshot = await loadSnapshot(this.#invoke, this.#accountId);
    if (!snapshot || !this.#server || generation !== this.#generation) return false;
    this.albums = snapshot.albums;
    // The refresh decides this again: a snapshot saying "no more pages" would hide new albums.
    this.albumsDone = snapshot.albumsDone;
    this.#offset = snapshot.albums.length;
    this.#listType = snapshot.listType;
    this.artists = snapshot.artists;
    this.playlists = snapshot.playlists;
    this.songs = snapshot.songs;
    this.starred = snapshot.starred;
    this.starredIds = new Set(snapshot.starredIds);
    this.starredLoaded = true;
    this.fromDevice = true;
    this.savedAt = snapshot.savedAt;
    // What was open before is openable again without a single request.
    this.#details = readDetails(snapshot.details);
    if (snapshot.history) {
      this.#history = {
        data: { asOf: snapshot.history.asOf, lastPlayed: snapshot.history.lastPlayed },
        fetchedAt: snapshot.history.fetchedAt,
      };
      this.#historyComplete = false;
    }
    this.pending = snapshot.pending ? [...snapshot.pending] : [];
    // The wall's own covers come from the disk copy where there is one.
    void this.rememberCovers(this.albums.slice(0, 12).map((album) => album.coverArt));
    return true;
  }

  /**
   * Walk the catalogue and write what it finds.
   *
   * This is the whole of "grab everything new on open": pages from the top until the server says
   * there are no more, painted as they arrive and saved in batches. A catalogue that fits in one
   * page costs one request; a large one finishes in the background while the wall is usable.
   */
  async sync(): Promise<void> {
    if (!this.#server || this.syncing) return;
    const generation = this.#generation;
    this.syncing = true;
    this.error = null;
    void this.refreshPins();
    try {
      // Pending favourites and playlist edits go to the server before the walls are read, so
      // the refresh below sees the state those writes produced.
      await this.flushPending();
      if (generation !== this.#generation) return;
      // Playlists and the shuffle pool must not wait behind hundreds of album pages,
      // or disappear because one album request failed.
      const results = await Promise.allSettled([this.#syncAlbums(), this.#syncSides()]);
      if (generation !== this.#generation) return;
      const failed = results.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") {
        if (!this.albums.length && !this.artists.length && !this.playlists.length)
          this.error = failed.reason instanceof Error ? failed.reason.message : "The library did not load";
      } else {
        this.fromDevice = false;
      }
    } finally {
      if (generation === this.#generation) {
        this.syncing = false;
        await this.save();
      }
    }
  }

  async #syncAlbums(): Promise<void> {
    const server = this.#server, generation = this.#generation;
    if (!server) return;
    const pages: Album[][] = [];
    let offset = 0;
    let lastIds = "";
    let done = false;
    for (let page = 0; page < MAX_SYNC_PAGES && !done; page += 1) {
      const answer = await server.albums({
        type: this.#listType,
        offset,
        size: PAGE_SIZE,
      });
      if (generation !== this.#generation) return;
      if (!answer.albums.length) {
        done = true;
        break;
      }
      // Some servers ignore `offset`; a page of the same ids is the end of the list.
      const ids = answer.albums.map((album) => album.id).join(",");
      if (ids === lastIds) {
        done = true;
        break;
      }
      lastIds = ids;
      pages.push(answer.albums);
      offset = answer.offset + answer.albums.length;
      done = !answer.maybeMore;
      this.albums = applyAlbumPages(this.albums, pages);
      this.#offset = offset;
      this.#lastPageIds = lastIds;
      this.albumsDone = done;
      if (page === 0 || page % SAVE_EVERY === SAVE_EVERY - 1) await this.save();
    }
    if (done && generation === this.#generation) {
      this.albums = applyAlbumPages([], pages);
      this.albumsDone = true;
    }
    if (pages.length) {
      void this.rememberCovers(this.albums.slice(0, 12).map((album) => album.coverArt));
    }
  }

  /** Artists, playlists, favourites and the song pool: one call each, none of them fatal. */
  async #syncSides(): Promise<void> {
    const server = this.#server, generation = this.#generation;
    if (!server) return;
    const [artists, starred] = await Promise.all([
      server.artists().catch(() => null),
      server.starred().catch(() => null),
      this.loadPlaylists(true),
      this.loadSongs(true),
    ]);
    if (generation !== this.#generation) return;
    if (artists) this.artists = artists;
    if (starred) {
      const previous = this.starred;
      this.starred = starred;
      this.starredIds = new Set(starred.songs.map((song) => song.id));
      this.starredLoaded = true;
      this.#applyPendingStars(previous);
    }
  }

  /** Everything this store is holding, in the shape `cache.ts` writes. */
  snapshot(): Snapshot {
    return {
      version: 1,
      savedAt: Date.now(),
      listType: this.#listType,
      albums: this.albums,
      albumsDone: this.albumsDone,
      artists: this.artists,
      playlists: this.playlists,
      songs: this.songs,
      starred: this.starred,
      starredIds: [...this.starredIds],
      details: this.#details,
      ...(this.#history
        ? { history: { ...this.#history.data, fetchedAt: this.#history.fetchedAt } }
        : {}),
      ...(this.pending.length ? { pending: this.pending } : {}),
    };
  }

  /** Write the snapshot, keeping the last confirmed timestamp if storage refused the write. */
  async save(): Promise<void> {
    if (!this.#accountId || !this.#invoke) return;
    const snapshot = this.snapshot();
    const invoke = this.#invoke, account = this.#accountId, generation = this.#generation;
    const write = this.#saveChain.then(async () => {
      if (generation !== this.#generation) return;
      const saved = await saveSnapshot(invoke, account, snapshot);
      if (generation !== this.#generation) return;
      if (saved) {
        this.savedAt = snapshot.savedAt;
        if (this.error === OFFLINE_SAVE_ERROR) this.error = null;
      } else {
        this.error = OFFLINE_SAVE_ERROR;
      }
    });
    this.#saveChain = write;
    await write;
  }

  /* ---- album pages ---------------------------------------------------------------------- */

  async loadAlbums(options: { reset?: boolean; type?: AlbumListType } = {}): Promise<void> {
    if (!this.#server || this.loadingAlbums) return;
    // A refresh already walking the catalogue owns the pages; asking for one beside it would
    // mix two offsets into one list.
    if (this.syncing) return;
    if (options.reset) {
      this.albums = [];
      this.#offset = 0;
      this.albumsDone = false;
      this.#lastPageIds = "";
    }
    if (this.albumsDone) return;
    if (options.type) this.#listType = options.type;

    this.loadingAlbums = true;
    try {
      const page = await this.#server.albums({
        type: this.#listType,
        offset: this.#offset,
        size: PAGE_SIZE,
      });

      // Some servers ignore `offset`; a page of the same ids is the end of the list, not more
      // of it. Without this the wall repeats itself forever.
      const ids = page.albums.map((album) => album.id).join(",");
      if (ids && ids === this.#lastPageIds) {
        this.albumsDone = true;
        return;
      }
      this.#lastPageIds = ids;

      this.albums = [...this.albums, ...page.albums];
      this.#offset = page.offset + page.albums.length;
      this.albumsDone = !page.maybeMore || page.albums.length === 0;
    } catch (error) {
      this.error = error instanceof Error ? error.message : "The album list did not load";
      this.albumsDone = true;
      // A reset cleared the wall before the request that failed, so the device's copy is what
      // is left to show. An error is not a reason to hand back an empty library.
      await this.restore();
    } finally {
      this.loadingAlbums = false;
    }
  }

  /** The Songs view. One page of the server's random pool, kept after the first load. */
  loadSongs(refresh = false): Promise<boolean> {
    if (this.#songsRequest) return this.#songsRequest;
    const server = this.#server;
    if (!server) return Promise.resolve(false);
    if (!refresh && this.songs.length) return Promise.resolve(true);
    this.loadingSongs = true;
    const request = Promise.resolve().then(() => server.randomSongs(500))
      .then((songs) => {
        if (this.#songsRequest !== request) return false;
        this.songs = songs;
        this.#queueSave();
        return true;
      })
      .catch((error: unknown) => {
        if (this.#songsRequest === request && !this.syncing)
          this.error = error instanceof Error ? error.message : "The song list did not load";
        return false;
      }).finally(() => {
        if (this.#songsRequest === request) { this.loadingSongs = false; this.#songsRequest = null; }
      });
    this.#songsRequest = request;
    return request;
  }

  /**
   * Remember a cover address once per `coverArt` id: the copy on this device when there is one,
   * otherwise the server's address — and the bytes are fetched behind that answer so the next
   * open has them on disk. Cover art is what makes a wall readable with no connection.
   */
  async rememberCover(id: string | undefined, size = 300): Promise<string | null> {
    if (!id) return null;
    if (size !== 300) return this.#rememberLargeCover(id, size);
    const known = this.covers[id];
    if (known) return known;
    const pending = this.#coverRequests.get(id);
    if (pending) return pending;
    const generation = this.#generation;
    const request = (async () => {
      const held = await this.#artHeld(id, size);
      if (generation !== this.#generation) return null;
      if (held) { this.#setCover(id, held); return held; }
      const cached = await this.#artKeep(id, size);
      if (generation !== this.#generation) return null;
      const url = cached ?? await this.serverCover(id, size).catch(() => null);
      if (generation !== this.#generation) return null;
      // The map is a session display cache, not the on-disk keep: rows and the table read it
      // directly while cards may still hold their own resolved URL. A remote URL here is fine
      // for this session; the next launch asks the device again and offline it yields nothing.
      if (url) this.#setCover(id, url);
      return url;
    })().finally(() => { if (this.#coverRequests.get(id) === request) this.#coverRequests.delete(id); });
    this.#coverRequests.set(id, request);
    return request;
  }

  /**
   * A larger render for the fullscreen disc, cached under its own key so the wall's 300 px
   * map is untouched. When the large copy cannot be resolved (offline, or a server that
   * only keeps one size) it answers with the 300 px cover instead of no picture at all.
   */
  async #rememberLargeCover(id: string, size: number): Promise<string | null> {
    const key = `${id}:${size}`;
    const known = this.#largeCovers.get(key);
    if (known) return known;
    const pending = this.#largeRequests.get(key);
    if (pending) return pending;
    const generation = this.#generation;
    const request = (async () => {
      const held = await this.#artHeld(id, size);
      if (generation !== this.#generation) return null;
      const kept = held ?? await this.#artKeep(id, size);
      if (generation !== this.#generation) return null;
      const url = kept ?? await this.serverCover(id, size).catch(() => null);
      if (generation !== this.#generation) return null;
      if (url) {
        this.#largeCovers.set(key, url);
        return url;
      }
      return this.rememberCover(id, 300);
    })().finally(() => {
      if (this.#largeRequests.get(key) === request) this.#largeRequests.delete(key);
    });
    this.#largeRequests.set(key, request);
    return request;
  }

  /** The address of artwork this device already holds, if any. Synchronous on the Rust side. */
  async #artHeld(id: string, size: number): Promise<string | null> {
    const invoke = this.#invoke;
    if (!invoke) return null;
    try {
      const url = await invoke("art_cached", { coverArt: id, size });
      return typeof url === "string" && url ? url : null;
    } catch {
      return null;
    }
  }

  /** Download each missing image once, limiting simultaneous requests on a phone. */
  async #artKeep(id: string, size: number): Promise<string | null> {
    const invoke = this.#invoke, account = this.#accountId, generation = this.#generation;
    if (!invoke || !account) return null;
    if (this.#artActive >= 4) await new Promise<void>((resolve) => this.#artWaiting.push(resolve));
    else this.#artActive++;
    try {
      if (generation !== this.#generation) return null;
      const url = await invoke("art_keep", { accountId: account, coverArt: id, size });
      return typeof url === "string" && url ? url : null;
    } catch {
      return null;
    } finally {
      const next = this.#artWaiting.shift();
      if (next) next();
      else this.#artActive--;
    }
  }

  #setCover(id: string, url: string): void {
    if (this.covers[id] === url) return;
    this.covers[id] = url;
  }

  /** Fill the map for a list of ids in one pass, newest budget first. */
  async rememberCovers(ids: (string | undefined)[], size = 300): Promise<void> {
    const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    for (const id of wanted.slice(0, 120)) await this.rememberCover(id, size);
  }

  /** Paint one like or unlike across every list that shows it, without asking the server. */
  #paintStar(kind: "song" | "album", id: string, on: boolean): void {
    const timestamp = on ? new Date().toISOString() : undefined;
    if (kind === "song") {
      const next = new Set(this.starredIds);
      if (on) next.add(id);
      else next.delete(id);
      this.starredIds = next;
      this.songs = this.songs.map((song) => song.id === id ? { ...song, starred: timestamp } : song);
      const matching = this.songs.find((song) => song.id === id) ?? this.#songById(id) ?? this.starred.songs.find((song) => song.id === id);
      this.starred = {
        ...this.starred,
        songs: on && matching
          ? [...this.starred.songs.filter((song) => song.id !== id), { ...matching, starred: timestamp }]
          : this.starred.songs.filter((song) => song.id !== id),
      };
      return;
    }
    const record = [this.album, ...this.albums, ...this.results.albums, ...this.starred.albums]
      .find((album) => album?.id === id) ?? null;
    if (this.album?.id === id) this.album = { ...this.album, starred: timestamp };
    this.albums = this.albums.map((album) => album.id === id ? { ...album, starred: timestamp } : album);
    this.results = {
      ...this.results,
      albums: this.results.albums.map((album) => album.id === id ? { ...album, starred: timestamp } : album),
    };
    if (on && record) {
      this.starred = {
        ...this.starred,
        albums: [...this.starred.albums.filter((album) => album.id !== id), { ...record, starred: timestamp }],
      };
    } else {
      this.starred = {
        ...this.starred,
        albums: this.starred.albums.filter((album) => album.id !== id),
      };
    }
  }

  /** Like or unlike one thing, then paint the answer immediately. */
  async toggleStar(kind: "song" | "album", id: string): Promise<boolean> {
    const albumRecord = kind === "album"
      ? [this.album, ...this.albums, ...this.results.albums, ...this.starred.albums].find((album) => album?.id === id) ?? null
      : null;
    const on = kind === "song" ? this.starredIds.has(id) : Boolean(albumRecord?.starred);
    if (!this.#server) return on;
    const nextOn = !on;
    this.#paintStar(kind, id, nextOn);
    try {
      if (on) await this.#server.unstar(id);
      else await this.#server.star(id);
      const dropped = this.#dropPendingStar(kind, id);
      if (dropped) void this.save();
      if (this.pending.length) await this.flushPending();
      if (!this.pending.some((entry) => entry.type === "star")) await this.loadStarred(true);
      return nextOn;
    } catch (error) {
      // No answer from the server means the like is kept on this device and replayed later.
      // A refusal is the server saying no, so the paint goes back to what it was.
      if (isTransient(error)) {
        this.#queueMutation({ type: "star", target: kind, id, on: nextOn });
        this.error = null;
        void this.save();
        return nextOn;
      }
      this.#paintStar(kind, id, on);
      this.error = error instanceof Error ? error.message : "That like did not save";
      return on;
    }
  }

  /* ---- artists and playlists ------------------------------------------------------------ */

  async loadArtists(): Promise<void> {
    if (!this.#server || this.loadingArtists || this.artists.length) return;
    this.loadingArtists = true;
    try {
      this.artists = await this.#server.artists();
    } catch (error) {
      this.error = error instanceof Error ? error.message : "The artist list did not load";
    } finally {
      this.loadingArtists = false;
    }
  }

  loadPlaylists(refresh = false): Promise<void> {
    if (this.#playlistsRequest) return this.#playlistsRequest;
    const server = this.#server;
    if (!server || (!refresh && this.playlists.length)) return Promise.resolve();
    this.loadingPlaylists = true;
    this.playlistsError = null;
    const request = Promise.resolve().then(() => server.playlists())
      .then((playlists) => { if (this.#playlistsRequest === request) { this.playlists = this.#withPendingPlaylists(playlists); this.#queueSave(); } })
      .catch((error: unknown) => {
        if (this.#playlistsRequest === request)
          this.playlistsError = error instanceof Error ? error.message : "Playlists could not be refreshed";
      }).finally(() => {
        if (this.#playlistsRequest === request) { this.loadingPlaylists = false; this.#playlistsRequest = null; }
      });
    this.#playlistsRequest = request;
    return request;
  }

  /** The last available contents of a playlist, including the copy restored from disk. */
  playlistPreview(playlist: Playlist): Playlist | null {
    if (this.playlist?.id === playlist.id) return this.playlist;
    if (playlist.entry) return playlist;
    return this.#details.playlists[playlist.id] ?? null;
  }

  /**
   * Fetch the cover collage's source only when a playlist comes into view. Serialize these
   * background reads and ask once per list entry; opening or downloading a playlist still
   * takes the direct request path. Keep the existing snapshot for offline display.
   */
  ensurePlaylistPreview(playlist: Playlist): void {
    const server = this.#server;
    if (!server || playlist.entry || playlist.songCount === 0 || this.#previewedPlaylists.has(playlist)) return;
    this.#previewedPlaylists.add(playlist);
    const held = this.#details.playlists[playlist.id];
    if (held && playlist.changed && held.changed === playlist.changed && held.songCount === playlist.songCount) return;
    const generation = this.#generation;
    const current = () => generation === this.#generation && this.playlists.find((item) => item.id === playlist.id) === playlist;
    this.#playlistPreviewQueue = this.#playlistPreviewQueue.then(async () => {
      if (!current()) return;
      try {
        const detail = await server.playlist(playlist.id);
        if (current()) this.#remember("playlists", playlist.id, { ...detail, entry: detail.entry ?? [] });
      } catch (error) {
        if (!current()) return;
        this.#previewedPlaylists.delete(playlist);
        if (error instanceof SubsonicError && !error.isRateLimit && this.#details.playlists[playlist.id]) {
          const { [playlist.id]: _removed, ...remaining } = this.#details.playlists;
          this.#details = { ...this.#details, playlists: remaining };
          this.#queueSave();
        }
      }
    });
  }

  /** A previously read album supplies offline status on its summary card. */
  albumPreview(album: Album): Album {
    if (this.album?.id === album.id) return this.album;
    return album.song ? album : this.#details.albums[album.id] ?? album;
  }

  /** Fetch/cache a complete collection for a download without navigating away from the list. */
  async offlineAlbum(id: string): Promise<Album> {
    if (!this.#server) throw new Error("Connect to a server to download an album");
    try {
      const album = await this.#server.album(id);
      this.#remember("albums", id, album);
      return album;
    } catch (error) {
      const held = this.#held<Album>("albums", error, id);
      if (held) return held;
      throw error;
    }
  }

  async readArtist(id: string): Promise<Artist> {
    if (!this.#server) throw new Error("Connect to a server to open an artist");
    try {
      const artist = await this.#server.artist(id);
      this.#remember("artists", id, artist);
      return artist;
    } catch (error) {
      const cached = this.#held<Artist>("artists", error, id);
      if (cached) return cached;
      throw error;
    }
  }

  async offlinePlaylist(id: string): Promise<Playlist> {
    if (!this.#server) throw new Error("Connect to a server to download a playlist");
    try {
      const playlist = await this.#server.playlist(id);
      this.#remember("playlists", id, playlist);
      return playlist;
    } catch (error) {
      const held = this.#held<Playlist>("playlists", error, id);
      if (held) return held;
      throw error;
    }
  }

  /* ---- opening one thing ---------------------------------------------------------------- */

  async openAlbum(id: string): Promise<Album | null> {
    if (!this.#server) return null;
    const request = ++this.#detailRequest;
    const generation = this.#generation;
    this.loadingDetail = true;
    this.error = null;
    try {
      const album = await this.#server.album(id);
      if (request !== this.#detailRequest || generation !== this.#generation) return null;
      this.album = album;
      this.artist = null;
      this.playlist = null;
      this.detailFromDevice = false;
      this.failedDetail = null;
      this.#remember("albums", id, album);
      return album;
    } catch (error) {
      if (request !== this.#detailRequest || generation !== this.#generation) return null;
      const held = this.#held<Album>("albums", error, id);
      if (!held) {
        this.error = error instanceof Error ? error.message : "That album did not open";
        this.failedDetail = { kind: "album", id };
        return null;
      }
      this.album = held;
      this.artist = null;
      this.playlist = null;
      this.detailFromDevice = true;
      this.failedDetail = null;
      return held;
    } finally {
      if (request === this.#detailRequest) this.loadingDetail = false;
    }
  }

  async openArtist(id: string): Promise<Artist | null> {
    if (!this.#server) return null;
    const request = ++this.#detailRequest;
    const generation = this.#generation;
    this.loadingDetail = true;
    this.error = null;
    try {
      const artist = await this.#server.artist(id);
      if (request !== this.#detailRequest || generation !== this.#generation) return null;
      this.artist = artist;
      this.album = null;
      this.playlist = null;
      this.detailFromDevice = false;
      this.failedDetail = null;
      this.#remember("artists", id, artist);
      return artist;
    } catch (error) {
      if (request !== this.#detailRequest || generation !== this.#generation) return null;
      const held = this.#held<Artist>("artists", error, id);
      if (!held) {
        this.error = error instanceof Error ? error.message : "That artist did not open";
        this.failedDetail = { kind: "artist", id };
        return null;
      }
      this.artist = held;
      this.album = null;
      this.playlist = null;
      this.detailFromDevice = true;
      this.failedDetail = null;
      return held;
    } finally {
      if (request === this.#detailRequest) this.loadingDetail = false;
    }
  }

  async openPlaylist(id: string): Promise<Playlist | null> {
    if (!this.#server) return null;
    const localPending = this.pending.some(
      (entry) => entry.type === "playlist-create" && entry.localId === id,
    );
    if (localPending) {
      // A playlist waiting for its server id exists only here; asking the server for it would
      // be a guaranteed refusal.
      const held = this.playlist?.id === id
        ? this.playlist
        : this.playlists.find((entry) => entry.id === id) ?? this.#details.playlists[id] ??
          { id, name: "", entry: [], songCount: 0 };
      this.cancelDetailRequest();
      this.playlist = held;
      this.album = null;
      this.artist = null;
      this.detailFromDevice = false;
      this.failedDetail = null;
      this.error = null;
      this.#remember("playlists", id, held);
      return held;
    }
    const request = ++this.#detailRequest;
    const generation = this.#generation;
    this.loadingDetail = true;
    this.error = null;
    try {
      let playlist = await this.#server.playlist(id);
      if (request !== this.#detailRequest || generation !== this.#generation) return null;
      for (const entry of this.pending) {
        if (entry.type === "playlist-update" && entry.playlistId === id)
          playlist = this.#patchPlaylist(playlist, entry.change);
      }
      this.playlist = playlist;
      this.album = null;
      this.artist = null;
      this.detailFromDevice = false;
      this.failedDetail = null;
      this.#remember("playlists", id, playlist);
      return playlist;
    } catch (error) {
      if (request !== this.#detailRequest || generation !== this.#generation) return null;
      const held = this.#held<Playlist>("playlists", error, id);
      if (!held) {
        this.error = error instanceof Error ? error.message : "That playlist did not open";
        this.failedDetail = { kind: "playlist", id };
        return null;
      }
      this.playlist = held;
      this.album = null;
      this.artist = null;
      this.detailFromDevice = true;
      this.failedDetail = null;
      return held;
    } finally {
      if (request === this.#detailRequest) this.loadingDetail = false;
    }
  }

  /** Open again the screen that failed, for the "Try again" under its sentence. */
  async retryFailed(): Promise<boolean> {
    const failed = this.failedDetail;
    if (!failed) return false;
    this.failedDetail = null;
    this.error = null;
    if (failed.kind === "album") return (await this.openAlbum(failed.id)) !== null;
    if (failed.kind === "artist") return (await this.openArtist(failed.id)) !== null;
    return (await this.openPlaylist(failed.id)) !== null;
  }

  cancelDetailRequest(): void {
    this.#detailRequest++;
    this.loadingDetail = false;
  }

  closeDetail(): void {
    this.cancelDetailRequest();
    this.album = null;
    this.artist = null;
    this.playlist = null;
    this.detailFromDevice = false;
    this.failedDetail = null;
  }

  /**
   * The copy of one opened item this device holds, if the network is unavailable or throttled.
   *
   * A refusal stays a refusal: a `SubsonicError` is the server answering "no" — wrong
   * credentials, no such album — and showing a stale copy over it would tell the person their
   * library is fine when the server just said it is not. Everything else means the answer never
   * arrived, which is exactly the case the device copy exists for.
   */
  #held<T>(kind: "albums" | "artists" | "playlists", error: unknown, id: string): T | null {
    if (error instanceof SubsonicError && !error.isRateLimit) return null;
    const map = this.#details[kind] as Record<string, T>;
    return map[id] ?? null;
  }

  /** Keep one opened item for the next launch. */
  #remember<T>(kind: "albums" | "artists" | "playlists", id: string, value: T): void {
    // Copies of the same album arrive as fresh objects with fresh track arrays; only the newest
    // is worth the space.
    this.#details = { ...this.#details, [kind]: rememberDetail(this.#details[kind] as Record<string, T>, id, value) };
    this.#queueSave();
  }

  /**
   * Write soon, not per open.
   *
   * The snapshot is the whole catalogue, so a write is a megabyte of JSON for a large library.
   * Opening an album, backing out and opening the next one would be a write each time; coalescing
   * them into one costs at most a few hundred milliseconds of remembered browsing, and the app
   * being killed inside that window loses one album's entry, not its catalogue.
   */
  #queueSave(): void {
    if (this.#savePending || !this.#accountId) return;
    this.#savePending = setTimeout(() => {
      this.#savePending = null;
      void this.save();
    }, 400);
  }

  #cancelSave(): void {
    if (!this.#savePending) return;
    clearTimeout(this.#savePending);
    this.#savePending = null;
  }

  /* ---- writing a playlist --------------------------------------------------------------- */

  /** Make one, then open it: a new playlist with no screen behind the tap reads as a no-op. */
  async createPlaylist(name: string): Promise<Playlist | null> {
    if (!this.#server) return null;
    const trimmed = name.trim();
    if (!trimmed) {
      this.error = "A playlist needs a name";
      return null;
    }
    this.error = null;
    try {
      const playlist = await this.#server.createPlaylist(trimmed);
      if (!this.playlists.some((known) => known.id === playlist.id)) {
        this.playlists = [...this.playlists, playlist];
      }
      await this.openPlaylist(playlist.id);
      return playlist;
    } catch (error) {
      if (isTransient(error)) {
        // The server could not answer. The playlist exists on this device now and its creation
        // is replayed before the next library refresh.
        const localId = `pending-playlist-${Date.now().toString(36)}-${this.#localPlaylistSeq++}`;
        const local: Playlist = { id: localId, name: trimmed, entry: [], songCount: 0 };
        this.playlists = [...this.playlists, local];
        this.playlist = local;
        this.album = null;
        this.artist = null;
        this.detailFromDevice = false;
        this.failedDetail = null;
        this.#remember("playlists", localId, local);
        this.#queueMutation({ type: "playlist-create", localId, name: trimmed });
        this.error = null;
        void this.save();
        return local;
      }
      this.error = error instanceof Error ? error.message : "The playlist was not made";
      return null;
    }
  }

  /** Rename the open playlist, add one song to it, or remove one position from it. */
  async editPlaylist(change: PlaylistChange): Promise<boolean> {
    if (!this.playlist) return false;
    return this.editPlaylistById(this.playlist.id, change);
  }

  /** Edit any playlist for a bulk action, even when its detail page is not open. */
  async editPlaylistById(id: string, change: PlaylistChange, refresh = true): Promise<boolean> {
    return this.#writePlaylist(id, change, refresh, true);
  }

  /** Recovery checks the server after an uncertain write. Replaying that same
   * edit from the offline queue could duplicate an append or remove a second song. */
  async restorePlaylistStep(id: string, change: PlaylistChange): Promise<boolean> {
    return this.#writePlaylist(id, change, false, false);
  }

  async #writePlaylist(id: string, change: PlaylistChange, refresh: boolean, allowQueue: boolean): Promise<boolean> {
    if (!this.#server) return false;
    const queuedBefore = this.pending.some(
      (entry) =>
        (entry.type === "playlist-update" && entry.playlistId === id) ||
        (entry.type === "playlist-create" && entry.localId === id),
    );
    if (queuedBefore && !allowQueue) {
      this.error = "Waiting for earlier playlist changes to sync";
      return false;
    }
    if (queuedBefore) {
      // Keep the order of queued edits: the server must see the earlier write first.
      this.#applyPlaylistChange(id, change);
      this.#queueMutation({ type: "playlist-update", playlistId: id, change });
      void this.save();
      return true;
    }
    this.error = null;
    try {
      await this.#server.updatePlaylist(id, change);
    } catch (error) {
      if (allowQueue && isTransient(error)) {
        this.#applyPlaylistChange(id, change);
        this.#queueMutation({ type: "playlist-update", playlistId: id, change });
        this.error = null;
        void this.save();
        return true;
      }
      this.error = error instanceof Error ? error.message : "The playlist was not changed";
      return false;
    }
    // Both screens re-read from the server after a write. A locally patched membership would
    // disagree with the server the first time it refused something, and the member would be
    // looking at a list they do not have.
    if (refresh) await this.refreshPlaylist(id);
    return true;
  }

  #queueMutation(mutation: PendingMutation): void {
    if (mutation.type === "star") {
      const index = this.pending.findIndex(
        (entry) => entry.type === "star" && entry.target === mutation.target && entry.id === mutation.id,
      );
      if (index >= 0) {
        this.pending = this.pending.map((entry, at) => (at === index ? mutation : entry));
        return;
      }
    }
    this.pending = [...this.pending, mutation];
  }

  #dropPendingStar(target: "song" | "album", id: string): boolean {
    const before = this.pending.length;
    this.pending = this.pending.filter(
      (entry) => !(entry.type === "star" && entry.target === target && entry.id === id),
    );
    return this.pending.length !== before;
  }

  #songById(id: string): Song | null {
    const pools: readonly Song[][] = [
      this.songs,
      this.starred.songs,
      this.results.songs,
      this.album?.song ?? [],
      this.playlist?.entry ?? [],
      ...(this.artist?.album ?? []).map((entry) => entry.song ?? []),
      ...Object.values(this.#details.albums).map((entry) => entry.song ?? []),
      ...Object.values(this.#details.playlists).map((entry) => entry.entry ?? []),
    ];
    for (const pool of pools) {
      const found = pool.find((song) => song.id === id);
      if (found) return found;
    }
    return null;
  }

  #patchPlaylist(playlist: Playlist, change: PlaylistChange): Playlist {
    const next: Playlist = { ...playlist };
    if ("name" in change) {
      next.name = change.name;
    } else if ("add" in change) {
      if (playlist.entry) {
        if (!playlist.entry.some((song) => song.id === change.add)) {
          const song = this.#songById(change.add);
          if (song) next.entry = [...playlist.entry, song];
        }
        if (next.entry) next.songCount = next.entry.length;
      } else if (typeof playlist.songCount === "number") {
        next.songCount = playlist.songCount + 1;
      }
    } else {
      const index = change.removeIndex;
      if (playlist.entry) {
        if (index >= 0 && index < playlist.entry.length) {
          const entry = [...playlist.entry];
          entry.splice(index, 1);
          next.entry = entry;
          next.songCount = entry.length;
        }
      } else if (typeof playlist.songCount === "number" && index >= 0 && index < playlist.songCount) {
        next.songCount = playlist.songCount - 1;
      }
    }
    return next;
  }

  #applyPlaylistChange(id: string, change: PlaylistChange): void {
    const open = this.playlist;
    if (open?.id === id) {
      const patched = this.#patchPlaylist(open, change);
      this.playlist = patched;
      this.#remember("playlists", id, patched);
    }
    this.playlists = this.playlists.map((entry) => (entry.id === id ? this.#patchPlaylist(entry, change) : entry));
    const held = this.#details.playlists[id];
    if (held && open?.id !== id) this.#remember("playlists", id, this.#patchPlaylist(held, change));
  }

  #remapLocalPlaylist(localId: string, made: Playlist): void {
    const local = this.playlist?.id === localId
      ? this.playlist
      : this.playlists.find((entry) => entry.id === localId) ?? this.#details.playlists[localId] ?? null;
    const carried: Playlist = {
      ...made,
      name: local?.name ?? made.name,
      ...(local?.entry !== undefined ? { entry: local.entry, songCount: local.entry.length } : {}),
    };
    this.playlists = this.playlists.map((entry) => (entry.id === localId ? carried : entry));
    if (this.playlist?.id === localId) this.playlist = carried;
    const details = this.#details.playlists;
    if (details[localId]) {
      const rest = { ...details };
      delete rest[localId];
      this.#details = { ...this.#details, playlists: { ...rest, [made.id]: carried } };
    }
    this.pending = this.pending.map((entry) =>
      entry.type === "playlist-update" && entry.playlistId === localId
        ? { ...entry, playlistId: made.id }
        : entry,
    );
  }

  #dropLocalPlaylist(localId: string): void {
    this.playlists = this.playlists.filter((entry) => entry.id !== localId);
    if (this.playlist?.id === localId) this.playlist = null;
    const details = this.#details.playlists;
    if (details[localId]) {
      const rest = { ...details };
      delete rest[localId];
      this.#details = { ...this.#details, playlists: rest };
    }
  }

  /** Keep queued playlist writes visible on top of a refreshed server list. */
  #withPendingPlaylists(lists: Playlist[]): Playlist[] {
    const pendingCreates = this.pending.filter(
      (entry): entry is Extract<PendingMutation, { type: "playlist-create" }> =>
        entry.type === "playlist-create",
    );
    if (!this.pending.length) return lists;
    const out = [...lists];
    const created = new Set<string>();
    for (const entry of pendingCreates) {
      created.add(entry.localId);
      if (out.some((playlist) => playlist.id === entry.localId)) continue;
      const local = this.playlists.find((playlist) => playlist.id === entry.localId) ??
        this.#details.playlists[entry.localId] ??
        { id: entry.localId, name: entry.name, entry: [], songCount: 0 };
      out.push(local);
    }
    for (const entry of this.pending) {
      if (entry.type !== "playlist-update" || created.has(entry.playlistId)) continue;
      const index = out.findIndex((playlist) => playlist.id === entry.playlistId);
      if (index >= 0) out[index] = this.#patchPlaylist(out[index]!, entry.change);
    }
    return out;
  }

  #revertStarPaint(kind: "song" | "album", id: string, desiredOn: boolean): void {
    this.#paintStar(kind, id, !desiredOn);
  }

  /** Re-apply queued likes on top of a fresh server read so a refresh cannot erase them. */
  #applyPendingStars(previous: SearchResults): void {
    for (const entry of this.pending) {
      if (entry.type !== "star" || !entry.on) continue;
      if (entry.target === "song" && !this.starred.songs.some((song) => song.id === entry.id)) {
        const held = previous.songs.find((song) => song.id === entry.id);
        if (held) this.starred = { ...this.starred, songs: [...this.starred.songs, held] };
      } else if (entry.target === "album" && !this.starred.albums.some((album) => album.id === entry.id)) {
        const held = previous.albums.find((album) => album.id === entry.id);
        if (held) this.starred = { ...this.starred, albums: [...this.starred.albums, held] };
      }
    }
    for (const entry of this.pending) {
      if (entry.type === "star") this.#paintStar(entry.target, entry.id, entry.on);
    }
  }

  /** Replay writes accepted while the server was unreachable. Stops on the first retryable failure. */
  flushPending(): Promise<void> {
    if (!this.#server || !this.pending.length) return Promise.resolve();
    if (this.#flushing) return this.#flushing;
    const run = this.#flushPending();
    this.#flushing = run;
    void run.finally(() => { if (this.#flushing === run) this.#flushing = null; });
    return run;
  }

  async #flushPending(): Promise<void> {
    const server = this.#server;
    if (!server) return;
    const generation = this.#generation;
    let changed = false;
    let starredTouched = false;
    const playlistsTouched = new Set<string>();
    while (this.pending.length && this.#server === server && generation === this.#generation) {
      const mutation = this.pending[0];
      if (!mutation) break;
      try {
        if (mutation.type === "star") {
          if (mutation.on) await server.star(mutation.id);
          else await server.unstar(mutation.id);
          if (generation !== this.#generation) return;
          this.pending = this.pending.slice(1);
          starredTouched = true;
          changed = true;
        } else if (mutation.type === "playlist-create") {
          const made = await server.createPlaylist(mutation.name);
          if (generation !== this.#generation) return;
          this.pending = this.pending.slice(1);
          this.#remapLocalPlaylist(mutation.localId, made);
          playlistsTouched.add(made.id);
          changed = true;
        } else {
          await server.updatePlaylist(mutation.playlistId, mutation.change);
          if (generation !== this.#generation) return;
          this.pending = this.pending.slice(1);
          playlistsTouched.add(mutation.playlistId);
          changed = true;
        }
      } catch (error) {
        if (generation !== this.#generation) return;
        if (isTransient(error)) break;
        this.error = error instanceof Error ? error.message : "A saved change was refused";
        changed = true;
        this.pending = this.pending.slice(1);
        if (mutation.type === "star") {
          this.#revertStarPaint(mutation.target, mutation.id, mutation.on);
          starredTouched = true;
        } else if (mutation.type === "playlist-create") {
          this.#dropLocalPlaylist(mutation.localId);
          this.pending = this.pending.filter(
            (entry) => !(entry.type === "playlist-update" && entry.playlistId === mutation.localId),
          );
        } else {
          // A refused positional edit invalidates later edits on the same list: drop them and
          // let the re-read below show the server's actual order.
          this.pending = this.pending.filter(
            (entry) => !(entry.type === "playlist-update" && entry.playlistId === mutation.playlistId),
          );
          playlistsTouched.add(mutation.playlistId);
        }
      }
    }
    if (!changed || generation !== this.#generation || this.#server !== server) return;
    await this.save();
    if (generation !== this.#generation || this.pending.length) return;
    if (starredTouched) await this.loadStarred(true);
    if (generation !== this.#generation) return;
    if (playlistsTouched.size) {
      await this.loadPlaylists(true);
      if (generation !== this.#generation) return;
      if (this.playlist && playlistsTouched.has(this.playlist.id)) await this.refreshPlaylist(this.playlist.id);
    }
  }

  async refreshPlaylist(id: string): Promise<void> {
    if (!this.#server) return;
    const pendingHere = this.pending.some(
      (entry) =>
        (entry.type === "playlist-update" && entry.playlistId === id) ||
        (entry.type === "playlist-create" && entry.localId === id),
    );
    // The server's copy predates a write still waiting on this device; re-reading it would
    // overwrite the accepted change with stale state.
    if (pendingHere) return;
    if (this.playlist?.id === id) await this.#reloadPlaylist(id);
    else {
      try { this.playlists = this.#withPendingPlaylists(await this.#server.playlists()); }
      catch (error) { this.error = error instanceof Error ? error.message : "The playlists did not reload"; }
    }
  }

  /** Read a playlist by id without changing the current detail page. Undo recovery can outlive
   * the screen that started it, so verification must not depend on whichever detail is open. */
  async readPlaylistById(id: string): Promise<Playlist | null> {
    if (!this.#server) return null;
    this.error = null;
    try {
      const fetched = await this.#server.playlist(id);
      // Subsonic omits `entry` when a playlist is empty. A successful read is still a known
      // empty sequence; recovery must distinguish it from a failed read (`null`).
      const playlist = { ...fetched, entry: fetched.entry ?? [] };
      if (this.playlist?.id === id) this.playlist = playlist;
      return playlist;
    } catch (error) {
      this.error = error instanceof Error ? error.message : "That playlist did not reload";
      return null;
    }
  }

  async #reloadPlaylist(id: string): Promise<void> {
    if (!this.#server) return;
    try {
      this.playlist = await this.#server.playlist(id);
      this.#remember("playlists", id, this.playlist);
      this.playlists = this.#withPendingPlaylists(await this.#server.playlists());
    } catch (error) {
      this.error = error instanceof Error ? error.message : "That playlist did not reload";
    }
  }

  async activity() {
    return this.#server?.activity ? this.#server.activity() : null;
  }

  incognitoSupport(): IncognitoSupport {
    const server = this.#server;
    if (!server) return "plain";
    return server.incognitoSupport?.() ?? (server.incognito ? "available" : "plain");
  }

  /** Read the account setting from the server; a stale answer after an account switch is dropped. */
  async loadIncognito(): Promise<boolean> {
    const server = this.#server;
    if (!server?.incognito) {
      const support = this.incognitoSupport();
      this.incognito = { available: false, support, enabled: false, busy: false, error: "" };
      return false;
    }
    const generation = this.#generation;
    const request = ++this.#incognitoRequest;
    const previous = this.incognito.enabled;
    try {
      const value = await server.incognito();
      if (generation !== this.#generation || request !== this.#incognitoRequest) return false;
      if (value === null) {
        this.incognito = { available: false, support: "plain", enabled: false, busy: false, error: "" };
        return false;
      }
      const support = this.incognitoSupport();
      const available = support === "available";
      this.incognito = {
        available,
        support,
        enabled: available ? value : false,
        busy: false,
        error: "",
      };
      return available ? value : false;
    } catch (error) {
      if (generation !== this.#generation || request !== this.#incognitoRequest) return false;
      const support = this.incognitoSupport();
      const message = error instanceof Error ? error.message : INCOGNITO_REASONS.invalid;
      if (support === "outdated" || message === INCOGNITO_UPDATE_MESSAGE) {
        this.incognito = { available: false, support: "outdated", enabled: false, busy: false, error: "" };
      } else if (support === "plain") {
        this.incognito = { available: false, support: "plain", enabled: false, busy: false, error: "" };
      } else {
        this.incognito = {
          available: this.incognito.available,
          support,
          enabled: previous,
          busy: false,
          error: message,
        };
      }
      return false;
    }
  }

  /** Write the setting; the server's answer is authoritative and a failure keeps the old state. */
  async setIncognito(on: boolean): Promise<boolean> {
    if (this.incognito.busy) return this.incognito.enabled;
    const server = this.#server;
    if (!server?.setIncognito || !this.incognito.available) return this.incognito.enabled;
    const generation = this.#generation;
    const request = this.#incognitoRequest;
    const previous = this.incognito.enabled;
    this.incognito = { ...this.incognito, busy: true, error: "" };
    try {
      const value = await server.setIncognito(on);
      if (generation !== this.#generation || request !== this.#incognitoRequest) return previous;
      if (value === null) {
        this.incognito = { ...this.incognito, available: false, support: "plain", enabled: false, busy: false, error: "" };
        return false;
      }
      this.incognito = { ...this.incognito, available: true, support: "available", enabled: value, busy: false, error: "" };
      return value;
    } catch (error) {
      if (generation !== this.#generation || request !== this.#incognitoRequest) return previous;
      this.incognito = {
        ...this.incognito,
        enabled: previous,
        busy: false,
        error: error instanceof Error ? error.message : INCOGNITO_REASONS.save,
      };
      return previous;
    }
  }

  shareSupport(): ShareSupport {
    const server = this.#server;
    if (!server) return "plain";
    return server.shareSupport?.() ?? (server.shareSong ? "available" : "plain");
  }

  /** Share commands never let a previous account's answer through after a switch. */
  async #share<T>(call: (server: MusicServer) => Promise<T | null>): Promise<T | null> {
    const server = this.#server;
    if (!server) return null;
    const generation = this.#generation;
    try {
      const value = await call(server);
      return generation === this.#generation ? value : null;
    } catch (error) {
      if (generation !== this.#generation) return null;
      throw error;
    }
  }

  async shareSong(songId: string | number): Promise<ShareReceipt | null> {
    const server = this.#server;
    if (!server?.shareSong) return null;
    return this.#share(() => server.shareSong!(songId));
  }

  async share(id: number): Promise<ShareThread | null> {
    const server = this.#server;
    if (!server?.share) return null;
    return this.#share(() => server.share!(id));
  }

  async reactToShare(id: number, value: -1 | 0 | 1): Promise<ShareAnswer | null> {
    const server = this.#server;
    if (!server?.reactToShare) return null;
    return this.#share(() => server.reactToShare!(id, value));
  }

  async shareComments(id: number, after = 0): Promise<ShareThread | null> {
    const server = this.#server;
    if (!server?.shareComments) return null;
    return this.#share(() => server.shareComments!(id, after));
  }

  async commentOnShare(
    id: number,
    body: string,
    commentId?: number,
    del = false,
  ): Promise<ShareAnswer | null> {
    const server = this.#server;
    if (!server?.commentOnShare) return null;
    return this.#share(() => server.commentOnShare!(id, body, commentId, del));
  }

  async likeShareComment(id: number, commentId: number): Promise<ShareAnswer | null> {
    const server = this.#server;
    if (!server?.likeShareComment) return null;
    return this.#share(() => server.likeShareComment!(id, commentId));
  }

  /* ---- discussion on tracks, albums and playlists -------------------------------------- */

  socialSupport(): SocialDiscussionSupport {
    const server = this.#server;
    if (!server) return "plain";
    return server.socialSupport?.() ?? (server.getHardlySocial ? "available" : "plain");
  }

  async discussion(
    kind: SocialDiscussionKind,
    target: string,
    after = 0,
  ): Promise<SocialDiscussionThread | null> {
    const server = this.#server;
    if (!server?.getHardlySocial) return null;
    return this.#share(() => server.getHardlySocial!(kind, target, after));
  }

  async voteDiscussion(
    kind: SocialDiscussionKind,
    target: string,
    value: -1 | 0 | 1,
  ): Promise<SocialDiscussionAnswer | null> {
    const server = this.#server;
    if (!server?.voteHardlySocial) return null;
    return this.#share(() => server.voteHardlySocial!(kind, target, value));
  }

  async commentDiscussion(
    kind: SocialDiscussionKind,
    target: string,
    body: string,
    commentId?: number,
    del = false,
  ): Promise<SocialDiscussionAnswer | null> {
    const server = this.#server;
    if (!server?.commentHardlySocial) return null;
    return this.#share(() => server.commentHardlySocial!(kind, target, body, commentId, del));
  }

  async likeDiscussionComment(
    kind: SocialDiscussionKind,
    target: string,
    commentId: number,
  ): Promise<SocialDiscussionAnswer | null> {
    const server = this.#server;
    if (!server?.likeHardlySocialComment) return null;
    return this.#share(() => server.likeHardlySocialComment!(kind, target, commentId));
  }

  /* ---- pins ---------------------------------------------------------------------------- */

  pinsSupport(): PinSupport {
    const server = this.#server;
    if (!server) return "plain";
    return server.pinsSupport?.() ?? (server.getHardlyPins ? "available" : "plain");
  }

  /** Read the member's pins and hydrate the popup. Older accounts keep the last answer on error. */
  async refreshPins(): Promise<HardlyPin[] | null> {
    const server = this.#server;
    if (!server?.getHardlyPins) {
      this.pinsSupported = false;
      this.pins = [];
      return null;
    }
    const generation = this.#generation;
    const request = ++this.#pinsRequest;
    try {
      const pins = await server.getHardlyPins();
      if (generation !== this.#generation || request !== this.#pinsRequest) return null;
      if (pins === null) {
        this.pinsSupported = false;
        this.pins = [];
        this.pinsError = "";
        return null;
      }
      this.pinsSupported = true;
      this.pins = pins;
      this.pinsError = "";
      return pins;
    } catch (error) {
      if (generation !== this.#generation || request !== this.#pinsRequest) return null;
      this.pinsSupported = this.pinsSupport() === "available";
      this.pinsError = error instanceof Error ? error.message : "Pins could not be loaded.";
      return null;
    }
  }

  /** Toggle one pin; the server answers with the member's whole ordered list. */
  async togglePin(kind: PinKind, target: string, enabled: boolean): Promise<HardlyPin[] | null> {
    const server = this.#server;
    if (!server?.setHardlyPin) return null;
    const generation = this.#generation;
    const request = ++this.#pinsRequest;
    try {
      const pins = await server.setHardlyPin(kind, target, enabled);
      if (generation !== this.#generation || request !== this.#pinsRequest) return null;
      if (pins === null) {
        this.pinsSupported = false;
        this.pins = [];
        return null;
      }
      this.pinsSupported = true;
      this.pins = pins;
      this.pinsError = "";
      return pins;
    } catch (error) {
      if (generation !== this.#generation || request !== this.#pinsRequest) return null;
      this.pinsError = error instanceof Error ? error.message : "The pin could not be saved.";
      throw error;
    }
  }

  async memberProfile(id: string, period: import("../hardly/member").ProfilePeriod) {
    if (!this.#server?.memberProfile) throw new Error("This server does not offer member profiles.");
    return this.#server.memberProfile(id, period);
  }

  async profileSong(id: string): Promise<Song> {
    if (!this.#server?.song) throw new Error("This song is unavailable.");
    return this.#server.song(id);
  }

  async nowPlaying(): Promise<ListeningActivity[]> {
    if (!this.#server?.nowPlaying) throw new Error("This server does not offer listening activity.");
    return this.#server.nowPlaying();
  }

  /* ---- search and favourites ------------------------------------------------------------ */

  async search(query: string): Promise<void> {
    if (!this.#server) return;
    this.error = null;
    const generation = this.#generation;
    const term = query.trim();
    this.lastQuery = term;
    this.results = { artists: [], albums: [], songs: [] };
    try {
      const results = await this.#server.search(term, {
        artistCount: 20,
        albumCount: 20,
        songCount: 50,
      });
      if (generation === this.#generation && this.lastQuery === term) this.results = results;
    } catch (error) {
      if (generation === this.#generation && this.lastQuery === term) this.error = error instanceof Error ? error.message : "The search failed";
    }
  }

  async loadStarred(refresh = false): Promise<void> {
    if (!this.#server) return;
    if (this.starred.songs.length && !refresh) return;
    try {
      const previous = this.starred;
      const starred = await this.#server.starred();
      this.starred = starred;
      this.starredIds = new Set(starred.songs.map((song) => song.id));
      this.starredLoaded = true;
      this.#applyPendingStars(previous);
      this.#queueSave();
    } catch (error) {
      this.error = error instanceof Error ? error.message : "Liked songs did not load";
    }
  }

  /** A cover URL for one `coverArt` id, resolved through the transport. */
  async serverCover(coverArt: string | undefined, size = 300): Promise<string | null> {
    if (!this.#server) return null;
    return this.#server.cover(coverArt, size);
  }

  /** The cover URL for an album. */
  async cover(album: Album, size = 300): Promise<string | null> {
    return this.serverCover(album.coverArt, size);
  }
}

/** The songs of whatever is open, as one list — what "play this" means. */
export function songsOf(album: Album | null, artist: Artist | null, playlist: Playlist | null): Song[] {
  if (album?.song) return album.song;
  if (playlist?.entry) return playlist.entry;
  if (artist?.album) return artist.album.flatMap((entry) => entry.song ?? []);
  return [];
}
