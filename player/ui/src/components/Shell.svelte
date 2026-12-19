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
  import type { Album, Artist, ListeningActivity, Song } from "../lib/subsonic";
  import { matches, sortAlbums, sortSongs, type SongSortKey, type SortDir } from "../lib/library/sort";
  import { SVG } from "../lib/ui/icons";
  import ActivityFeed from "./ActivityFeed.svelte";
  import type { SocialItem } from "../lib/hardly/social";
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
  let activityOpen = $state(false);
  let activity = $state<ListeningActivity[]>([]);
  let communityActivity = $state<SocialItem[] | null>(null);
  let activityLoading = $state(false);
  let activityError = $state("");
  let activityLoaded = $state(false);
  async function loadActivity(): Promise<void> {
    if (activityLoading) return;
    activityLoading = true;
    activityError = "";
    try {
      communityActivity = await library.activity();
      if (communityActivity === null) activity = await library.nowPlaying();
      activityLoaded = true;
    }
    catch (error) { activityError = error instanceof Error ? error.message : "Activity could not be loaded."; }
    finally { activityLoading = false; }
  }
  $effect(() => {
    if (!activityOpen || settingsOpen) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void loadActivity();
    }, 30000);
    return () => clearInterval(timer);
  });
  function openActivity(): void {
    onclosequeue?.();
    settingsOpen = false;
    library.closeDetail();
    activityOpen = true;
    searchInput = "";
    window.scrollTo(0, 0);
    void loadActivity();
  }


  type Tab = "albums" | "songs" | "artists" | "playlists" | "favorites" | "kept";

  let tab = $state<Tab>("albums");
  let searchInput = $state("");
  let searchField = $state<HTMLInputElement>();
  const phoneWidth = matchMedia("(max-width: 760px)");
  let mobileHeader = $state(phoneWidth.matches);
  $effect(() => {
    const resize = () => { mobileHeader = phoneWidth.matches; };
    phoneWidth.addEventListener("change", resize);
    return () => phoneWidth.removeEventListener("change", resize);
  });
  const query = $derived(searchInput.trim());
  const searching = $derived(Boolean(query));
  let remoteSearching = $state(false);
  type Layout = "cards" | "list" | "grid";
  const savedLayout = (): Layout => {
    try {
      const value = localStorage.getItem("hl.songLayout");
      if (value === "list" || value === "grid") return value;
    } catch { /* storage unavailable */ }
    return "cards";
  };
  let layout = $state<Layout>(savedLayout());
  $effect(() => {
    try { localStorage.setItem("hl.songLayout", layout); } catch { /* storage unavailable */ }
  });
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
  let heroVisible = $state(true);
  function observeHero(element: HTMLElement) {
    heroVisible = true;
    if (!("IntersectionObserver" in window)) return {};
    const observer = new IntersectionObserver(([entry]) => { heroVisible = Boolean(entry?.isIntersecting); }, { rootMargin: "-120px 0px 0px 0px" });
    observer.observe(element);
    return { destroy: () => observer.disconnect() };
  }
  const libraryDestination = $derived(tab !== "kept" || Boolean(detail));
  const shuffleTitle = $derived.by(() => {
    if (library.playlist) return `Shuffle ${library.playlist.name}`;
    if (library.album) return `Shuffle ${library.album.name}`;
    if (library.artist) return `Shuffle ${library.artist.name}`;
    if (searching && tab !== "kept" && tab !== "favorites") return "Shuffle search results";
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
    if (tab === "songs") return filteredResults(library.songs, library.results.songs, (song) => matches(song, query));
    return [];
  });

  const shown = $derived.by(() => {
    const needle = query;
    if (!needle) return songs;
    return songs.filter((song) => matches(song, needle));
  });

  function open(next: Tab): void {
    onclosequeue?.();
    activityOpen = false;
    settingsOpen = false;
    selectionMode = false;
    selectedIds = new Set();
    searchInput = "";
    nav = rootHistory();
    tab = next;
    library.closeDetail();
    window.scrollTo(0, 0);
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
      ...(library.album?.song ?? []).map((song) => song.coverArt),
      ...(tab === "songs" ? library.songs.map((song) => song.coverArt) : []),
      ...(library.playlist?.entry ?? []).map((song) => song.coverArt),
      ...(tab === "favorites" ? library.starred.songs.map((song) => song.coverArt) : []),
      ...keep.rows.map((song) => song.coverArt),
      ...(tab === "songs" ? library.results.songs.map((song) => song.coverArt) : []),
    ];
    untrack(() => void library.rememberCovers(ids));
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
    void orderedAlbums.length;
    void orderedSongs.length;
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
    if (song?.id === player.track?.id) { if (song) void player.toggle(); }
    else if (song) void player.playSong(song);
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
        const list = shown;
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

      if (searching && tab === "songs") {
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

      if (searching && (tab === "albums" || tab === "artists" || tab === "playlists")) {
        const lists: Song[] = [];
        const albumList = tab === "albums" ? orderedAlbums : [];
        const artistList = tab === "artists" ? filteredArtists : [];
        const playlistList = tab === "playlists" ? filteredPlaylists : [];
        for (const album of albumList) {
          try { lists.push(...((await library.offlineAlbum(album.id)).song ?? [])); } catch { /* unavailable collection */ }
        }
        for (const artist of artistList) {
          try {
            const full = await library.readArtist(artist.id);
            // The filter already selected an artist; their albums need no further name filter.
            for (const album of full.album ?? []) {
              try { lists.push(...((await library.offlineAlbum(album.id)).song ?? [])); } catch { /* unavailable album */ }
            }
          } catch { /* unavailable artist */ }
        }
        for (const playlist of playlistList) {
          try { lists.push(...((await library.offlinePlaylist(playlist.id)).entry ?? [])); } catch { /* unavailable playlist */ }
        }
        const songs = [...new Map(lists.map((song) => [song.id, song])).values()];
        const available = offline || !navigator.onLine ? songs.filter((song) => keep.has(song.id)) : songs;
        if (available.length) await player.playQueue(shuffled(available), 0);
        else say("No playable tracks match this view.");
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
          ? shown.filter((song) => keep.has(song.id))
          : shown.slice();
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

  async function download(song: Song): Promise<void> {
    if (keep.has(song.id) || keep.keeping(song.id)) return;
    say("Downloading for offline");
    const saved = await keep.keep(song);
    say(saved ? "Available offline" : keep.error || "Download could not be completed");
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

  async function playAlbum(album: Album, next = false): Promise<void> {
    try {
      const full = await library.offlineAlbum(album.id);
      const tracks = full.song ?? [];
      if (!tracks.length) { say("No tracks in this album."); return; }
      if (next) { player.enqueue(tracks, { next: true }); say("Album added to queue"); }
      else play(tracks, 0);
    } catch (error) { say(error instanceof Error ? error.message : "Album could not be loaded."); }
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
    if (query && !detail && !activityOpen && !settingsOpen && ["albums", "songs", "artists"].includes(tab)) await library.search(query);
  }

  // Filter the cached catalogue immediately, then supplement it with server search results.
  function namedMatch(...parts: (string | undefined)[]): boolean {
    return parts.join(" ").toLocaleLowerCase().includes(query.toLocaleLowerCase());
  }

  function filteredResults<T extends { id: string }>(local: T[], remote: T[], match: (item: T) => boolean): T[] {
    if (!query) return local;
    const results = new Map(local.filter(match).map((item) => [item.id, item]));
    if (library.lastQuery === query) for (const item of remote) results.set(item.id, item);
    return [...results.values()];
  }

  $effect(() => {
    const text = query;
    if (!text || detail || activityOpen || settingsOpen || !["albums", "songs", "artists"].includes(tab) || offline || !library.ready) {
      remoteSearching = false;
      return;
    }
    remoteSearching = true;
    const timer = setTimeout(() => {
      void library.search(text).finally(() => {
        if (query === text) remoteSearching = false;
      });
    }, 320);
    return () => clearTimeout(timer);
  });

  const filteredArtists = $derived([...filteredResults(library.artists, library.results.artists, (artist) => namedMatch(artist.name))].sort((a, b) => a.name.localeCompare(b.name)));
  const filteredPlaylists = $derived(library.playlists.filter((playlist) => namedMatch(playlist.name)).sort((a, b) => a.name.localeCompare(b.name)));
  const searchLabel = $derived(activityOpen ? "Filter activity" : library.artist ? "Filter artist albums" : detail ? "Filter tracks" : `Search ${title.toLowerCase()}`);

  // The wall and the album list are drawn from the server's own order, so a sort has to be
  // applied here. Song lists sort themselves (`SongTable`), and nothing else does.
  const orderedAlbums = $derived(sortAlbums(filteredResults(library.albums, library.results.albums, (album) => namedMatch(album.name, album.artist)), sort, dir));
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
    untrack(() => { searchInput = ""; clearSelection(); if (entry) { activityOpen = false; settingsOpen = false; window.scrollTo(0, 0); } });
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
    return () => document.documentElement.classList.remove("filters-open");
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
  const keptSongs = $derived(keep.rows.map((song) => ({ ...songsById.get(song.id), ...song })).filter((song) => matches(song, query)));
  const selectionList = $derived(tab === "kept" && !detail ? keptSongs : shown);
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
    return (artist.album ?? []).filter((album) => namedMatch(album.name, album.artist));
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

  async function playArtist(artist: Artist): Promise<void> {
    const tracks = await artistSongs(artist);
    const available = offline || !navigator.onLine ? tracks.filter((song) => keep.has(song.id)) : tracks;
    if (available.length) play(available, 0);
    else say("No playable tracks from this artist.");
  }

  async function refreshLibrary(): Promise<void> {
    if (library.syncing || !library.ready) return;
    await library.sync();
    if (!library.fromDevice && !library.error) {
      ononline?.();
      say("Library refreshed");
    } else say(library.error || "Using the saved library");
  }

  function openSettings(): void {
    onclosequeue?.();
    library.cancelDetailRequest();
    settingsOpen = true;
    window.scrollTo(0, 0);
  }
</script>

<section id="view-library" class="player-shell" class:detail-open={Boolean(detail)} bind:this={shellRoot}>
  {#if !settingsOpen}
  <div class="library-header" class:detail-heading={Boolean(detail)}>
    <div class="library-heading">
      {#if (canGoBack || canGoForward) && !activityOpen}
        <div id="floatingnav" class="header-history" aria-label="Library history">
          {#if canGoBack}
            <button type="button" id="navback" class="header-button" aria-label="Back" onclick={() => void goTo(nav.at - 1)}>‹</button>
          {/if}
          {#if canGoForward}
            <button type="button" id="navfwd" class="header-button" aria-label="Forward" onclick={() => void goTo(nav.at + 1)}>›</button>
          {/if}
        </div>
      {/if}
      <div class="heading-text">
        <h1 id="libtitle">{activityOpen ? "Activity" : detail && !heroVisible ? detail.name : title}</h1>
      </div>
      {#if activityOpen}
        <button type="button" class="header-button" aria-label="Refresh activity" disabled={activityLoading} onclick={() => void loadActivity()}>↻</button>
      {:else}
      <button type="button" class="header-button" id={mobileHeader ? "btn-shuffle-mobile" : "btn-shuffle"} title={shuffleTitle} aria-label={shuffleTitle} disabled={shuffling} onclick={() => void shuffleContext()}>
        <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7h4l5 10h6m-15 0h4l1.6-3.2M14 7h4m-1.5-2.5L19 7l-2.5 2.5m0 5L19 17l-2.5 2.5"/></svg>
      </button>
      <button type="button" class="header-button" id="appnav-queue" aria-label="Playback queue" aria-expanded={queueOpen} onclick={() => onqueue?.()}>
        <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10"/></svg>
      </button>
      {/if}
    </div>
    <form class="context-search" onsubmit={submitSearch} role="search">
      <button type="button" id="btn-search" class="search-focus" aria-label="Focus search" onclick={() => searchField?.focus()}>
        <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.4 15.4 21 21"/></svg>
      </button>
      <input class="libsearch" bind:this={searchField} type="search" placeholder={searchLabel} aria-label={searchLabel} bind:value={searchInput} autocomplete="off" enterkeyhint="search" />
      {#if searching}<button type="button" aria-label="Clear search" onclick={() => (searchInput = "")}>×</button>{/if}
    </form>
  </div>

  {/if}

  <Settings
    inline={true}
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

  <nav id="appnav" class="player-destinations" aria-label="Main navigation">
    <button type="button" class:active={libraryDestination && !settingsOpen && !activityOpen} aria-current={libraryDestination && !settingsOpen && !activityOpen ? "page" : undefined} onclick={() => open("albums")}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="4" height="16" rx="1"/><rect x="10" y="4" width="4" height="16" rx="1"/><path d="m17 5 4 14"/></svg>Library
    </button>
    <button type="button" class:active={activityOpen && !settingsOpen} aria-current={activityOpen && !settingsOpen ? "page" : undefined} onclick={openActivity}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12h4l3-7 4 14 3-7h4"/></svg>Activity
    </button>
    <button type="button" class:active={tab === "kept" && !detail && !settingsOpen && !activityOpen} aria-current={tab === "kept" && !detail && !settingsOpen && !activityOpen ? "page" : undefined} onclick={() => open("kept")}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5v11m-4.5-4.5 4.5 4.5 4.5-4.5M4.5 19.5h15"/></svg>Downloads
    </button>
    <button type="button" class:active={settingsOpen} aria-expanded={settingsOpen} onclick={openSettings}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M10 3h4l.7 3 2.2 1.3 2.9-.8 2 3.5-2.2 2.2v2.5l2.2 2.1-2 3.5-2.9-.8-2.2 1.3-.7 3h-4l-.7-3-2.2-1.3-2.9.8-2-3.5 2.2-2.1v-2.5L2.2 10l2-3.5 2.9.8L9.3 6z" transform="translate(1 0) scale(.92)"/></svg>Settings
    </button>
  </nav>
  {#if notice}
    <div id="toast" class="on" role="status" aria-live="polite">
      <span>{notice}</span>
      {#if noticeUndo}<button type="button" class="toast-undo" onclick={() => void undoNotice()}>{notice.startsWith("Undo paused:") ? "Retry" : "Undo"}</button>{/if}
    </div>
  {/if}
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
            <button type="button" onclick={() => { const song = actionSong; actionSong = null; if (song) void download(song); }}>Download for offline</button>
          {/if}
        {/if}
        {#if actionSong.albumId}
          <button type="button" onclick={() => { const id = actionSong?.albumId; actionSong = null; if (id) void openAlbumDetail(id); }}>Open album</button>
        {/if}
        {#if actionSong.artistId}
          <button type="button" onclick={() => { const id = actionSong?.artistId; actionSong = null; if (id) void openArtistDetail(id); }}>Open artist</button>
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

  {#if !settingsOpen}
  {#if activityOpen}
    <div class="activity-list">
      {#if activityError}<p class="hint" role="status">{activityError}</p>{/if}
      {#if activityLoading && !activityLoaded}<p class="hint" role="status">Loading listening activity…</p>
      {:else if activityError && !activityLoaded}<button class="chip small" type="button" onclick={() => void loadActivity()}>Try again</button>
      {:else if communityActivity !== null}<ActivityFeed items={communityActivity} {query} {library} onplay={(song) => player.playSong(song)} onplaylist={openPlaylistDetail} />
      {:else if !activity.length}<p class="hint">No recent listening activity.</p>
      {:else}
        {#each activity.filter((entry) => namedMatch(entry.username, entry.artist, entry.title)) as entry, i (i)}
          <div class="activity-row">
            <button type="button" class="activity-art" aria-label={`Play ${entry.title}`} onclick={() => void player.playSong(entry)}><Cover {library} coverArt={entry.coverArt} label={entry.title} /></button>
            <div class="activity-copy"><b>{entry.title}</b><span>{entry.artist ?? ""}</span><small>{entry.username}{entry.minutesAgo !== undefined ? ` · ${entry.minutesAgo === 0 ? "Just now" : `${entry.minutesAgo} min ago`}` : ""}</small></div>
            {#if entry.albumId}<button type="button" class="header-button" aria-label={`Open ${entry.album ?? "album"}`} onclick={() => void openAlbumDetail(entry.albumId!)}>›</button>{/if}
          </div>
        {/each}
      {/if}
    </div>
  {:else}
  {#if !detail}
    <div class="libbar">
      <nav class="seg" id="libviews" aria-label="Library section">
        <button data-view="playlists" class:on={tab === "playlists"} aria-pressed={tab === "playlists"} onclick={() => open("playlists")} title="Playlists" aria-label="Playlists">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7"
            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h9"/><path d="M4 11h9"/>
            <path d="M4 16h6"/><circle cx="17.5" cy="17" r="2.5"/><path d="M20 17V8.5l-3 .8"/></svg>
        </button>
        <button data-view="artists" class:on={tab === "artists"} aria-pressed={tab === "artists"} onclick={() => open("artists")} title="Artists" aria-label="Artists">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7"
            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.4"/>
            <path d="M4.8 20c.7-3.3 3.6-5.6 7.2-5.6s6.5 2.3 7.2 5.6"/></svg>
        </button>
        <button data-view="albums" class:on={tab === "albums"} aria-pressed={tab === "albums"} onclick={() => open("albums")} title="Albums" aria-label="Albums">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7"
            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.2"/>
            <circle cx="12" cy="12" r="2.2"/></svg>
        </button>
        <button data-view="songs" class:on={tab === "songs"} aria-pressed={tab === "songs"} onclick={() => open("songs")} title="Songs" aria-label="Songs">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7"
            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V6.5l9-2V16"/>
            <circle cx="6.6" cy="18" r="2.4"/><circle cx="15.6" cy="16" r="2.4"/></svg>
        </button>
        <button data-view="favorites" title="Liked" aria-label="Liked" class:on={tab === "favorites"} aria-pressed={tab === "favorites"} onclick={() => open("favorites")}>
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 8.6c0 4.4-8.8 9.8-8.8 9.8S3.2 13 3.2 8.6C3.2 4.5 8.7 3 12 7c3.3-4 8.8-2.5 8.8 1.6z"/></svg>
        </button>
      </nav>
    </div>
  {/if}
  {#if remoteSearching}<p class="search-status" role="status">Searching server…</p>{/if}

  {#if !detail && (tab === "artists" || tab === "playlists")}
    <div class="view-toolbar"><span class="result-count">{tab === "artists" ? filteredArtists.length + " artists" : filteredPlaylists.length + " playlists"}</span><button type="button" class="view-options-button" disabled={library.syncing} onclick={() => void refreshLibrary()}>{library.syncing ? "Refreshing…" : "Refresh"}</button></div>
  {/if}
  {#if !detail && (tab === "albums" || tab === "songs" || tab === "favorites" || tab === "kept")}
    <div class="liblayout">
    <div class="density" id="densityrow" hidden={layout === "list" || (tab !== "albums" && tab !== "songs")}>
      <input type="range" id="songcols" min="2" max={columnsMax()} step="1" bind:value={columns}
        aria-label="Items per row" aria-describedby="dcolsn">
      <output class="dcolsn" id="dcolsn" for="songcols">{columns}</output>
    </div>
    <div class="libtoolright">
        <button type="button" id="compactbtn" title="Compact cards" aria-label="Compact cards"
          aria-pressed={compact} class:on={compact} hidden={layout !== "cards" || (tab !== "albums" && tab !== "songs")} onclick={() => (compact = !compact)}>
          <!-- Two short rows with a small cover: what Compact cards actually draws. The old
               four corner brackets were the fullscreen-exit glyph and said "shrink the window". -->
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8"
            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3.4" y="4.6" width="4.6" height="4.6" rx="1.2"/>
            <path d="M11.2 6.1h9.4"/><path d="M11.2 8.7h6.2"/>
            <rect x="3.4" y="14.8" width="4.6" height="4.6" rx="1.2"/>
            <path d="M11.2 16.3h9.4"/><path d="M11.2 18.9h6.2"/>
          </svg>
        </button>
        <button type="button" id="gridstylebtn" title="Grid style" aria-label="Grid style"
          onclick={cycleGridStyle} aria-pressed={gridStyle !== "std"} class:on={gridStyle !== "std"} hidden={!gridWall}>
          <!-- One glyph per wall shape, so the button shows the wall you are looking at.
               Squares: the plain grid. Honeycomb: pointy-top hexes, as the layout draws them.
               Mosaic: one big tile among small ones. -->
          <svg data-grid="std" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
            stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3.5" y="3.5" width="7.2" height="7.2" rx="1.4"/>
            <rect x="13.3" y="3.5" width="7.2" height="7.2" rx="1.4"/>
            <rect x="3.5" y="13.3" width="7.2" height="7.2" rx="1.4"/>
            <rect x="13.3" y="13.3" width="7.2" height="7.2" rx="1.4"/>
          </svg>
          <svg data-grid="hex" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
            stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 2.4l3.7 2.15v4.3L12 11.1 8.3 8.85v-4.3z"/>
            <path d="M7.9 9.9l3.7 2.15v4.3l-3.7 2.15-3.7-2.15v-4.3z"/>
            <path d="M16.1 9.9l3.7 2.15v4.3l-3.7 2.15-3.7-2.15v-4.3z"/>
          </svg>
          <svg data-grid="mosaic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
            stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3.5" y="3.5" width="9" height="17" rx="1.4"/>
            <rect x="15.2" y="3.5" width="5.3" height="7.2" rx="1.2"/>
            <rect x="15.2" y="13.3" width="5.3" height="7.2" rx="1.2"/>
          </svg>
        </button>
    <button type="button" id="filterbtn" class="chip small" aria-expanded={filtersOpen} class:on={filtersOpen} aria-controls="libfilters"
      title="Filters" aria-label="Filters" onclick={() => (filtersOpen = !filtersOpen)}>
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9"
        stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16l-6.4 7.6V19l-3.2-1.8v-4.6z"/></svg>
    </button>
    </div>
      <nav class="seg icons" id="layoutseg" aria-label="Layout" hidden={tab !== "albums" && tab !== "songs"}>
        <button data-layout="cards" class:on={layout === "cards"} aria-pressed={layout === "cards"} onclick={() => (layout = "cards")} title="Cards" aria-label="Cards">
          <!-- A card, not a square: one wide tile with a caption line under it reads as "cards"
               at 16 px, where four 8x7 rectangles against four 7x7 squares did not. The app's
               own button carries the same glyph. -->
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"
            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.2" y="4" width="17.6" height="11" rx="2"/>
            <path d="M6.4 18.4h11.2"/></svg>
        </button>
        <button data-layout="grid" class:on={layout === "grid"} aria-pressed={layout === "grid"} onclick={() => (layout = "grid")} title="Covers only" aria-label="Covers only">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"
            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="3.5" width="7" height="7" rx="1.4"/>
            <rect x="13.5" y="3.5" width="7" height="7" rx="1.4"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.4"/>
            <rect x="13.5" y="13.5" width="7" height="7" rx="1.4"/></svg>
        </button>
        <button data-layout="list" class:on={layout === "list"} aria-pressed={layout === "list"} onclick={() => (layout = "list")} title="List" aria-label="List">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8"
            stroke-linecap="round" aria-hidden="true"><path d="M4 6.5h16"/><path d="M4 12h16"/><path d="M4 17.5h16"/></svg>
        </button>
      </nav>
    </div>
    <div class="libfilters" id="libfilters">
      <select id="libsort" aria-label="Sort" title="Sort" value={libSort} onchange={(event) => setLibSort(event.currentTarget.value as LibSort)}>
        {#each SORT_ORDER as key (key)}<option value={key}>{SORT_LABELS[key]}</option>{/each}
      </select>
      <button type="button" id="libsortdir" class="chip small" class:on={dir === "desc"} aria-pressed={dir === "desc"} title="Reverse the order" aria-label="Reverse the order" onclick={() => (dir = dir === "asc" ? "desc" : "asc")}>
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20V5"/><path d="m6.5 11 5.5-6 5.5 6"/></svg>
      </button>
      <button type="button" class="chip small" disabled={library.syncing} onclick={() => void refreshLibrary()}>{library.syncing ? "Refreshing…" : "Refresh"}</button>
    </div>
  {/if}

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
  {#if library.loadingDetail}<p class="hint" role="status">Opening…</p>{/if}
  {#if library.error}
    <p class="hint" role="status">{library.error}</p>
    <button type="button" class="chip small" onclick={retry}>Try again</button>
  {/if}

  {#if library.detailFromDevice}
    <p class="hint" role="status">From this device — the server did not answer, so this is the copy that was already here.</p>
  {/if}

  {#if detail}
    {#if library.album}
      {@const album = library.album}
      <div class="hero" use:observeHero>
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
            <button type="button" class="ghost" onclick={() => void shuffleContext()}>Shuffle</button>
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
          onsort={setSort}
          onplay={(index) => playRow(sortSongs(shown, sort, dir), index)}
          onqueue={(index) => {const song = sortSongs(shown, sort, dir)[index]; if (song) queue(song);}}
          onstar={(song) => void library.toggleStar("song", song.id)}
          ondownload={(song) => download(song)}
        />
      </div>
    {:else if library.artist}
      {@const artist = library.artist}
      <div class="hero" use:observeHero>
        <div class="hart round"><Cover {library} coverArt={artist.coverArt} label={artist.name} /></div>
        <div class="hmeta">
          <div class="kicker">Artist</div>
          <h3>{artist.name}</h3>
          <div class="hsub">{artistAlbums(artist).length} albums</div>
          <div class="hacts">
            <button type="button" class="runplay" onclick={() => void playArtist(artist)}>{@html SVG.play(14)} Play</button>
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
            onplay={() => void playAlbum(album)}
            onqueue={() => void playAlbum(album, true)}
            onstar={() => void library.toggleStar("album", album.id)}
            ondownload={() => keepAlbum(album)}
          />
        {/each}
      </div>
    {:else if library.playlist}
      {@const playlist = library.playlist}
      <div class="hero" use:observeHero>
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
          onaction={(song, index, opener) => menuFor(song, (playlist.entry ?? []).indexOf(shown[index] ?? song), opener)}
          onsort={setSort}
          onplay={(index) => playRow(sortSongs(shown, sort, dir), index)}
          onqueue={(index) => {const song = sortSongs(shown, sort, dir)[index]; if (song) queue(song);}}
          onstar={(song) => void library.toggleStar("song", song.id)}
          ondownload={(song) => download(song)}
          onremove={playlistMutationBusy ? undefined : (index) => {
            const song = sortSongs(shown, sort, dir)[index];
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
              <Cover {library} coverArt={album.coverArt} label={album.name} />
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
              <button type="button" class="cover-download" title={allKept(album.song ?? []) ? "Available offline" : keepLabel(album.song)} aria-label={`${allKept(album.song ?? []) ? "Available offline" : "Download for offline"}: ${album.name}`} disabled={allKept(album.song ?? []) || keepingAny(album.song)} onclick={() => keepAlbum(album)}>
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
              onplay={() => void playAlbum(album)}
              onqueue={() => void playAlbum(album, true)}
              onstar={() => void library.toggleStar("album", album.id)}
              ondownload={() => keepAlbum(album)}
            />
          {/if}
        {/each}
      </div>
    {/if}
    {#if searching && !orderedAlbums.length && !remoteSearching}<p class="hint">No albums match your search.</p>{/if}
    {#if library.loadingAlbums}
      <p class="hint">Loading…</p>
    {:else if !library.albumsDone && !searching}
      <button type="button" class="chip small" onclick={() => void library.loadAlbums()}>Show more</button>
    {/if}
  {:else if tab === "songs" || tab === "favorites"}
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
            card={true}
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
  {:else if tab === "artists"}
    {#if searching && !filteredArtists.length && !remoteSearching}<p class="hint">No artists match your search.</p>{/if}
    <div class="songgrid">
      {#each filteredArtists as artist (artist.id)}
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
    {#if searching && !filteredPlaylists.length}<p class="hint">No playlists match your search.</p>{/if}
    <div class="songtable">
      {#each filteredPlaylists as playlist (playlist.id)}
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
  {/if}
  {/if}

</section>

<style>
  .player-shell {
    width: 100%;
    max-width: 1000px;
    margin: 0 auto;
    padding: 0 16px 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .library-header {
    position: sticky;
    top: 0;
    z-index: 24;
    display: grid;
    gap: 12px;
    padding: calc(env(safe-area-inset-top, 0px) + 8px) 0 8px;
    background: var(--bg);
    box-shadow: 16px 0 var(--bg), -16px 0 var(--bg);
  }

  .library-heading { display: flex; align-items: center; gap: 8px; }
  .header-history { display: flex; gap: 4px; flex: none; }
  .heading-text { flex: 1; min-width: 0; }
  .heading-text h1 {
    margin: 0;
    font-size: 32px;
    font-weight: 750;
    line-height: 1.12;
    letter-spacing: -1.1px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .header-button {
    border: 0;
    background: var(--panel);
    color: var(--text);
    border-radius: 50%;
    width: 44px; height: 44px;
    flex: 0 0 44px;
    display: grid; place-items: center;
    font-size: 30px; line-height: 1;
  }
  .context-search {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 46px;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 0 12px;
    color: var(--dim);
  }
  .context-search:focus-within { border-color: var(--accent); }
  .context-search input {
    margin: 0;
    flex: 1; min-width: 0; width: 100%;
    border: 0; background: none; outline: 0;
    font: inherit; font-size: 16px; color: var(--text);
    padding: 10px 0;
  }
  .context-search input::-webkit-search-cancel-button { display: none; }
  .context-search button { border: 0; background: none; color: var(--dim); font-size: 22px; min-width: 32px; min-height: 40px; }
  .context-search .search-focus { display: grid; place-items: center; padding: 0; min-width: 19px; min-height: 40px; }
  .detail-heading .heading-text h1 { font-size: 21px; letter-spacing: -.35px; }
  .view-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .view-options-button {
    display: inline-flex; align-items: center; gap: 6px; min-height: 44px; padding: 0 8px;
    border: 0; background: transparent; color: var(--dim); font: inherit; font-size: 13px; font-weight: 600;
  }
  .result-count { color: var(--dim); font-size: 13px; }
  .player-shell :global(.songgrid:has(.album-card)) { gap: 20px 14px; }
  :global(html[data-density="cozy"]) .player-shell :global(.songgrid:has(.album-card)) { gap: 10px; }
  @media (max-width: 760px) {
    .player-shell :global(.hero) { display: flex; flex-direction: column; align-items: center; gap: 18px; padding: 10px 0 16px; }
    .player-shell :global(.hero .hart) { width: min(56vw, 240px); height: auto; aspect-ratio: 1; border-radius: var(--card-radius, 12px); }
    .player-shell :global(.hero .hmeta) { text-align: center; width: 100%; flex: none; }
    .player-shell :global(.hero .kicker) { display: none; }
    .player-shell :global(.hero h3) { margin: 0; font-size: 26px; }
    .player-shell :global(.hero .hacts), .player-shell :global(.hero .hedit) { justify-content: center; }
  }
  .activity-list { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0; min-width: 0; }
  .activity-row { display: flex; align-items: center; gap: 12px; border-bottom: 1px solid var(--line); padding: 12px 0; }
  .activity-art { width: 58px; flex: 0 0 58px; padding: 0; border: 0; background: transparent; }
  .activity-copy { flex: 1; min-width: 0; display: grid; gap: 2px; }
  .activity-copy b, .activity-copy span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .activity-copy span, .activity-copy small { color: var(--dim); }
  .search-status { color: var(--dim); font-size: 12px; margin: 0; }
  .player-destinations {
    display: flex; justify-content: space-evenly;
    position: fixed; inset: auto 0 0; z-index: 80;
    height: calc(var(--nav-h) + var(--safe-b, 0px));
    padding: 3px 8px var(--safe-b, 0px);
    border-top: 1px solid var(--line); background: var(--bg);
  }
  .player-destinations button {
    display: flex; flex: 1; min-width: 0;
    flex-direction: column; align-items: center; justify-content: center; gap: 3px;
    border: 0; background: none; color: var(--dim);
    font: inherit; font-size: 11px; font-weight: 600;
  }
  .player-destinations svg { width: 24px; height: 24px; flex: 0 0 24px; }
  .player-destinations .active { color: var(--accent-text, var(--accent)); }
  .header-button:active, .player-destinations button:active { opacity: .65; }
  :global(body.fullplayer) .player-destinations { visibility: hidden; }
  @media (min-width: 761px) and (hover:hover) {
    .player-destinations { position: static; height: 48px; order: -1; padding: 0; border: 0; }
    .player-destinations button { flex-direction: row; gap: 8px; font-size: 14px; }
  }

  .kept-note {
    color: var(--accent-text, var(--accent));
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

  .albumrow .thumb :global(.acover) { width: 100%; height: 100%; border-radius: inherit; }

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

  #playlist-recovery {
    position: static;
    transform: none;
    width: 100%;
  }
  .playlist-recovery-row {
    background: var(--panel2);
    box-shadow: none;
  }
  #toast {
    background: var(--panel2); color: var(--text); max-width: calc(100vw - 32px);
    bottom: calc(var(--nav-h, 0px) + var(--safe-b, 0px) + 14px);
    box-shadow: 0 8px 28px #0003;
  }
  :global(body.hasplayer) #toast { bottom: calc(var(--nav-h, 0px) + var(--safe-b, 0px) + 124px); }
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
  :global(html[data-gridstyle="hex"] .player-shell .cover-tile) {
    width: calc(100% / (var(--hex-cols, 2) + .5));
    flex: 0 0 auto;
    margin-bottom: calc(-100% * .288675 / (var(--hex-cols, 2) + .5));
  }
  :global(html[data-gridstyle="hex"] .player-shell .cover-tile.hex-shift) { transform: translateX(50%); }
  :global(html[data-gridstyle="hex"] .player-shell .cover-tile .covercell) {
    width: 100%; margin: 0; transform: none;
  }
  :global(html[data-gridstyle="hex"] .player-shell .cover-tile .cover-download) { top: 28%; right: 6px; }
  :global(html[data-gridstyle="hex"] .player-shell .cover-tile .covername) {
    bottom: 21%; left: 12%; right: 12%; padding: 4px 5px; border-radius: 6px;
    text-align: center; background: #101014a6;
  }
  :global(html[data-gridstyle="mosaic"] .player-shell .cover-tile .covercell) { grid-row: auto; grid-column: auto; }
  :global(html[data-gridstyle="mosaic"] .player-shell .cover-tile:not(:nth-child(7n+1)) .coverart) { aspect-ratio: 1; }
  :global(html[data-gridstyle="mosaic"] .player-shell .cover-tile:nth-child(7n+1)) { grid-row: span 2; }
  :global(html[data-gridstyle="mosaic"] .player-shell .cover-tile:nth-child(7n+1) .coverart) { aspect-ratio: .5; }
  @media (min-width: 761px) {
    :global(html[data-gridstyle="mosaic"] .player-shell .cover-tile:nth-child(7n+1)) { grid-row: auto; grid-column: span 2; }
    :global(html[data-gridstyle="mosaic"] .player-shell .cover-tile:nth-child(7n+1) .coverart) { aspect-ratio: 2.06; }
  }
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

</style>
