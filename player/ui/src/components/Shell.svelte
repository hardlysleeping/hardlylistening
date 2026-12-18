<script lang="ts">
  /* The library, in the host's own chrome.
   *
   * This is the piece that used to be a facsimile: its own `.ps-*` header and tabs, its own idea
   * of a card and a row. Now the shell renders the host's markup — `#view-library`, `header .bar`,
   * `.libtop`, `.libbar`, `nav.seg#libviews`, `.liblayout`, `#liblist`, `.songgrid`,
   * `.songtable`, `.hero` — and the host's stylesheet, which this build imports whole, draws it.
   * A visual change belongs in `web/styles/`, never here. The containers matter as much as the
   * class names: `#view-library.detail-open` is what hides the view toolbar on a detail page, and
   * `#liblist` is what gives `.covername b` and `.hero h3` the display face.
   *
   * Sections are the protocol's, not the host app's: Albums, Songs, Artists, Playlists and
   * Favourites are what any OpenSubsonic server can answer. There is no Repo, no Feed and no
   * download queue on the server — this client plays what the server has and keeps what this
   * device may hold.
   */
  import { tick, untrack } from "svelte";
  import type { Library } from "../lib/library/store.svelte";
  import type { PlayerStore } from "../lib/player/store.svelte";
  import type { KeepStore } from "../lib/keep/store.svelte";
  import type { Appearance } from "../lib/app/appearance.svelte";
  import Settings from "./Settings.svelte";
  import type { Album, Artist, Song } from "../lib/subsonic";
  import { matches, sortAlbums, sortSongs, type SongSortKey, type SortDir } from "../lib/library/sort";
  import { SVG } from "../lib/ui/icons";
  import Cover from "./Cover.svelte";
  import AlbumCard from "./library/AlbumCard.svelte";
  import SongTable from "./library/SongTable.svelte";
  import SongRow from "./library/SongRow.svelte";
  import { canBack, canForward, record, rootHistory, type DetailEntry, type NavHistory } from "../lib/app/navstack";

  interface Props {
    library: Library;
    player: PlayerStore;
    keep: KeepStore;
    onsignout: () => void;
    /** A successful remote library request means a startup offline flag is stale. */
    ononline?: () => void;
    /** What this device should be called. Local only; see `AccountRecord.name`. */
    onrename: (name: string) => void;
    serverLabel: string;
    appearance: Appearance;
    who: string;
    /** The saved display name exactly, or empty; the settings field edits this. */
    name: string;
    released: string;
    /** No server this launch: the library on screen is what this device remembers. */
    offline?: boolean;
    /** Whether the player-level queue sheet is open. */
    queueOpen?: boolean;
    /** Toggle the player-level queue sheet. */
    onqueue?: () => void;
    /** Close the queue sheet when another destination is chosen. */
    onclosequeue?: () => void;
  }

  let { library, player, keep, onsignout, ononline, onrename, serverLabel, appearance, who, name, released, offline = false, queueOpen = false, onqueue, onclosequeue }: Props = $props();

  let settingsOpen = $state(false);

  type Tab = "albums" | "songs" | "artists" | "playlists" | "favorites" | "kept";

  let tab = $state<Tab>("albums");
  let query = $state("");
  let searching = $state(false);
  let searchInput = $state("");
  let layout = $state<"cards" | "list" | "grid">("cards");
  let compact = $state(false);
  // Items per row: the host's own rule (`songColsDefault`) and its own key (`hl.songCols`), so a
  // choice made in either app is the choice the other opens with. A phone starts at 2, a desk at
  // 4 — this file used to start at 2 everywhere, which drew two half-metre covers on a desk.
  const columnsMax = (): number => (window.matchMedia("(max-width:760px)").matches ? 6 : 12);
  const rememberedColumns = ((): number => {
    try {
      const raw = Number(localStorage.getItem("hl.songCols"));
      return Number.isInteger(raw) && raw >= 2 ? Math.min(raw, columnsMax()) : 0;
    } catch {
      return 0;
    }
  })();
  let columns = $state(rememberedColumns || (columnsMax() <= 6 ? 2 : 4));
  // One sort at a time, and its direction. The keys, the labels and the storage are the host's
  // own (`SORT_KEYS`, `hl.librarySort`), so a choice made in either app is the choice the other
  // opens with. Votes and tempo are left out because this client has no vote store and no BPM
  // column to draw — an option that changes nothing is worse than a shorter list.
  type LibSort = "recent" | "oldest" | "title" | "artist" | "album" | "duration";
  const SORT_LABELS: Record<LibSort, string> = {
    recent: "Newest added",
    oldest: "Oldest added",
    title: "Title",
    artist: "Artist",
    album: "Album",
    duration: "Time",
  };
  const SORT_ORDER: LibSort[] = ["recent", "oldest", "title", "artist", "album", "duration"];
  const SORT_KEY: Record<LibSort, SongSortKey> = {
    recent: "added",
    oldest: "added",
    title: "title",
    artist: "artist",
    album: "album",
    duration: "duration",
  };
  const SORT_DIR: Record<LibSort, SortDir> = {
    recent: "desc",
    oldest: "asc",
    title: "asc",
    artist: "asc",
    album: "asc",
    duration: "asc",
  };
  const rememberedSort = ((): LibSort => {
    try {
      const raw = localStorage.getItem("hl.librarySort") ?? "";
      return (SORT_ORDER as string[]).includes(raw) ? (raw as LibSort) : "title";
    } catch {
      return "title";
    }
  })();
  let libSort = $state<LibSort>(rememberedSort);
  let sort = $derived(SORT_KEY[libSort]);
  let dir = $state<SortDir>(((): SortDir => {
    try {
      return localStorage.getItem("hl.librarySortDir") === "desc" ? "desc" : SORT_DIR[rememberedSort];
    } catch {
      return SORT_DIR[rememberedSort];
    }
  })());

  // Grid can be laid out three ways; one button cycles them and the choice is remembered. The
  // names, the order and the storage key are the host's own (`web/js/library.js`, GRID_STYLES).
  const GRID_STYLES = ["std", "hex", "mosaic"] as const;
  type GridStyle = (typeof GRID_STYLES)[number];
  // The cycle stated as a table rather than index arithmetic, so the type needs no assertion.
  const NEXT_GRID_STYLE: Record<GridStyle, GridStyle> = { std: "hex", hex: "mosaic", mosaic: "std" };
  const rememberedGridStyle = ((): GridStyle => {
    try {
      const raw = typeof localStorage === "undefined" ? null : localStorage.getItem("hl.gridStyle");
      return (GRID_STYLES as readonly string[]).includes(raw ?? "") ? (raw as GridStyle) : "std";
    } catch {
      return "std";
    }
  })();
  let gridStyle = $state<GridStyle>(rememberedGridStyle);

  const detail = $derived(library.album ?? library.artist ?? library.playlist);
  const libraryDestination = $derived(tab !== "kept");
  const shuffleTitle = $derived.by(() => {
    if (library.playlist) return `Shuffle ${library.playlist.name}`;
    if (library.album) return `Shuffle ${library.album.name}`;
    if (library.artist) return `Shuffle ${library.artist.name}`;
    if (searching && query.trim() && tab !== "albums") return "Shuffle search results";
    if (tab === "kept") return "Shuffle downloads";
    if (tab === "favorites") return "Shuffle Liked";
    if (tab === "songs") return "Shuffle Songs";
    return "Shuffle your library";
  });

  // The host marks the document while its bar is up (`body.hasplayer`), and its own rules lift
  // the floating Back/Forward over the bar and pad the page under it. Setting the same class is
  // the whole fix: putting the same numbers in a second stylesheet would drift from the first.
  $effect(() => {
    const up = Boolean(player.track);
    document.body.classList.toggle("hasplayer", up);
    return () => document.body.classList.remove("hasplayer");
  });

  // The wash behind the page: the open cover, exactly where the fullscreen player takes its own.
  // Only a detail page has one; a list keeps the plain surface so the cards stay the subject.
  const pageArt = $derived.by(() => {
    const art = library.album ? albumArt(library.album)
      : library.artist ? library.covers[library.artist.coverArt ?? ""] ?? ""
      : library.playlist?.entry?.[0]?.coverArt ? library.covers[library.playlist.entry[0].coverArt] ?? ""
      : "";
    return art || "";
  });

  $effect(() => {
    const root = document.documentElement;
    if (pageArt) root.style.setProperty("--page-art", `url("${pageArt}")`);
    else root.style.removeProperty("--page-art");
  });

  const title = $derived(
    library.album ? "Album" : library.artist ? "Artist" : library.playlist ? "Playlist" :
    tab === "albums" ? "Albums" : tab === "songs" ? "Songs" : tab === "artists" ? "Artists" :
    tab === "playlists" ? "Playlists" : tab === "kept" ? "Downloads" : "Liked",
  );

  const songs = $derived.by(() => {
    if (library.album) return library.album.song ?? [];
    if (library.playlist) return library.playlist.entry ?? [];
    if (tab === "favorites") return library.starred.songs;
    if (tab === "songs") return library.songs;
    if (searching && query.trim()) return library.results.songs;
    return [];
  });

  const shown = $derived.by(() => {
    const needle = searching ? query : "";
    if (!needle) return songs;
    return songs.filter((song) => matches(song, needle));
  });

  const count = $derived.by(() => {
    if (library.album) return library.album.song?.length ?? 0;
    if (library.artist) return library.artist.album?.length ?? 0;
    if (library.playlist) return library.playlist.entry?.length ?? 0;
    if (tab === "albums") return library.albums.length;
    if (tab === "artists") return library.artists.length;
    if (tab === "playlists") return library.playlists.length;
    if (tab === "kept") return keep.rows.length;
    return songs.length;
  });

  function open(next: Tab): void {
    onclosequeue?.();
    selectionMode = false;
    selectedIds = new Set();
    tab = next;
    library.closeDetail();
    if (next === "albums") void library.loadAlbums({ reset: false });
    if (next === "songs") void library.loadSongs();
    if (next === "artists") void library.loadArtists();
    if (next === "playlists") void library.loadPlaylists(true);
    if (next === "favorites") void library.loadStarred();
    if (next === "kept") void keep.refresh();
  }

  // Session/Library.resume own initial sync. A reactive retry here loops forever
  // when an offline or empty library cannot answer its first album request.

  // One cover request per id, for whatever is on screen. The map is what rows and cards read.
  $effect(() => {
    const ids = [
      ...library.albums.map((album) => album.coverArt),
      ...(library.album?.song ?? []).map((song) => song.coverArt),
      ...library.songs.map((song) => song.coverArt),
      ...keep.rows.map((song) => song.coverArt),
      ...library.results.albums.map((album) => album.coverArt),
      ...library.artists.map((artist) => artist.coverArt),
    ];
    void library.rememberCovers(ids);
  });

  // The host's density/compact marks, set on `<html>` exactly as `applySongCols()` does.
  $effect(() => {
    const root = document.documentElement;
    const n = Math.min(Math.max(columns, 2), columnsMax());
    root.style.setProperty("--song-cols", String(n));
    root.style.setProperty("--cover-cols", String(n));
    root.style.setProperty("--hex-cols", String(n));
    root.dataset.colsTier = n <= 2 ? "duo" : n === 3 ? "trio" : "dense";
    if (compact) root.dataset.cardstyle = "compact";
    else delete root.dataset.cardstyle;
  });

  // Remembered where the host remembers it, so the wall keeps its shape across launches.
  $effect(() => {
    try {
      localStorage.setItem("hl.songCols", String(columns));
    } catch {
      /* a window that refuses storage still changes; it just forgets */
    }
  });

  // The wall shape has something to act on only where a wall is drawn: the albums view in Grid.
  // A detail page draws its own list, which is the rule `paintGridStyle()` follows in the host.
  const gridWall = $derived(!detail && (tab === "albums" || tab === "songs") && layout === "grid");

  const gridLabel = $derived(gridStyle === "std" ? "squares" : gridStyle === "hex" ? "honeycomb" : "mosaic");

  $effect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.dataset.gridstyle = gridStyle;
  });

  // Honeycomb offsets every second row, and which cells fall in an odd row depends on how many
  // fit across — measured from the rendered wall, as the host's `paintHexRows()` does, rather
  // than guessed from a fixed ladder of `:nth-child` rules.
  $effect(() => {
    if (!gridWall) return;
    const style = gridStyle;
    void columns;
    void tick().then(() => {
      if (typeof document === "undefined") return;
      const grid = document.querySelector<HTMLElement>("#liblist .covergrid");
      if (!grid) return;
      grid.dataset.style = style;
      let rowTop: number | null = null;
      let row = -1;
      for (const cell of Array.from(grid.children) as HTMLElement[]) {
        if (cell.offsetTop !== rowTop) {
          rowTop = cell.offsetTop;
          row += 1;
        }
        cell.classList.toggle("hex-shift", style === "hex" && row % 2 === 1);
      }
    });
  });

  function cycleGridStyle(): void {
    gridStyle = NEXT_GRID_STYLE[gridStyle];
    try {
      localStorage.setItem("hl.gridStyle", gridStyle);
    } catch {
      /* a window that refuses storage still cycles; it just forgets */
    }
  }

  /* "Play this album/playlist" builds a queue from what is on screen — the host's `playAlbumAt` and
     `playPlaylist`, and the only presses it treats that way. */
  function play(songsToPlay: Song[], index: number): void {
    void player.playQueue(songsToPlay, index);
  }

  /* A row tap is not that press: the song plays and the queue is left as it was (`playSong`).
     Four walls draw rows, so this is the one place the rule lives. */
  function playRow(list: readonly Song[], index: number): void {
    const song = list[index];
    if (song) void player.playSong(song);
  }

  /* Shuffle what the active view is showing. Collection details and the artist page are songs
     already in hand; Downloads, Liked, search results and Songs are their own pools; the root
     library (and an offline device) falls back to the server's song page or kept copies. */
  let shuffling = $state(false);
  async function shuffleContext(): Promise<void> {
    if (shuffling) return;
    shuffling = true;
    try {
      const collection = library.playlist ?? library.album;
      if (collection) {
        const list = library.playlist?.entry ?? library.album?.song ?? [];
        if (!list.length) {
          say(`No songs in ${library.playlist ? "this playlist" : "this album"} yet.`);
          return;
        }
        await player.playQueue(shuffled(list), 0);
        say(`Shuffling ${collection.name}`);
        return;
      }

      if (library.artist) {
        const local = offline || !navigator.onLine;
        const all = await artistSongs(library.artist);
        const list = local ? all.filter((song) => keep.has(song.id)) : all;
        if (!list.length) {
          say(local && all.length ? "No songs from this artist downloaded for offline shuffle yet." : "No songs in this artist yet.");
          return;
        }
        await player.playQueue(shuffled(list), 0);
        say(`Shuffling ${list.length} song${list.length === 1 ? "" : "s"}`);
        return;
      }

      if (searching && query.trim() && tab !== "albums") {
        const local = offline || !navigator.onLine;
        const list = local ? shown.filter((song) => keep.has(song.id)) : shown.slice();
        if (!list.length) {
          say(local && shown.length ? "No downloaded songs match that for offline shuffle." : "No songs match that.");
          return;
        }
        await player.playQueue(shuffled(list), 0);
        say(`Shuffling ${list.length} song${list.length === 1 ? "" : "s"}`);
        return;
      }

      if (tab === "kept") {
        const list = keptSongs.slice();
        if (!list.length) {
          say("No songs downloaded for offline shuffle yet.");
          return;
        }
        await player.playQueue(shuffled(list), 0);
        say(`Shuffling ${list.length} song${list.length === 1 ? "" : "s"}`);
        return;
      }

      if (tab === "favorites") {
        const local = offline || !navigator.onLine;
        const list = local
          ? library.starred.songs.filter((song) => keep.has(song.id))
          : library.starred.songs.slice();
        if (!list.length) {
          say(local && library.starred.songs.length ? "No liked songs downloaded for offline shuffle yet." : library.error || "No liked songs to shuffle yet.");
          return;
        }
        await player.playQueue(shuffled(list), 0);
        say(`Shuffling ${list.length} song${list.length === 1 ? "" : "s"}`);
        return;
      }

      if (tab === "songs" && !(offline || !navigator.onLine)) {
        if (!library.songs.length) await library.loadSongs();
        const list = library.songs.slice();
        if (!list.length) {
          say(library.error || "No songs to shuffle yet.");
          return;
        }
        await player.playQueue(shuffled(list), 0);
        say(`Shuffling ${list.length} song${list.length === 1 ? "" : "s"}`);
        return;
      }

      let local = offline || !navigator.onLine;
      if (offline && navigator.onLine) {
        // `offline` describes how this launch started. A successful request proves the server
        // has returned; refresh even when a device snapshot already supplied a stale song list.
        if (await library.loadSongs(true)) {
          local = false;
          ononline?.();
        }
      } else if (!local && !library.songs.length) {
        await library.loadSongs();
      }
      const list: Song[] = local ? keptSongs.slice() : library.songs.slice();
      if (!list.length) {
        say(local ? "No songs downloaded for offline shuffle yet." : library.error || "No songs to shuffle yet.");
        return;
      }
      await player.playQueue(shuffled(list), 0);
      say(`Shuffling ${list.length} song${list.length === 1 ? "" : "s"}`);
    } finally { shuffling = false; }
  }

  // A real shuffle, not `sort(() => Math.random() - 0.5)`: a comparator that answers randomly is
  // not a comparator, and V8's sort may not even look at every pair.
  function shuffled(tracks: readonly Song[]): Song[] {
    const out = [...tracks];
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j] as Song, out[i] as Song];
    }
    return out;
  }

  /* The host answers a queue press with a toast (`queueSong()` in `web/index.html`: "Playing
     next" / "Added to queue"), and that is the whole visible result of the press. Without it the
     `+` looked broken: the row does not change, the bar does not change, and the only way to
     confirm would be to open the queue. `#toast` is the host sheet's own element and CSS. */
  let notice = $state("");
  let noticeUndo = $state<(() => void | Promise<void>) | null>(null);
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  type PlaylistRestoreProgress = { phase: "remove" | "append"; removed: number; added: number; mayHaveCommitted: boolean };
  type PlaylistRecovery = {
    id: number;
    playlistId: string;
    original: Song[];
    removedAt: number[];
    progress: PlaylistRestoreProgress;
    retrying: boolean;
  };
  let playlistRecoveries = $state<PlaylistRecovery[]>([]);
  let nextPlaylistRecoveryId = 0;

  function say(message: string, undo: (() => void | Promise<void>) | null = null, timeoutMs = undo ? 6500 : 2600): void {
    notice = message;
    noticeUndo = undo;
    if (noticeTimer) clearTimeout(noticeTimer);
    if (timeoutMs <= 0) {
      noticeTimer = null;
      return;
    }
    noticeTimer = setTimeout(() => {
      notice = "";
      noticeUndo = null;
      noticeTimer = null;
    }, timeoutMs);
  }

  async function undoNotice(): Promise<void> {
    const undo = noticeUndo;
    if (!undo) return;
    noticeUndo = null;
    if (noticeTimer) clearTimeout(noticeTimer);
    notice = "Undoing…";
    await undo();
    if (notice === "Undoing…") say("Restored");
  }

  function preservePlaylistRecovery(
    id: number,
    playlistId: string,
    original: Song[],
    removedAt: number[],
    progress: PlaylistRestoreProgress,
    message: string,
  ): void {
    const existing = playlistRecoveries.find((recovery) => recovery.id === id);
    const next: PlaylistRecovery = {
      id,
      playlistId,
      original,
      removedAt,
      progress,
      retrying: existing?.retrying ?? false,
    };
    playlistRecoveries = existing
      ? playlistRecoveries.map((recovery) => recovery.id === id ? next : recovery)
      : [...playlistRecoveries, next];
    // Keep each recovery action separate from transient toasts. Other activity may replace
    // `notice`, but it cannot discard an operation or its dedicated retry control.
    say(message);
  }

  async function retryPlaylistRecovery(recovery: PlaylistRecovery): Promise<void> {
    if (playlistMutationBusy || recovery.retrying) return;
    recovery.retrying = true;
    try {
      await restorePlaylistOrder(recovery.playlistId, recovery.original, recovery.removedAt, recovery.progress, recovery.id);
    } finally {
      const current = playlistRecoveries.find((entry) => entry.id === recovery.id);
      if (current) current.retrying = false;
    }
  }

  $effect(() => () => {
    if (noticeTimer) clearTimeout(noticeTimer);
  });

  function queue(song: Song): void {
    player.enqueue([song], { next: true });
    say("Playing next");
  }

  function download(song: Song): void {
    if (!keep.has(song.id)) void keep.keep(song);
  }

  /** True while a song in this list is being fetched, so a button can say what is happening. */
  function keepingAny(list: readonly Song[] | undefined): boolean {
    return (list ?? []).some((song) => keep.keeping(song.id));
  }

  /** True when every song in this list is already on this device. */
  function allKept(list: readonly Song[] | undefined): boolean {
    const songs = list ?? [];
    return songs.length > 0 && songs.every((song) => keep.has(song.id));
  }

  function keepLabel(list: readonly Song[] | undefined): string {
    if (keepingAny(list)) return "Downloading…";
    return allKept(list) ? "Available offline" : "Download for offline";
  }

  async function keepSongs(list: readonly Song[]): Promise<void> {
    if (!list.length) { say("No songs to download."); return; }
    await keep.keepAll(list);
    say(keep.error || "Downloaded for offline playback");
  }

  let downloadingCollections = $state<string[]>([]);
  async function downloadCollection(kind: "album" | "playlist", id: string): Promise<void> {
    const key = `${kind}:${id}`;
    if (downloadingCollections.includes(key)) return;
    downloadingCollections = [...downloadingCollections, key];
    say(`Downloading ${kind}…`);
    try {
      const full = kind === "album" ? await library.offlineAlbum(id) : await library.offlinePlaylist(id);
      const list = "entry" in full ? full.entry : (full as Album).song;
      await keepSongs(list ?? []);
    } catch (error) { say(error instanceof Error ? error.message : "The download could not start"); }
    finally { downloadingCollections = downloadingCollections.filter((held) => held !== key); }
  }

  function keepAlbum(album: Album): void {
    void downloadCollection("album", album.id);
  }

  function keptIn(album: Album): number {
    return (album.song ?? []).filter((song) => keep.has(song.id)).length;
  }

  /** What the song table reads: a kept copy is a fact about a row, not a screen's decision. */
  const keepView = $derived({
    available: keep.ready,
    has: (id: string) => keep.has(id),
    stateOf: (id: string) => (keep.keeping(id) ? ("downloading" as const) : null),
  });

  /** A size a person can hold in their head. Approximate on purpose: this is a phone, not `df`. */
  function size(bytes: number): string {
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  /* Playlists are the one thing this client writes, so the controls live where the lists are: a
     name field above the Playlists tab makes one and opens it, and an open playlist carries its
     rename, its add of whatever is playing, and a remove on every row. Every write is answered by
     re-reading the server, so what is on screen is what the server holds. */
  let newName = $state("");
  let renaming = $state(false);
  let renameTo = $state("");
  let playlistMutationBusy = $state(false);

  async function makePlaylist(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (await library.createPlaylist(newName)) newName = "";
  }

  function startRename(): void {
    renameTo = library.playlist?.name ?? "";
    renaming = true;
  }

  async function saveRename(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (playlistMutationBusy) return;
    const name = renameTo.trim();
    if (!name || name === library.playlist?.name) {
      renaming = false;
      return;
    }
    playlistMutationBusy = true;
    try {
      if (await library.editPlaylist({ name })) renaming = false;
    } finally {
      playlistMutationBusy = false;
    }
  }

  async function addPlaying(): Promise<void> {
    const song = player.track;
    if (!song || playlistMutationBusy) return;
    playlistMutationBusy = true;
    try { await library.editPlaylist({ add: song.id }); }
    finally { playlistMutationBusy = false; }
  }

  /** The Subsonic write is append/remove only. Undo rebuilds the exact original sequence, but
   * keeps a confirmed prefix and a retry action if any write fails partway through. */
  async function restorePlaylistOrder(
    playlistId: string,
    original: Song[],
    removedAt: number[],
    progress: PlaylistRestoreProgress = { phase: "remove", removed: 0, added: 0, mayHaveCommitted: false },
    recoveryId?: number,
  ): Promise<void> {
    if (playlistMutationBusy) return;
    const operationId = recoveryId ?? ++nextPlaylistRecoveryId;
    playlistMutationBusy = true;
    try {
      const currentPlaylist = await library.readPlaylistById(playlistId);
      const current = currentPlaylist?.entry ?? null;
      if (library.error || !current) {
        const reason = library.error ?? "Could not check the playlist";
        preservePlaylistRecovery(operationId, playlistId, original, removedAt, progress, `Playlist restore paused: ${reason}.`);
        return;
      }

      const removed = new Set(removedAt);
      const expected = original.filter((_, index) => !removed.has(index)).map((song) => song.id);
      const ids = current.map((song) => song.id);
      const prefixLength = (list: string[]) =>
        ids.length <= list.length && ids.every((id, index) => id === list[index]);

      if (progress.phase === "remove") {
        // A failed request may have reached the server even if its response was lost. Accept
        // only the exact prior or next state in our descending-removal sequence.
        const before = expected.slice(0, expected.length - progress.removed);
        const after = expected.slice(0, Math.max(0, expected.length - progress.removed - 1));
        if (prefixLength(before) && ids.length === before.length) {
          // Continue at the recorded position.
        } else if (progress.mayHaveCommitted && progress.removed < expected.length && prefixLength(after) && ids.length === after.length) {
          progress.removed += 1;
          progress.mayHaveCommitted = false;
        } else {
          say("Playlist changed elsewhere; undo was cancelled to protect those edits");
          return;
        }
      } else {
        // During append, the server must contain exactly the original prefix we have restored
        // (or the next prefix if the previous response was lost). This makes Retry idempotent
        // while refusing to overwrite independent edits made elsewhere.
        const before = original.slice(0, progress.added).map((song) => song.id);
        const after = original.slice(0, Math.min(original.length, progress.added + 1)).map((song) => song.id);
        if (ids.length === before.length && prefixLength(before)) {
          // Continue at the recorded position.
        } else if (progress.mayHaveCommitted && progress.added < original.length && ids.length === after.length && prefixLength(after)) {
          progress.added += 1;
          progress.mayHaveCommitted = false;
        } else {
          say("Playlist changed elsewhere; undo was cancelled to protect those edits");
          return;
        }
      }

      const pauseAndOfferRetry = async (reason: string): Promise<void> => {
        const error = library.error ?? reason;
        // Refresh can reveal that a request committed even though its response failed. Advance
        // only one step, and only when the server shows that exact next state.
        const refreshed = await library.readPlaylistById(playlistId);
        if (library.error) {
          // The store keeps the last good detail when refresh fails. It is stale evidence, so
          // preserve mayHaveCommitted and let Retry perform a fresh read before interpreting it.
          preservePlaylistRecovery(operationId, playlistId, original, removedAt, progress, `Playlist restore paused: ${library.error}.`);
          return;
        }
        const latest = refreshed?.entry?.map((song) => song.id) ?? null;
        if (!latest) {
          preservePlaylistRecovery(operationId, playlistId, original, removedAt, progress, "Playlist restore paused: could not read the playlist.");
          return;
        }
        if (progress.phase === "remove" && progress.removed < expected.length) {
          const before = expected.slice(0, expected.length - progress.removed);
          const next = expected.slice(0, Math.max(0, expected.length - progress.removed - 1));
          if (latest.length === before.length && latest.every((id, index) => id === before[index])) progress.mayHaveCommitted = false;
          else if (latest.length === next.length && latest.every((id, index) => id === next[index])) {
            progress.removed += 1;
            progress.mayHaveCommitted = false;
          } else {
            say("Playlist changed elsewhere; undo was cancelled to protect those edits");
            return;
          }
        } else if (progress.phase === "append" && progress.added < original.length) {
          const before = original.slice(0, progress.added).map((song) => song.id);
          const next = original.slice(0, progress.added + 1).map((song) => song.id);
          if (latest.length === before.length && latest.every((id, index) => id === before[index])) progress.mayHaveCommitted = false;
          else if (latest.length === next.length && latest.every((id, index) => id === next[index])) {
            progress.added += 1;
            progress.mayHaveCommitted = false;
          } else {
            say("Playlist changed elsewhere; undo was cancelled to protect those edits");
            return;
          }
        }
        preservePlaylistRecovery(operationId, playlistId, original, removedAt, progress, `Playlist restore paused: ${error}.`);
      };

      if (progress.phase === "remove") {
        while (progress.removed < expected.length) {
          progress.mayHaveCommitted = true;
          if (!await library.editPlaylistById(playlistId, { removeIndex: expected.length - progress.removed - 1 }, false)) {
            await pauseAndOfferRetry("Could not clear the remaining playlist entries");
            return;
          }
          progress.removed += 1;
          progress.mayHaveCommitted = false;
        }
        progress.phase = "append";
      }
      while (progress.added < original.length) {
        progress.mayHaveCommitted = true;
        if (!await library.editPlaylistById(playlistId, { add: original[progress.added]!.id }, false)) {
          await pauseAndOfferRetry("Could not restore the remaining songs");
          return;
        }
        progress.added += 1;
        progress.mayHaveCommitted = false;
      }
      const restoredPlaylist = await library.readPlaylistById(playlistId);
      const restored = restoredPlaylist?.entry ?? null;
      if (!restored || library.error || restored.length !== original.length || restored.some((song, index) => song.id !== original[index]?.id)) {
        preservePlaylistRecovery(operationId, playlistId, original, removedAt, progress, "Playlist restore is still unverified.");
        return;
      }
      playlistRecoveries = playlistRecoveries.filter((recovery) => recovery.id !== operationId);
      say("Restored to playlist");
    } finally {
      playlistMutationBusy = false;
    }
  }

  async function removeAt(index: number): Promise<void> {
    if (playlistMutationBusy) return;
    const original = [...(library.playlist?.entry ?? [])];
    const song = original[index];
    if (!song || !library.playlist) return;
    const playlistId = library.playlist.id;
    playlistMutationBusy = true;
    try {
      if (await library.editPlaylist({ removeIndex: index })) {
        say("Removed from playlist", () => restorePlaylistOrder(playlistId, original, [index]));
      }
    } finally { playlistMutationBusy = false; }
  }

  /* A load that failed is not a library with nothing in it: `albumsDone` is set on failure too, so
     "Show more" disappears and nothing is left to press. This is the one control that asks again. */
  function retry(): void {
    library.error = null;
    // A screen that failed to open is retried as itself. Reloading the wall behind it would
    // answer a sentence about an album with a list.
    if (library.failedDetail) {
      void library.retryFailed();
      return;
    }
    if (tab === "albums") void library.loadAlbums({ reset: true });
    if (tab === "songs") void library.loadSongs();
    if (tab === "artists") void library.loadArtists();
    if (tab === "playlists") void library.loadPlaylists(true);
    if (tab === "favorites") void library.loadStarred(true);
    if (searching && query.trim()) void library.search(query);
  }

  async function submitSearch(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const text = searchInput.trim();
    query = text;
    if (!text) return;
    searching = true;
    library.closeDetail();
    await library.search(text);
  }

  // The wall and the album list are drawn from the server's own order, so a sort has to be
  // applied here. Song lists sort themselves (`SongTable`), and nothing else does.
  const orderedAlbums = $derived(sortAlbums(library.albums, sort, dir));
  const orderedSongs = $derived(sortSongs(shown, sort, dir));

  function openSongAlbum(song: Song, index: number): void {
    if (song.albumId) void openAlbumDetail(song.albumId);
    else playRow(orderedSongs, index);
  }

  function setLibSort(value: LibSort): void {
    libSort = value;
    dir = SORT_DIR[value];
  }

  /* Back / Forward over detail pages, the host's `#floatingnav` in place of a text link.
   *
   * Every album, artist or playlist a person opens is one history entry — including an album
   * opened from inside an artist — so Back retraces the path that got here and Forward replays
   * it. The list itself is the history's root, which is why the first album is a step away from
   * it. The rules live in `navstack.ts` so they can be read and tested without a browser. */
  const detailEntry = $derived<DetailEntry | null>(
    library.album
      ? { kind: "album", id: library.album.id }
      : library.artist
        ? { kind: "artist", id: library.artist.id }
        : library.playlist
          ? { kind: "playlist", id: library.playlist.id }
          : null,
  );

  let nav = $state<NavHistory>(rootHistory());
  // Set while our own Back/Forward is fetching, so the watcher below does not record the move as
  // a fresh page and grow the history with where we just came from.
  let navPending = false;

  $effect(() => {
    const entry = detailEntry;
    if (navPending) {
      navPending = false;
      return;
    }
    untrack(() => {
      nav = record(nav, entry);
    });
  });

  const canGoBack = $derived(canBack(nav));
  const canGoForward = $derived(canForward(nav));

  async function goTo(index: number): Promise<void> {
    if (index < 0 || index >= nav.entries.length) return;
    const entry = nav.entries[index] ?? null;
    navPending = true;
    clearSelection();
    try {
      if (!entry) {
        library.closeDetail();
        nav = { ...nav, at: index };
        return;
      }
      // The move is only history once it actually happened: a detail that failed to load leaves
      // the person where they were rather than pointing the arrows at a page showing nothing.
      const opened =
        entry.kind === "album"
          ? await library.openAlbum(entry.id)
          : entry.kind === "artist"
            ? await library.openArtist(entry.id)
            : await library.openPlaylist(entry.id);
      if (opened) nav = { ...nav, at: index };
    } finally {
      navPending = false;
    }
  }

  /** A column header in a song list: the same key again flips the direction, a new key resets it. */
  function setSort(key: SongSortKey): void {
    const next: LibSort = key === "added" ? "recent" : key;
    if (next === libSort) {
      dir = dir === "asc" ? "desc" : "asc";
    } else {
      libSort = next;
      dir = SORT_DIR[next];
    }
  }

  // The sort row is the host's funnel panel: hidden until the funnel asks for it, remembered for
  // the session, and closed on a detail page by the host's own `detail-open` rule.
  let filtersOpen = $state(toggleFiltersFromStorage());

  function toggleFiltersFromStorage(): boolean {
    try {
      return sessionStorage.getItem("hl.filtersOpen") === "1";
    } catch {
      return false;
    }
  }

  $effect(() => {
    document.documentElement.classList.toggle("filters-open", filtersOpen);
    try {
      sessionStorage.setItem("hl.filtersOpen", filtersOpen ? "1" : "0");
    } catch {
      /* a window that refuses storage still toggles; it just forgets */
    }
  });

  $effect(() => {
    try {
      localStorage.setItem("hl.librarySort", libSort);
      localStorage.setItem("hl.librarySortDir", dir);
    } catch {
      /* a window that refuses storage still sorts; it just forgets */
    }
  });

  const songsById = $derived(new Map(library.songs.map((song) => [song.id, song])));
  const keptSongs = $derived(keep.rows.map((song) => ({ ...songsById.get(song.id), ...song })));
  const selectionList = $derived(library.playlist?.entry ?? library.album?.song ?? (tab === "kept" ? keptSongs : shown));
  const selectedSongs = $derived(selectionList.filter((song) => selectedIds.has(song.id)));
  const allSelectedStarred = $derived(selectedSongs.length > 0 && selectedSongs.every((song) => library.starredIds.has(song.id)));
  const allSelectedKept = $derived(selectedSongs.length > 0 && selectedSongs.every((song) => keep.has(song.id)));

  let selectionMode = $state(false);
  let selectedIds = $state<Set<string>>(new Set());
  let actionSong = $state<Song | null>(null);
  let actionSongPosition = $state<number | null>(null);
  let playlistPickerSongs = $state<Song[] | null>(null);
  let shellRoot = $state<HTMLElement | null>(null);
  let actionDialog = $state<HTMLElement | null>(null);
  let pickerDialog = $state<HTMLElement | null>(null);
  let dialogReturnFocus: HTMLElement | null = null;
  let pickerReturnFocus: HTMLElement | null = null;
  const inertBeforeModal = new Map<HTMLElement, boolean>();

  function setModalInert(element: HTMLElement, active: boolean): void {
    if (active) {
      if (!inertBeforeModal.has(element)) inertBeforeModal.set(element, element.inert);
      element.inert = true;
    } else if (inertBeforeModal.has(element)) {
      element.inert = inertBeforeModal.get(element) ?? false;
      inertBeforeModal.delete(element);
    }
  }

  function handleDialogKeydown(event: KeyboardEvent): void {
    const dialog = event.currentTarget as HTMLElement;
    if (event.key === "Escape") {
      event.preventDefault();
      if (playlistPickerSongs) playlistPickerSongs = null;
      else actionSong = null;
      return;
    }
    if (event.key !== "Tab") return;
    const controls = [...dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
    )].filter((element) => element.getClientRects().length > 0);
    if (!controls.length) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = controls.at(0)!;
    const last = controls.at(-1)!;
    if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
      event.preventDefault();
      first.focus();
    }
  }

  $effect(() => {
    const modalOpen = Boolean(actionSong || playlistPickerSongs);
    const dialog = playlistPickerSongs ? pickerDialog : actionSong ? actionDialog : null;
    if (!shellRoot) return;
    if (!modalOpen) {
      for (const [element, previous] of inertBeforeModal) element.inert = previous;
      inertBeforeModal.clear();
    }
    const surface = shellRoot.parentElement;
    if (surface) {
      for (const sibling of surface.children) {
        if (sibling instanceof HTMLElement && sibling !== shellRoot) setModalInert(sibling, modalOpen);
      }
    }
    for (const child of shellRoot.children) {
      if (child instanceof HTMLElement && !child.classList.contains("song-action-scrim")) setModalInert(child, modalOpen);
    }
    if (modalOpen) {
      void tick().then(() => {
        const first = dialog?.querySelector<HTMLElement>("button:not([disabled])");
        (first ?? dialog)?.focus({ preventScroll: true });
      });
    } else {
      const target = pickerReturnFocus ?? dialogReturnFocus;
      pickerReturnFocus = null;
      dialogReturnFocus = null;
      void tick().then(() => {
        if (target?.isConnected) target.focus({ preventScroll: true });
      });
    }
  });

  function toggleSelection(song: Song): void {
    const next = new Set(selectedIds);
    if (next.has(song.id)) next.delete(song.id);
    else next.add(song.id);
    selectedIds = next;
    selectionMode = next.size > 0;
  }

  function clearSelection(): void {
    selectedIds = new Set();
    selectionMode = false;
  }

  function selectAllVisible(): void {
    selectedIds = new Set(selectionList.map((song) => song.id));
  }

  function openAlbumDetail(id: string): Promise<Album | null> {
    clearSelection();
    return library.openAlbum(id);
  }

  function openArtistDetail(id: string) {
    clearSelection();
    return library.openArtist(id);
  }

  function openPlaylistDetail(id: string) {
    clearSelection();
    return library.openPlaylist(id);
  }

  async function openPlaylistPicker(list: Song[]): Promise<void> {
    pickerReturnFocus = dialogReturnFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    playlistPickerSongs = list;
    actionSong = null;
    if (!library.playlists.length) await library.loadPlaylists(true);
  }

  async function addToPlaylist(playlistId: string): Promise<void> {
    if (playlistMutationBusy) return;
    const list = playlistPickerSongs ?? [];
    let added = 0;
    playlistMutationBusy = true;
    try {
      for (const song of list) {
        if (await library.editPlaylistById(playlistId, { add: song.id }, false)) added += 1;
        else break;
      }
      await library.refreshPlaylist(playlistId);
    } finally {
      playlistMutationBusy = false;
    }
    playlistPickerSongs = null;
    clearSelection();
    if (added) say(`Added ${added} song${added === 1 ? "" : "s"} to playlist`);
  }

  async function removeFromPlaylist(list: Song[]): Promise<void> {
    if (playlistMutationBusy) return;
    const playlist = library.playlist;
    if (!playlist) return;
    const ids = new Set(list.map((song) => song.id));
    const entries = [...(playlist.entry ?? [])];
    const positions = entries.flatMap((song, index) => ids.has(song.id) ? [index] : []);
    const removed: number[] = [];
    let failed = false;
    playlistMutationBusy = true;
    try {
      for (const index of [...positions].reverse()) {
        if (!await library.editPlaylistById(playlist.id, { removeIndex: index }, false)) { failed = true; break; }
        removed.push(index);
      }
      await library.refreshPlaylist(playlist.id);
    } finally {
      playlistMutationBusy = false;
    }
    actionSong = null;
    clearSelection();
    if (!removed.length) return;
    say(`${failed ? "Some songs could not be removed. " : ""}Removed ${removed.length} song${removed.length === 1 ? "" : "s"} from playlist`,
      () => restorePlaylistOrder(playlist.id, entries, removed));
  }

  async function removeDownloads(list: Song[]): Promise<void> {
    const removed: Song[] = [];
    for (const song of list) if (await keep.forget(song.id)) removed.push(song);
    actionSong = null;
    clearSelection();
    if (!removed.length) {
      if (keep.error) say(keep.error);
      return;
    }
    say(`Removed ${removed.length} download${removed.length === 1 ? "" : "s"}`, async () => {
      for (const song of removed) await keep.keep(song);
      say("Downloads restored");
    });
  }

  async function removeFromFavorites(list: Song[]): Promise<void> {
    const removed = list.filter((song) => library.starredIds.has(song.id));
    for (const song of removed) await library.toggleStar("song", song.id);
    actionSong = null;
    clearSelection();
    if (!removed.length) return;
    say(`Removed ${removed.length} from Liked`, async () => {
      for (const song of removed) if (!library.starredIds.has(song.id)) await library.toggleStar("song", song.id);
      say("Liked songs restored");
    });
  }

  async function removeFromCurrentList(list: Song[]): Promise<void> {
    if (library.playlist) return removeFromPlaylist(list);
    if (tab === "kept") return removeDownloads(list);
    if (tab === "favorites") return removeFromFavorites(list);
    say("This server does not allow removing songs from its library");
  }

  async function toggleStars(list: Song[]): Promise<void> {
    const shouldUnstar = list.length > 0 && list.every((song) => library.starredIds.has(song.id));
    for (const song of list) {
      if (library.starredIds.has(song.id) === shouldUnstar) await library.toggleStar("song", song.id);
    }
    actionSong = null;
    if (selectionMode) clearSelection();
    say(shouldUnstar ? "Removed from Liked" : "Added to Liked");
  }

  function menuFor(song: Song, sourceIndex: number, opener?: HTMLElement): void {
    dialogReturnFocus = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    dialogReturnFocus?.focus({ preventScroll: true });
    actionSong = song;
    actionSongPosition = library.playlist && sourceIndex >= 0 ? sourceIndex : null;
    clearSelection();
  }

  function albumArt(album: Album): string { return library.covers[album.coverArt ?? ""] ?? ""; }

  function artistAlbums(artist: Artist): Album[] {
    return artist.album ?? [];
  }

  /* Standard `getArtist` answers list an artist's albums without tracks; only `getAlbum` carries
     them. Fetch the missing ones (falling back to the device copy when offline) before shuffling,
     keeping the albums that do answer so one refusal cannot empty the whole artist. */
  async function artistSongs(artist: Artist): Promise<Song[]> {
    const lists = await Promise.all(
      artistAlbums(artist).map(async (album) => {
        if (album.song?.length) return album.song;
        try {
          return (await library.offlineAlbum(album.id)).song ?? [];
        } catch {
          return [];
        }
      }),
    );
    return lists.flat();
  }

  function openSettings(): void {
    onclosequeue?.();
    settingsOpen = true;
  }
</script>

<section id="view-library" class="player-shell" class:detail-open={Boolean(detail)} bind:this={shellRoot}>
  <!-- The host's own top bar, not a library row: `header .bar` + `.brand` + `.who`. The chip
       that opens Settings lives here because `#view-library.detail-open .libtop` hides the view
       toolbar on a detail page, and a person still needs their account while reading an album. -->
  <header>
    <div class="bar">
      <span class="brand">Hardly<span>Listening</span></span>
      <!-- The host's header shuffle (`#btn-shuffle` → `shuffleLibrary()`): the one control that
           starts music without opening a wall first. Same title, same glyph, same place in the
           bar — before the account chip, after the brand. -->
      <button
        type="button"
        class="iconbtn small"
        id="btn-shuffle"
        title={shuffleTitle}
        aria-label={shuffleTitle}
        disabled={shuffling}
        aria-busy={shuffling}
        onclick={() => void shuffleContext()}
      >
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 7h4l5 10h4"/>
          <path d="M3 17h4l1.6-3.2"/>
          <path d="M14 7h3"/>
          <path d="M18.5 4.5 21 7l-2.5 2.5"/>
          <path d="M18.5 14.5 21 17l-2.5 2.5"/>
        </svg>
      </button>
      <div class="userwrap">
        <button
          type="button"
          class="who"
          title={`${who} · ${serverLabel} — settings`}
          aria-label={`Signed in as ${who} — open settings`}
          onclick={() => openSettings()}
        >{who}</button>
      </div>
    </div>
  </header>

  <div class="libtop">
    <h2 id="libtitle">{title}</h2>
    <span class="libcount" id="libcount">{count ? String(count) : ""}</span>
    <button
      type="button"
      class="iconbtn small mobile-shuffle"
      id="btn-shuffle-mobile"
      title={shuffleTitle}
      aria-label={shuffleTitle}
      disabled={shuffling}
      aria-busy={shuffling}
      onclick={() => void shuffleContext()}
    >
      <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M3 7h4l5 10h4"/><path d="M3 17h4l1.6-3.2"/><path d="M14 7h3"/><path d="M18.5 4.5 21 7l-2.5 2.5"/><path d="M18.5 14.5 21 17l-2.5 2.5"/>
      </svg>
    </button>
    <button
      type="button"
      id="btn-search"
      class="iconbtn small"
      aria-pressed={searching}
      title="Search"
      aria-label="Search"
      onclick={() => (searching = !searching)}
    >
      <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.4 15.4 21 21"/></svg>
    </button>
  </div>

  <Settings
    {appearance}
    open={settingsOpen}
    {who}
    {name}
    {serverLabel}
    {released}
    onclose={() => (settingsOpen = false)}
    onsignout={onsignout}
    {onrename}
  />

  <nav id="appnav" class="tabs player-mobile-nav" aria-label="Main navigation">
    <div class="navmain">
      <button type="button" class="tab" class:on={libraryDestination} aria-current={libraryDestination ? "page" : undefined} onclick={() => open("albums")}>Library</button>
      <button type="button" class="tab" id="appnav-queue" class:on={queueOpen} aria-expanded={queueOpen} aria-controls="playback-panel" onclick={() => onqueue?.()}>Queue</button>
      <button type="button" class="tab" class:on={tab === "kept" && !detail} aria-current={tab === "kept" && !detail ? "page" : undefined} onclick={() => open("kept")}>Downloads</button>
      <button type="button" class="tab" onclick={() => openSettings()}>Settings</button>
    </div>
  </nav>
  <div id="toast" class:on={!!notice} role="status" aria-live="polite">
    <span>{notice}</span>
    {#if noticeUndo}<button type="button" class="toast-undo" onclick={() => void undoNotice()}>{notice.startsWith("Undo paused:") ? "Retry" : "Undo"}</button>{/if}
  </div>
  {#if playlistRecoveries.length}
    <div id="playlist-recovery">
      {#each playlistRecoveries as recovery (recovery.id)}
        <div class="playlist-recovery-row" role="status" aria-live="polite" aria-busy={recovery.retrying}>
          <span>Playlist restore is unfinished. Retry to recover its original order.</span>
          <button type="button" class="toast-undo" disabled={recovery.retrying} onclick={() => void retryPlaylistRecovery(recovery)}>
            {recovery.retrying ? "Retrying…" : "Retry restore"}
          </button>
        </div>
      {/each}
    </div>
  {/if}

  {#if actionSong}
    <div class="song-action-scrim">
      <button type="button" class="song-action-backdrop" aria-label="Close song actions" onclick={() => (actionSong = null)}></button>
      <div bind:this={actionDialog} class="song-action-sheet" role="dialog" aria-modal="true" aria-label={`Actions for ${actionSong.title}`} tabindex="-1" onkeydown={handleDialogKeydown}>
        <div class="song-action-heading">
          <div><b>{actionSong.title}</b><span>{actionSong.artist ?? ""}</span></div>
          <button type="button" aria-label="Close actions" onclick={() => (actionSong = null)}>×</button>
        </div>
        <button type="button" onclick={() => { const song = actionSong; actionSong = null; if (song) void player.playSong(song); }}>Play now</button>
        <button type="button" onclick={() => { if (actionSong) queue(actionSong); actionSong = null; }}>Play next</button>
        <button type="button" onclick={() => { if (actionSong) void toggleStars([actionSong]); }}> {actionSong && library.starredIds.has(actionSong.id) ? "Unlike" : "Like"}</button>
        {#if keep.ready}
          {#if actionSong && keep.has(actionSong.id)}
            <button type="button" onclick={() => { const song = actionSong; actionSong = null; if (song) void removeDownloads([song]); }}>Delete download</button>
          {:else}
            <button type="button" onclick={() => { const song = actionSong; actionSong = null; if (song) { void download(song); say("Downloading for offline"); } }}>Download for offline</button>
          {/if}
        {/if}
        <button type="button" disabled={playlistMutationBusy} onclick={() => { if (actionSong) void openPlaylistPicker([actionSong]); }}>Add to playlist</button>
        {#if library.playlist}
          <button type="button" class="destructive" disabled={playlistMutationBusy} onclick={() => { const index = actionSongPosition; actionSong = null; if (index !== null) void removeAt(index); }}>Remove from this playlist</button>
        {:else if tab === "kept"}
          <button type="button" class="destructive" onclick={() => { if (actionSong) void removeDownloads([actionSong]); }}>Remove download</button>
        {:else if tab === "favorites" || (actionSong && library.starredIds.has(actionSong.id))}
          <button type="button" class="destructive" onclick={() => { if (actionSong) void removeFromFavorites([actionSong]); }}>Remove from Liked</button>
        {/if}
        <button type="button" onclick={() => { if (actionSong) toggleSelection(actionSong); actionSong = null; }}>Select for bulk actions</button>
      </div>
    </div>
  {/if}

  {#if playlistPickerSongs}
    <div class="song-action-scrim">
      <button type="button" class="song-action-backdrop" aria-label="Close playlist picker" onclick={() => (playlistPickerSongs = null)}></button>
      <div bind:this={pickerDialog} class="song-action-sheet playlist-picker" role="dialog" aria-modal="true" aria-label="Add to playlist" tabindex="-1" onkeydown={handleDialogKeydown}>
        <div class="song-action-heading"><div><b>Add to playlist</b><span>{playlistPickerSongs.length} selected</span></div><button type="button" aria-label="Close" onclick={() => (playlistPickerSongs = null)}>×</button></div>
        {#if library.playlists.length}
          {#each library.playlists as playlist (playlist.id)}
            <button type="button" disabled={playlistMutationBusy} onclick={() => void addToPlaylist(playlist.id)}>{playlist.name}<span>{playlist.songCount ?? 0} songs</span></button>
          {/each}
        {:else}
          <p class="hint">No playlists are available.</p>
        {/if}
      </div>
    </div>
  {/if}

  {#if offline}
    <p class="hint" role="status">No connection. Showing what this device has — downloads still play.</p>
  {/if}
  {#if keep.error}<p class="hint" role="status">{keep.error}</p>{/if}

  <div class="libbar">
    <nav class="seg" id="libviews" aria-label="Library section">
      <button type="button" data-view="playlists" class:on={tab === "playlists"} aria-pressed={tab === "playlists"} title="Playlists" aria-label="Playlists" onclick={() => open("playlists")}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h9"/><path d="M4 11h9"/><path d="M4 16h6"/><circle cx="17.5" cy="17" r="2.5"/><path d="M20 17V8.5l-3 .8"/></svg>
      </button>
      <button type="button" data-view="artists" class:on={tab === "artists"} aria-pressed={tab === "artists"} title="Artists" aria-label="Artists" onclick={() => open("artists")}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.4"/><path d="M4.8 20c.7-3.3 3.6-5.6 7.2-5.6s6.5 2.3 7.2 5.6"/></svg>
      </button>
      <button type="button" data-view="albums" class:on={tab === "albums"} aria-pressed={tab === "albums"} title="Albums" aria-label="Albums" onclick={() => open("albums")}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.2"/><circle cx="12" cy="12" r="2.2"/></svg>
      </button>
      <button type="button" data-view="songs" class:on={tab === "songs"} aria-pressed={tab === "songs"} title="Songs" aria-label="Songs" onclick={() => open("songs")}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V6.5l9-2V16"/><circle cx="6.6" cy="18" r="2.4"/><circle cx="15.6" cy="16" r="2.4"/></svg>
      </button>
      <button type="button" data-view="favorites" class:on={tab === "favorites"} aria-pressed={tab === "favorites"} title="Liked" aria-label="Liked" onclick={() => open("favorites")}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 8.7c0 5-8.8 11-8.8 11s-8.8-6-8.8-11a4.7 4.7 0 0 1 8.8-2.1 4.7 4.7 0 0 1 8.8 2.1Z"/></svg>
      </button>
      <!-- Native storage stays an internal detail; the user-facing destination is Downloads. -->
      <button type="button" data-view="kept" class:on={tab === "kept"} aria-pressed={tab === "kept"} title="Downloads" aria-label="Downloads" onclick={() => open("kept")}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5v11"/><path d="m7.5 10 4.5 4.5L16.5 10"/><path d="M4.5 19.5h15"/></svg>
      </button>
    </nav>
  </div>

  {#if searching}
    <div class="searchrow">
      <form class="searchbox" onsubmit={submitSearch}>
        <input class="libsearch" placeholder="Search songs, albums, artists" aria-label="Search" bind:value={searchInput} />
        <button
          type="button"
          title="Close search"
          aria-label="Close search"
          onclick={() => {
            searching = false;
            query = "";
            searchInput = "";
          }}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
        </button>
      </form>
    </div>
  {/if}

  <div class="liblayout">
    <!-- Items per row means nothing in List, Artists or Playlists — the host hides the slider
         there (`paintDensity()`), so this hides it on the same rule rather than leaving a
         slider that changes nothing. -->
    <div class="density" id="densityrow" hidden={!((tab === "albums" || tab === "songs") && layout !== "list")}>
      <input type="range" id="songcols" min="2" max={columnsMax()} step="1" aria-label="Items per row" bind:value={columns} />
      <output class="dcolsn" for="songcols">{columns}</output>
    </div>
    <div class="libtoolright">
      <button
        type="button"
        id="compactbtn"
        title="Compact cards"
        aria-label="Compact cards"
        aria-pressed={compact}
        class:on={compact}
        onclick={() => (compact = !compact)}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.4" y="4.6" width="4.6" height="4.6" rx="1.2"/><path d="M11.2 6.1h9.4"/><path d="M11.2 8.7h6.2"/><rect x="3.4" y="13.2" width="4.6" height="4.6" rx="1.2"/><path d="M11.2 14.7h9.4"/><path d="M11.2 17.3h6.2"/></svg>
      </button>
      <!-- One glyph per wall shape, so the button shows the wall you are looking at. -->
      <button
        type="button"
        id="gridstylebtn"
        title={`Grid style: ${gridLabel}`}
        aria-label={`Grid style: ${gridLabel}`}
        aria-pressed={gridStyle !== "std"}
        class:on={gridStyle !== "std"}
        hidden={!gridWall}
        onclick={cycleGridStyle}
      >
        <svg data-grid="std" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3.5" y="3.5" width="7.2" height="7.2" rx="1.4"/>
          <rect x="13.3" y="3.5" width="7.2" height="7.2" rx="1.4"/>
          <rect x="3.5" y="13.3" width="7.2" height="7.2" rx="1.4"/>
          <rect x="13.3" y="13.3" width="7.2" height="7.2" rx="1.4"/>
        </svg>
        <svg data-grid="hex" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 2.4l3.7 2.15v4.3L12 11.1 8.3 8.85v-4.3z"/>
          <path d="M7.9 9.9l3.7 2.15v4.3l-3.7 2.15-3.7-2.15v-4.3z"/>
          <path d="M16.1 9.9l3.7 2.15v4.3l-3.7 2.15-3.7-2.15v-4.3z"/>
        </svg>
        <svg data-grid="mosaic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3.5" y="3.5" width="9" height="17" rx="1.4"/>
          <rect x="15.2" y="3.5" width="5.3" height="7.2" rx="1.2"/>
          <rect x="15.2" y="13.3" width="5.3" height="7.2" rx="1.2"/>
        </svg>
      </button>
      <button
        type="button"
        id="filterbtn"
        class="chip small"
        aria-expanded={filtersOpen}
        aria-controls="libfilters"
        title="Filters"
        aria-label="Filters"
        onclick={() => (filtersOpen = !filtersOpen)}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16l-6.4 7.6V19l-3.2-1.8v-4.6z"/></svg>
      </button>
    </div>
    <!-- The layout seg is `.liblayout`'s own child, not one of `.libtoolright`'s: the host
         pins the seg to the row's centre and the tool buttons to its right edge, and nesting
         the seg inside the absolutely-positioned right group pushed it off the screen edge. -->
    <nav class="seg icons" id="layoutseg" aria-label="Layout" hidden={Boolean(detail) || (tab !== "albums" && tab !== "songs")}>
        <button type="button" data-layout="cards" class:on={layout === "cards"} aria-pressed={layout === "cards"} title="Cards" aria-label="Cards" onclick={() => (layout = "cards")}>
          <!-- A card, not a square: one wide tile with a caption line under it reads as "cards"
               at 16 px, where four rectangles of 8x7 against four of 7x7 did not (they were the
               same picture at that size). The host's own button below carries the same glyph. -->
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.2" y="4" width="17.6" height="11" rx="2"/><path d="M6.4 18.4h11.2"/></svg>
        </button>
        <button type="button" data-layout="grid" class:on={layout === "grid"} aria-pressed={layout === "grid"} title="Grid" aria-label="Grid" onclick={() => (layout = "grid")}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="3.5" width="7" height="7" rx="1.4"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.4"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.4"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.4"/></svg>
        </button>
        <button type="button" data-layout="list" class:on={layout === "list"} aria-pressed={layout === "list"} title="List" aria-label="List" onclick={() => (layout = "list")}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h16"/></svg>
        </button>
      </nav>

    <!-- The host's sort panel: the funnel shows it, `html.filters-open` is what the stylesheet
         reads, and the direction button is the same arrow that reverses the order. The host's
         playlist filter is absent because this client has one library, not a playlist scope. -->
    <div class="libfilters" id="libfilters" hidden={tab === "playlists"}>
      <select
        id="libsort"
        title="Sort"
        value={libSort}
        onchange={(event) => setLibSort(event.currentTarget.value as LibSort)}
      >
        {#each SORT_ORDER as key (key)}
          <option value={key}>{SORT_LABELS[key]}</option>
        {/each}
      </select>
      <button
        type="button"
        id="libsortdir"
        class="chip small"
        aria-pressed={dir === "desc"}
        title="Reverse the order"
        aria-label="Reverse the order"
        onclick={() => (dir = dir === "asc" ? "desc" : "asc")}
      >
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20V5"/><path d="m6.5 11 5.5-6 5.5 6"/></svg>
      </button>
    </div>
  </div>

  <div id="liblist">
  {#if selectionMode}
    <div class="bulkbar" role="toolbar" aria-label="Selected song actions">
      <span>{selectedIds.size} selected</span>
      <button type="button" onclick={selectAllVisible}>Select all</button>
      {#if selectedSongs.length}
        <button type="button" onclick={() => void toggleStars(selectedSongs)}>{allSelectedStarred ? "Unlike" : "Like"}</button>
        {#if keep.ready}
          <button type="button" onclick={() => allSelectedKept ? void removeDownloads(selectedSongs) : void keepSongs(selectedSongs)}>{allSelectedKept ? "Delete downloads" : "Download"}</button>
        {/if}
        <button type="button" disabled={playlistMutationBusy} onclick={() => void openPlaylistPicker(selectedSongs)}>Add to playlist</button>
        {#if library.playlist || tab === "kept" || tab === "favorites"}
        <button type="button" class="destructive" disabled={playlistMutationBusy && Boolean(library.playlist)} onclick={() => void removeFromCurrentList(selectedSongs)}>Remove</button>
        {/if}
      {/if}
      <button type="button" class="bulk-done" onclick={clearSelection}>Done</button>
    </div>
  {/if}
  {#if library.error}
    <p class="hint" role="status">{library.error}</p>
    <button type="button" class="chip small" onclick={retry}>Try again</button>
  {/if}

  {#if library.detailFromDevice}
    <p class="hint" role="status">From this device — the server did not answer, so this is the copy that was already here.</p>
  {/if}

  {#if detail}
    {#if canGoBack}
      <button type="button" class="native-detail-back" onclick={() => void goTo(nav.at - 1)}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>
        Back
      </button>
    {/if}
    {#if library.album}
      {@const album = library.album}
      <div class="hero">
        <div class="hart">
          {#if albumArt(album)}
            <img src={albumArt(album)} alt="" />
          {:else}
            <Cover {library} coverArt={album.coverArt} label={album.name} />
          {/if}
        </div>
        <div class="hmeta">
          <div class="kicker">Album</div>
          <h3>{album.name}</h3>
          <div class="hsub">
            {album.artist ?? ""} · {album.song?.length ?? album.songCount ?? 0} songs
            {#if album.duration}· {Math.round((album.duration ?? 0) / 60)} min{/if}
            {#if keptIn(album)}· <span class="kept-note">{keptIn(album)} available offline</span>{/if}
          </div>
          <div class="hacts">
            <button type="button" class="runplay" onclick={() => play(album.song ?? [], 0)}>{@html SVG.play(14)} Play</button>
            <button type="button" class="ghost" onclick={() => play(shuffled(album.song ?? []), 0)}>Shuffle</button>
            {#if allKept(album.song)}
              <span class="offline-state" role="status" aria-label="Album available offline">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>
                Available offline
              </span>
            {:else}
              <button type="button" class="ghost" disabled={!album.song?.length || keepingAny(album.song)}
                onclick={() => keepAlbum(album)}>{keepLabel(album.song)}</button>
            {/if}
            <button
              type="button"
              class="ghost {album.starred ? "on" : ""}"
              onclick={() => void library.toggleStar("album", album.id)}>{album.starred ? "Unlike album" : "Like album"}</button
            >
          </div>
        </div>
      </div>
      <div class="detaillist tracklist">
        <SongTable
          songs={album.song ?? []}
          covers={library.covers}
          currentId={player.track?.id ?? null}
          playing={player.playing}
          {sort}
          {dir}
          starred={library.starredIds}
          offline={keepView}
          selected={selectedIds}
          {selectionMode}
          onselect={toggleSelection}
          onaction={menuFor}
          onsort={setSort}
          onplay={(index) => playRow(sortSongs(album.song ?? [], sort, dir), index)}
          onqueue={(index) => {const song = sortSongs(album.song ?? [], sort, dir)[index]; if (song) queue(song);}}
          onstar={(song) => void library.toggleStar("song", song.id)}
          ondownload={(song) => download(song)}
        />
      </div>
    {:else if library.artist}
      {@const artist = library.artist}
      <div class="hero">
        <div class="hart round"><Cover {library} coverArt={artist.coverArt} label={artist.name} /></div>
        <div class="hmeta">
          <div class="kicker">Artist</div>
          <h3>{artist.name}</h3>
          <div class="hsub">{artistAlbums(artist).length} albums</div>
          <div class="hacts">
            <button type="button" class="runplay" onclick={() => play(artistAlbums(artist).flatMap((album) => album.song ?? []), 0)}>{@html SVG.play(14)} Play</button>
          </div>
        </div>
      </div>
      <div class="songgrid">
        {#each artistAlbums(artist) as album (album.id)}
          <AlbumCard
            {library}
            {album}

            starred={Boolean(album.starred)}
            onopen={() => void openAlbumDetail(album.id)}
            onplay={() => void openAlbumDetail(album.id).then((full) => full?.song && play(full.song, 0))}
            onqueue={() => void openAlbumDetail(album.id).then((full) => full?.song?.[0] && queue(full.song[0]))}
            onstar={() => void library.toggleStar("album", album.id)}
            ondownload={() => keepAlbum(album)}
          />
        {/each}
      </div>
    {:else if library.playlist}
      {@const playlist = library.playlist}
      <div class="hero">
        <div class="hart"><Cover {library} coverArt={playlist.entry?.[0]?.coverArt} label={playlist.name} /></div>
        <div class="hmeta">
          <div class="kicker">Playlist</div>
          <h3>{playlist.name}</h3>
          <div class="hsub">{playlist.entry?.length ?? playlist.songCount ?? 0} songs</div>
          <div class="hacts">
            <button type="button" class="runplay" onclick={() => play(playlist.entry ?? [], 0)}>{@html SVG.play(14)} Play</button>
            <button
              type="button"
              class="ghost"
              title={`Shuffle ${playlist.name}`}
              aria-label={`Shuffle ${playlist.name}`}
              disabled={!playlist.entry?.length || shuffling}
              aria-busy={shuffling}
              onclick={() => void shuffleContext()}>Shuffle</button>
            {#if keep.ready}
              {#if allKept(playlist.entry)}
                <span class="offline-state" role="status" aria-label="Playlist available offline">
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>
                  Available offline
                </span>
              {:else}
                <button
                  type="button"
                  class="ghost"
                  disabled={!playlist.entry?.length || keepingAny(playlist.entry)}
                  onclick={() => keepSongs(playlist.entry ?? [])}>{keepLabel(playlist.entry)}</button>
              {/if}
            {/if}
          </div>
          <div class="hedit">
            {#if renaming}
              <form class="hrename" onsubmit={saveRename}>
                <input
                  type="text"
                  bind:value={renameTo}
                  aria-label="Playlist name"
                  autocomplete="off"
                  autocorrect="off"
                  enterkeyhint="done"
                />
                <button type="submit" disabled={!renameTo.trim() || playlistMutationBusy}>Save</button>
                <button type="button" disabled={playlistMutationBusy} onclick={() => (renaming = false)}>Cancel</button>
              </form>
            {:else}
              <button type="button" class="ghost" disabled={playlistMutationBusy} onclick={startRename}>Rename</button>
            {/if}
            <button
              type="button"
              class="ghost"
              disabled={!player.track || playlistMutationBusy}
              title={player.track ? `Add ${player.track.title}` : "Nothing is playing"}
              onclick={() => void addPlaying()}>Add the playing song</button>
          </div>
        </div>
      </div>
      <div class="detaillist tracklist">
        <SongTable
          songs={playlist.entry ?? []}
          covers={library.covers}
          currentId={player.track?.id ?? null}
          playing={player.playing}
          {sort}
          {dir}
          starred={library.starredIds}
          offline={keepView}
          selected={selectedIds}
          {selectionMode}
          onselect={toggleSelection}
          onaction={menuFor}
          onsort={setSort}
          onplay={(index) => playRow(sortSongs(playlist.entry ?? [], sort, dir), index)}
          onqueue={(index) => {const song = sortSongs(playlist.entry ?? [], sort, dir)[index]; if (song) queue(song);}}
          onstar={(song) => void library.toggleStar("song", song.id)}
          ondownload={(song) => download(song)}
          onremove={playlistMutationBusy ? undefined : (index) => {
            const song = sortSongs(playlist.entry ?? [], sort, dir)[index];
            const at = song ? (playlist.entry ?? []).indexOf(song) : -1;
            if (at >= 0) void removeAt(at);
          }}
        />
      </div>
    {/if}
  {:else if tab === "albums"}
    {#if layout === "list"}
      <div class="songtable">
        {#each orderedAlbums as album (album.id)}
          <button type="button" class="songrow albumrow" onclick={() => void openAlbumDetail(album.id)}>
            <div class="idx"></div>
            <div class="thumb">
              {#if albumArt(album)}<img src={albumArt(album)} alt="" loading="lazy" />{/if}
            </div>
            <div class="st"><span class="sttext"><b>{album.name}</b></span></div>
            <div class="sartist">{album.artist ?? ""}</div>
            <div class="salbum">{album.songCount ?? ""} songs</div>
            <div class="votes"></div>
            <div class="sdur">{album.year ?? ""}</div>
            <span class="send"></span>
          </button>
        {/each}
      </div>
    {:else}
      <div class={layout === "grid" ? "covergrid album-cover-grid" : "songgrid"} data-style={gridStyle}>
        {#each orderedAlbums as album (album.id)}
          {#if layout === "grid"}
            <div class="cover-tile album-cover-tile" data-id={album.id}>
              <button type="button" class="covercell" title={album.name} aria-label={`${album.name} — open`} onclick={() => void openAlbumDetail(album.id)}>
                <span class="coverart"><Cover {library} coverArt={album.coverArt} label={album.name} /></span>
                <span class="covername"><b>{album.name}</b></span>
              </button>
              <button type="button" class="cover-download" title={allKept(album.song ?? []) ? "Available offline" : keepLabel(album.song)} aria-label={`${allKept(album.song ?? []) ? "Available offline" : "Download album for offline"}: ${album.name}`} disabled={allKept(album.song ?? []) || keepingAny(album.song)} onclick={() => keepAlbum(album)}>
                {#if allKept(album.song ?? [])}
                  <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>
                {:else}
                  <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 20h14"/></svg>
                {/if}
              </button>
            </div>
          {:else}
            <AlbumCard
              {library}
              {album}

              starred={Boolean(album.starred)}
              onopen={() => void openAlbumDetail(album.id)}
              onplay={() => void openAlbumDetail(album.id).then((full) => full?.song && play(full.song, 0))}
              onqueue={() => void openAlbumDetail(album.id).then((full) => full?.song?.[0] && queue(full.song[0]))}
              onstar={() => void library.toggleStar("album", album.id)}
              ondownload={() => keepAlbum(album)}
            />
          {/if}
        {/each}
      </div>
    {/if}
    {#if library.loadingAlbums}
      <p class="hint">Loading…</p>
    {:else if !library.albumsDone}
      <button type="button" class="chip small" onclick={() => void library.loadAlbums()}>Show more</button>
    {/if}
  {:else if tab === "songs" || tab === "favorites" || (searching && query)}
    {#if layout === "grid" && tab === "songs"}
      <div class="covergrid song-cover-grid" data-style={gridStyle} aria-label="Songs">
        {#each orderedSongs as song, index (song.id)}
          <div class="cover-tile song-cover-tile" class:playing={player.track?.id === song.id} data-id={song.id}>
            <button type="button" class="covercell" title={`${song.title}${song.album ? ` — ${song.album}` : ""}`} aria-label={`${song.title} — ${song.albumId ? "open album" : "play song"}`} onclick={() => openSongAlbum(song, index)}>
              <span class="coverart"><Cover {library} coverArt={song.coverArt} label={song.album ?? song.title} /></span>
              <span class="covername"><b>{song.title}</b></span>
            </button>
            <button type="button" class="cover-download" title={keep.has(song.id) ? "Downloaded for offline" : keep.keeping(song.id) ? "Downloading…" : "Download song for offline"} aria-label={keep.has(song.id) ? `Downloaded for offline: ${song.title}` : `Download song for offline: ${song.title}`} aria-pressed={keep.has(song.id)} disabled={!keep.ready || keep.has(song.id) || keep.keeping(song.id)} onclick={() => download(song)}>
              {#if keep.has(song.id)}
                <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>
              {:else}
                <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 20h14"/></svg>
              {/if}
            </button>
          </div>
        {/each}
      </div>
    {:else if layout === "cards" && tab === "songs"}
      <div class="songgrid song-card-grid" aria-label="Songs">
        {#each orderedSongs as song, index (song.id)}
          <SongRow
            {song}
            {index}
            art={library.covers[song.coverArt ?? song.albumId ?? ""] ?? ""}
            current={song.id === player.track?.id}
            playing={player.playing}
            starred={library.starredIds.has(song.id)}
            kept={keep.has(song.id)}
            busy={keepView.stateOf(song.id)}
            canStar={true}
            canDownload={keep.ready}
            selected={selectedIds.has(song.id)}
            {selectionMode}
            onselect={() => toggleSelection(song)}
            onplay={() => playRow(orderedSongs, index)}
            onqueue={() => queue(song)}
            onstar={() => void library.toggleStar("song", song.id)}
            ondownload={() => download(song)}
            onaction={(opener) => menuFor(song, index, opener)}
          />
        {/each}
      </div>
    {:else}
      <div class="detaillist tracklist">
        <SongTable
          songs={shown}
          covers={library.covers}
          currentId={player.track?.id ?? null}
          playing={player.playing}
          {sort}
          {dir}
          starred={library.starredIds}
          offline={keepView}
          selected={selectedIds}
          {selectionMode}
          onselect={toggleSelection}
          onaction={menuFor}
          onremove={tab === "favorites" ? (index) => {
            const song = sortSongs(shown, sort, dir)[index];
            if (song) void removeFromFavorites([song]);
          } : undefined}
          empty={searching ? "No songs match that." : tab === "favorites" ? "No liked songs yet." : "No songs here."}
          onsort={setSort}
          onplay={(index) => playRow(sortSongs(shown, sort, dir), index)}
          onqueue={(index) => {const song = sortSongs(shown, sort, dir)[index]; if (song) queue(song);}}
          onstar={(song) => void library.toggleStar("song", song.id)}
          ondownload={(song) => download(song)}
        />
      </div>
    {/if}
    {#if searching && library.results.albums.length}
      <h3 class="kicker">Albums</h3>
      <div class="songgrid">
        {#each library.results.albums as album (album.id)}
          <AlbumCard
            {library}
            {album}

            onopen={() => void openAlbumDetail(album.id)}
            onplay={() => void openAlbumDetail(album.id).then((full) => full?.song && play(full.song, 0))}
            onqueue={() => void openAlbumDetail(album.id).then((full) => full?.song?.[0] && queue(full.song[0]))}
            onstar={() => void library.toggleStar("album", album.id)}
            ondownload={() => keepAlbum(album)}
          />
        {/each}
      </div>
    {/if}
    {#if searching && library.results.artists.length}
      <h3 class="kicker">Artists</h3>
      <div class="songgrid">
        {#each library.results.artists as artist (artist.id)}
          <button type="button" class="songcard acard" onclick={() => void openArtistDetail(artist.id)}>
            <div class="thumb"><Cover {library} coverArt={artist.coverArt} label={artist.name} /></div>
            <div class="st"><span class="sttext"><b>{artist.name}</b></span></div>
            <div class="sartist">{artist.albumCount ?? artist.album?.length ?? 0} albums</div>
          </button>
        {/each}
      </div>
    {/if}
  {:else if tab === "artists"}
    <div class="songgrid">
      {#each library.artists as artist (artist.id)}
        <button type="button" class="songcard acard" onclick={() => void openArtistDetail(artist.id)}>
          <div class="thumb"><Cover {library} coverArt={artist.coverArt} label={artist.name} /></div>
          <div class="st"><span class="sttext"><b>{artist.name}</b></span></div>
          <div class="sartist">{artist.albumCount ?? artist.album?.length ?? 0} albums</div>
        </button>
      {/each}
    </div>
  {:else if tab === "playlists"}
    <form class="newlist" onsubmit={makePlaylist}>
      <input
        type="text"
        bind:value={newName}
        placeholder="New playlist"
        aria-label="New playlist name"
        autocomplete="off"
        autocorrect="off"
        enterkeyhint="done"
      />
      <button type="submit" class="chip small" disabled={!newName.trim()}>Create</button>
      <button type="button" class="chip small" disabled={library.loadingPlaylists} aria-busy={library.loadingPlaylists}
        onclick={() => void library.loadPlaylists(true)}>{library.loadingPlaylists ? "Refreshing…" : "Refresh playlists"}</button>
    </form>
    {#if library.playlistsError}<p class="hint" role="status">{library.playlistsError}</p>{/if}
    {#if !library.playlists.length && !library.loadingPlaylists && !library.playlistsError}
      <p class="hint" role="status">No playlists on this server yet.</p>
    {/if}
    <div class="songtable">
      {#each library.playlists as playlist (playlist.id)}
        <div class="songrow playlistrow">
          <div class="thumb playlist-cover" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h11M4 11h11M4 16h7"/><circle cx="18" cy="16.5" r="2.5"/><path d="M20.5 16.5V8l-3 .8"/></svg></div>
          <button type="button" class="st playlist-open" onclick={() => void openPlaylistDetail(playlist.id)}><b>{playlist.name}</b><small>{playlist.songCount ?? 0} songs</small></button>
          <span class="playlist-actions">
            {#if keep.ready}
              <button
                type="button"
                class="sdl"
                disabled={downloadingCollections.includes(`playlist:${playlist.id}`)}
                aria-busy={downloadingCollections.includes(`playlist:${playlist.id}`)}
                title="Download playlist for offline"
                aria-label={`Download ${playlist.name} for offline`}
                onclick={() => void downloadCollection("playlist", playlist.id)}
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/></svg>
              </button>
            {/if}
          </span>
        </div>
      {/each}
    </div>
  {:else if tab === "kept"}
    {#if keep.error}
      <!-- A shell without the keep commands says so, rather than drawing an empty folder that
           looks like a person kept nothing. -->
      <p class="hint">{keep.error}</p>
    {:else if keep.rows.length}
      <div class="kepthead">
        <p class="hint">
          {keep.rows.length} song{keep.rows.length === 1 ? "" : "s"} · {size(keep.bytes)} on this device
        </p>
        <button type="button" class="chip small" onclick={() => void keep.clear()}>Remove all</button>
      </div>
      <div class="detaillist tracklist">
        <SongTable
          songs={keptSongs}
          covers={library.covers}
          currentId={player.track?.id ?? null}
          playing={player.playing}
          {sort}
          {dir}
          selected={selectedIds}
          {selectionMode}
          onselect={toggleSelection}
          onaction={menuFor}
          canStar={false}
          empty="No downloads on this device."
          onsort={setSort}
          onplay={(index) => playRow(sortSongs(keptSongs, sort, dir), index)}
          onqueue={(index) => {const song = sortSongs(keptSongs, sort, dir)[index]; if (song) queue(song);}}
          onstar={() => {}}
          ondownload={(song) => void removeDownloads([song])}
          onremove={(index) => {
            const song = sortSongs(keptSongs, sort, dir)[index];
            if (song) void removeDownloads([song]);
          }}
        />
      </div>
    {:else}
      <p class="hint">
        Nothing downloaded yet. Open an album, playlist, or song and choose “Download for offline”.
      </p>
    {/if}
  {/if}
  </div>

  <!-- The host's floating pair. Each button appears only where there is somewhere to go, so an
       empty pair never floats over the wall. -->
  {#if canGoBack || canGoForward}
    <div id="floatingnav" class="floatingnav">
      <button type="button" id="navback" title="Back" aria-label="Back" onclick={() => void goTo(nav.at - 1)}>‹</button>
      <button type="button" id="navfwd" title="Forward" aria-label="Forward" onclick={() => void goTo(nav.at + 1)}>›</button>
    </div>
  {/if}
</section>

<style>
  /* The host draws the library; this shell only has to not get in its way. The one thing the
     host's page gives itself and a component root does not is a page column, so that is here. */
  /* No bottom padding here: the host's own `body:has(#player.on)` rule reserves the bar's
     height, and a second reserve under it left 300 px of empty page below the last card. */
  .player-shell {
    width: 100%;
    max-width: 1000px;
    margin: 0 auto;
    padding: max(20px, calc(env(safe-area-inset-top) + 18px)) 14px 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  /* The brand header is intentionally absent on phones. The library section bar and its
     contextual Back/Forward controls remain available alongside the app's bottom destinations. */

  .native-detail-back {
    display: none;
  }

  :global(html[data-native-phone="on"]) .native-detail-back {
    display: inline-flex;
    align-items: center;
    align-self: flex-start;
    gap: 7px;
    min-height: 40px;
    margin: 0 0 2px;
    padding: 0 14px 0 10px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: var(--panel);
    color: var(--text);
    font: inherit;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }

  @media (max-width: 760px) {
    :global(html[data-native-phone="on"]) #appnav {
      gap: 0;
      padding-inline: 2px;
    }

    :global(html[data-native-phone="on"]) #appnav .tab {
      padding-inline: 1px;
      font-size: 10px;
      letter-spacing: -0.35px;
    }
  }

  .kept-note {
    color: var(--accent);
  }

  .offline-state {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 44px;
    padding: 0 17px;
    border: 1px solid color-mix(in srgb, var(--accent) 42%, var(--line));
    border-radius: 999px;
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    color: var(--accent);
    font-size: 14px;
    font-weight: 650;
    white-space: nowrap;
  }

  .albumrow {
    width: 100%;
    text-align: left;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  .albumrow:hover {
    background: var(--panel);
  }

  /* `.hero .hart` is the host's own 208 px / 132 px (player.css): an override here was making
     the detail cover smaller than the host's at both widths. */
  .hart.round {
    border-radius: 50%;
    overflow: hidden;
  }

  /* The playlist's own writes, under its Play and Keep row: rename and "add the playing song". */
  .hedit,
  .hrename,
  .newlist,
  .kepthead {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .hedit {
    margin-top: 8px;
  }

  .newlist {
    margin-bottom: 10px;
  }

  .newlist input,
  .hrename input {
    min-width: 0;
    flex: 1 1 12rem;
    padding: 8px 12px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--panel);
    color: var(--text);
    font: inherit;
    font-size: 14px;
  }

  .kepthead {
    justify-content: space-between;
    margin-bottom: 8px;
  }

  :global(#toast:has(.toast-undo)) {
    display: flex;
    align-items: center;
    gap: 12px;
    pointer-events: auto;
    padding: 8px 10px 8px 14px;
  }

  :global(.toast-undo) {
    border: 0;
    border-radius: 7px;
    padding: 6px 10px;
    min-height: 32px;
    background: var(--accent);
    color: #101014;
    font-weight: 700;
  }

  .bulkbar {
    position: sticky;
    top: 0;
    z-index: 18;
    display: flex;
    align-items: center;
    gap: 7px;
    overflow-x: auto;
    padding: 8px;
    margin: 0 0 10px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: color-mix(in srgb, var(--panel) 94%, var(--accent));
    scrollbar-width: none;
  }

  .bulkbar span { flex: 0 0 auto; padding: 0 5px; color: var(--dim); font-size: 12px; }
  .bulkbar button,
  .song-action-sheet > button {
    flex: 0 0 auto;
    min-height: 36px;
    padding: 7px 11px;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--panel2);
    color: var(--text);
    font: inherit;
    font-size: 13px;
  }
  .bulkbar .bulk-done { margin-left: auto; }
  .bulkbar .destructive,
  .song-action-sheet > .destructive { color: #ffb3b3; }

  .song-action-scrim {
    position: fixed;
    inset: 0;
    z-index: 120;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    padding: 14px 12px calc(14px + env(safe-area-inset-bottom, 0px));
    background: #0009;
    backdrop-filter: blur(3px);
  }

  .song-action-backdrop {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    border: 0;
    background: transparent;
  }

  .song-action-sheet {
    position: relative;
    z-index: 1;
    display: grid;
    gap: 7px;
    width: min(100%, 460px);
    max-height: min(82vh, 680px);
    overflow: auto;
    padding: 14px;
    border: 1px solid var(--line);
    border-radius: 18px;
    background: var(--panel);
    box-shadow: 0 18px 54px #0009;
  }

  .song-action-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 3px 3px 10px;
    border-bottom: 1px solid var(--line);
  }
  .song-action-heading > div { display: grid; min-width: 0; gap: 3px; }
  .song-action-heading b,
  .song-action-heading span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .song-action-heading span { color: var(--dim); font-size: 12px; }
  .song-action-heading > button { width: 34px; height: 34px; border: 0; border-radius: 50%; background: var(--panel2); color: var(--text); font-size: 22px; }
  .song-action-sheet > button { width: 100%; text-align: left; }
  .song-action-sheet > button span { float: right; color: var(--dim); font-size: 12px; }
  .song-action-sheet > button:active,
  .bulkbar button:active { transform: scale(.98); }

  @media (max-width: 700px) {
    .player-shell {
      padding: max(20px, calc(env(safe-area-inset-top, 0px) + 18px)) 10px 0;
    }
  }

  /* Reuse the website's card grid while allowing the client row controls to stay intact.
     The album artwork leads; title and artist follow; downloads, like, play, queue and More
     remain attached to every song card. */
  :global(.song-card-grid .songrow) {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-rows: auto auto auto auto;
    grid-template-areas: none;
    align-items: start;
    gap: 6px;
    height: auto;
    min-height: 0;
    padding: 6px;
    border: 1px solid var(--line);
    border-radius: 14px;
    background: var(--panel);
  }
  :global(.song-card-grid .songrow > .idx),
  :global(.song-card-grid .songrow > .votes) { display: none; }
  :global(.song-card-grid .songrow > .thumb) {
    grid-column: 1 / -1;
    grid-row: 1;
    width: 100%;
    height: auto;
    aspect-ratio: 1;
    border-radius: 10px;
  }
  :global(.song-card-grid .songrow > .st) {
    grid-column: 1 / -1;
    grid-row: 2;
    display: block;
    min-width: 0;
  }
  :global(.song-card-grid .songrow > .salbum) {
    grid-column: 1;
    grid-row: 3;
    min-width: 0;
    overflow: hidden;
    color: var(--dim);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  :global(.song-card-grid .songrow > .sdur) {
    grid-column: 2;
    grid-row: 3;
    justify-self: end;
  }
  :global(.song-card-grid .songrow .rowacts) {
    grid-column: 1 / -1;
    grid-row: 4;
    grid-area: auto;
    flex-wrap: wrap;
    justify-content: flex-start;
    width: 100%;
    max-width: 100%;
  }
  :global(.song-card-grid .songrow .rowacts > button) {
    width: 40px;
    min-width: 40px;
    height: 40px;
    min-height: 40px;
  }

  :global(.cover-tile) { position: relative; min-width: 0; }
  :global(.cover-tile > .covercell) { width: 100%; }
  :global(.album-cover-grid .covername),
  :global(.song-cover-grid .covername) { display: block !important; }
  :global(.cover-tile .coverart .acover) {
    width: 100%;
    height: 100%;
    border-radius: inherit;
  }
  :global(.cover-tile .coverart .acover .cover) {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  :global(.cover-download) {
    position: absolute;
    z-index: 3;
    top: 8px;
    right: 8px;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    min-width: 44px;
    min-height: 44px;
    padding: 0;
    border: 1px solid #ffffff38;
    border-radius: 50%;
    background: #0b0c11dc;
    color: var(--text);
    box-shadow: 0 3px 12px #0008;
    backdrop-filter: blur(8px);
  }
  :global(.cover-download:disabled) { color: var(--accent); opacity: 1; }

  @media (max-width: 360px) {
    :global(.song-card-grid .songrow .rowacts > button) {
      width: 36px;
      min-width: 36px;
      height: 36px;
      min-height: 36px;
    }
  }

  .mobile-shuffle {
    display: none;
  }

  @media (max-width: 760px), (display-mode: standalone) and (pointer: coarse) {
    .player-shell > header {
      display: none;
    }

    .mobile-shuffle {
      display: inline-grid;
    }
  }

  /* The host reserves 112px for the bar plus the nav band, but on a desk the bar floats 16px
     above the page edge, so its top edge is 128px up and the last row lost its foot behind it.
     On a phone the nav band already covers that offset. */
  @media (min-width: 761px) {
    .player-shell {
      padding-bottom: 16px;
    }
  }
</style>
