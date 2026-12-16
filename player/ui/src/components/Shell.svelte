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
  }

  let { library, player, keep, onsignout, ononline, onrename, serverLabel, appearance, who, name, released, offline = false }: Props = $props();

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
  const shuffleTitle = $derived(
    library.playlist ? `Shuffle ${library.playlist.name}`
      : library.album ? `Shuffle ${library.album.name}`
      : "Shuffle your library",
  );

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
    tab === "playlists" ? "Playlists" : tab === "kept" ? "Kept" : "Favourites",
  );

  const songs = $derived.by(() => {
    if (library.album) return library.album.song ?? [];
    if (library.playlist) return library.playlist.entry ?? [];
    if (tab === "favorites") return library.starred.songs;
    if (tab === "songs") return library.songs;
    if (searching && query.trim()) return library.results.songs;
    return [];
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
  const gridWall = $derived(!detail && tab === "albums" && layout === "grid");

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

  /* Shuffle the open collection when there is one; otherwise use the current library/offline
     pool. The header and the playlist's own Shuffle button share this path, so a playlist
     detail always replaces the queue with that playlist's shuffled order. */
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
        say(local ? "No songs kept for offline shuffle yet." : library.error || "No songs to shuffle yet.");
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
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;

  function say(message: string): void {
    notice = message;
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      notice = "";
      noticeTimer = null;
    }, 2600);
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
    return allKept(list) ? "Downloaded" : "Download for offline";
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
    const name = renameTo.trim();
    if (!name || name === library.playlist?.name) {
      renaming = false;
      return;
    }
    if (await library.editPlaylist({ name })) renaming = false;
  }

  async function addPlaying(): Promise<void> {
    const song = player.track;
    if (song) await library.editPlaylist({ add: song.id });
  }

  async function removeAt(index: number): Promise<void> {
    await library.editPlaylist({ removeIndex: index });
  }

  /* The server removes by position in its own list, and this table may be sorted differently, so
     the row's song is what is asked for and the position is looked up in the server's order. */
  async function removeSong(song: Song): Promise<void> {
    const entry = library.playlist?.entry ?? [];
    const index = entry.findIndex((row) => row.id === song.id);
    if (index >= 0) await removeAt(index);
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

  const shown = $derived.by(() => {
    const needle = searching ? query : "";
    if (!needle) return songs;
    return songs.filter((song) => matches(song, needle));
  });

  // The wall and the album list are drawn from the server's own order, so a sort has to be
  // applied here. Song lists sort themselves (`SongTable`), and nothing else does.
  const orderedAlbums = $derived(sortAlbums(library.albums, sort, dir));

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

  function albumArt(album: Album): string { return library.covers[album.coverArt ?? ""] ?? ""; }

  function artistAlbums(artist: Artist): Album[] {
    return artist.album ?? [];
  }
</script>

<section id="view-library" class="player-shell" class:detail-open={Boolean(detail)}>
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
          onclick={() => (settingsOpen = true)}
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
      <button type="button" class="tab" class:on={tab === "albums"} aria-current={tab === "albums" ? "page" : undefined} onclick={() => open("albums")}>Albums</button>
      <button type="button" class="tab" class:on={tab === "songs"} aria-current={tab === "songs" ? "page" : undefined} onclick={() => open("songs")}>Songs</button>
      <button type="button" class="tab" class:on={tab === "playlists"} aria-current={tab === "playlists" ? "page" : undefined} onclick={() => open("playlists")}>Playlists</button>
      <button type="button" class="tab" class:on={tab === "kept"} aria-current={tab === "kept" ? "page" : undefined} onclick={() => open("kept")}>Downloads</button>
      <button type="button" class="tab" onclick={() => (settingsOpen = true)}>Settings</button>
    </div>
  </nav>
  <div id="toast" class:on={!!notice} role="status" aria-live="polite">{notice}</div>

  {#if offline}
    <p class="hint" role="status">No connection. Showing what this device has — kept songs still play.</p>
  {/if}
  {#if keep.error}<p class="hint" role="status">{keep.error}</p>{/if}

  <div class="libbar">
    <nav class="seg" id="libviews" aria-label="Library section">
      <button type="button" data-view="playlists" class:on={tab === "playlists"} title="Playlists" aria-label="Playlists" onclick={() => open("playlists")}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h9"/><path d="M4 11h9"/><path d="M4 16h6"/><circle cx="17.5" cy="17" r="2.5"/><path d="M20 17V8.5l-3 .8"/></svg>
      </button>
      <button type="button" data-view="artists" class:on={tab === "artists"} title="Artists" aria-label="Artists" onclick={() => open("artists")}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.4"/><path d="M4.8 20c.7-3.3 3.6-5.6 7.2-5.6s6.5 2.3 7.2 5.6"/></svg>
      </button>
      <button type="button" data-view="albums" class:on={tab === "albums"} title="Albums" aria-label="Albums" onclick={() => open("albums")}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.2"/><circle cx="12" cy="12" r="2.2"/></svg>
      </button>
      <button type="button" data-view="songs" class:on={tab === "songs"} title="Songs" aria-label="Songs" onclick={() => open("songs")}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V6.5l9-2V16"/><circle cx="6.6" cy="18" r="2.4"/><circle cx="15.6" cy="16" r="2.4"/></svg>
      </button>
      <button type="button" data-view="favorites" class:on={tab === "favorites"} title="Favourites" aria-label="Favourites" onclick={() => open("favorites")}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.6 9.7l5.8-.8z"/></svg>
      </button>
      <!-- The kept copies are a place a person goes, not a setting. -->
      <button type="button" data-view="kept" class:on={tab === "kept"} title="Kept" aria-label="Kept" onclick={() => open("kept")}>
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
    <nav class="seg icons" id="layoutseg" aria-label="Layout">
        <button type="button" data-layout="cards" class:on={layout === "cards"} title="Cards" aria-label="Cards" onclick={() => (layout = "cards")}>
          <!-- A card, not a square: one wide tile with a caption line under it reads as "cards"
               at 16 px, where four rectangles of 8x7 against four of 7x7 did not (they were the
               same picture at that size). The host's own button below carries the same glyph. -->
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.2" y="4" width="17.6" height="11" rx="2"/><path d="M6.4 18.4h11.2"/></svg>
        </button>
        <button type="button" data-layout="grid" class:on={layout === "grid"} title="Covers only" aria-label="Covers only" onclick={() => (layout = "grid")}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="3.5" width="7" height="7" rx="1.4"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.4"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.4"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.4"/></svg>
        </button>
        <button type="button" data-layout="list" class:on={layout === "list"} title="List" aria-label="List" onclick={() => (layout = "list")}>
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
            {#if keptIn(album)}· <span class="kept-note">{keptIn(album)} kept</span>{/if}
          </div>
          <div class="hacts">
            <button type="button" class="runplay" onclick={() => play(album.song ?? [], 0)}>{@html SVG.play(14)} Play</button>
            <button type="button" class="ghost" onclick={() => play(shuffled(album.song ?? []), 0)}>Shuffle</button>
            <button type="button" class="ghost" disabled={!album.song?.length || keepingAny(album.song) || allKept(album.song)}
              onclick={() => keepAlbum(album)}>{keepLabel(album.song)}</button>
            <button
              type="button"
              class="ghost {album.starred ? "on" : ""}"
              onclick={() => void library.toggleStar("album", album.id)}>{album.starred ? "Starred" : "Star"}</button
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
            onopen={() => void library.openAlbum(album.id)}
            onplay={() => void library.openAlbum(album.id).then((full) => full?.song && play(full.song, 0))}
            onqueue={() => void library.openAlbum(album.id).then((full) => full?.song?.[0] && queue(full.song[0]))}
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
            {#if keep.ready}<button
              type="button"
              class="ghost"
              disabled={!playlist.entry?.length || keepingAny(playlist.entry) || allKept(playlist.entry)}
              onclick={() => keepSongs(playlist.entry ?? [])}>{keepLabel(playlist.entry)}</button>{/if}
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
                <button type="submit" disabled={!renameTo.trim()}>Save</button>
                <button type="button" onclick={() => (renaming = false)}>Cancel</button>
              </form>
            {:else}
              <button type="button" class="ghost" onclick={startRename}>Rename</button>
            {/if}
            <button
              type="button"
              class="ghost"
              disabled={!player.track}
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
          onsort={setSort}
          onplay={(index) => playRow(sortSongs(playlist.entry ?? [], sort, dir), index)}
          onqueue={(index) => {const song = sortSongs(playlist.entry ?? [], sort, dir)[index]; if (song) queue(song);}}
          onstar={(song) => void library.toggleStar("song", song.id)}
          ondownload={(song) => download(song)}
          onremove={(index) => {
            const song = sortSongs(playlist.entry ?? [], sort, dir)[index];
            if (song) void removeSong(song);
          }}
        />
      </div>
    {/if}
  {:else if tab === "albums"}
    {#if layout === "list"}
      <div class="songtable">
        {#each orderedAlbums as album (album.id)}
          <button type="button" class="songrow albumrow" onclick={() => void library.openAlbum(album.id)}>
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
      <div class={layout === "grid" ? "covergrid" : "songgrid"} data-style={gridStyle}>
        {#each orderedAlbums as album (album.id)}
          {#if layout === "grid"}
            <button
              type="button"
              class="covercell"
              data-id={album.id}
              title={album.name}
              aria-label={`${album.name} — open`}
              onclick={() => void library.openAlbum(album.id)}
            >
              {#if albumArt(album)}<img class="coverart" src={albumArt(album)} alt="" loading="lazy" />{/if}
              <span class="covername"><b>{album.name}</b></span>
            </button>
          {:else}
            <AlbumCard
              {library}
              {album}

              starred={Boolean(album.starred)}
              onopen={() => void library.openAlbum(album.id)}
              onplay={() => void library.openAlbum(album.id).then((full) => full?.song && play(full.song, 0))}
              onqueue={() => void library.openAlbum(album.id).then((full) => full?.song?.[0] && queue(full.song[0]))}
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
        empty={searching ? "No songs match that." : tab === "favorites" ? "Nothing is starred on this server yet." : "No songs here."}
        onsort={setSort}
        onplay={(index) => playRow(sortSongs(shown, sort, dir), index)}
        onqueue={(index) => {const song = sortSongs(shown, sort, dir)[index]; if (song) queue(song);}}
        onstar={(song) => void library.toggleStar("song", song.id)}
        ondownload={(song) => download(song)}
      />
    </div>
    {#if searching && library.results.albums.length}
      <h3 class="kicker">Albums</h3>
      <div class="songgrid">
        {#each library.results.albums as album (album.id)}
          <AlbumCard
            {library}
            {album}

            onopen={() => void library.openAlbum(album.id)}
            onplay={() => void library.openAlbum(album.id).then((full) => full?.song && play(full.song, 0))}
            onqueue={() => void library.openAlbum(album.id).then((full) => full?.song?.[0] && queue(full.song[0]))}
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
          <button type="button" class="songcard acard" onclick={() => void library.openArtist(artist.id)}>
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
        <button type="button" class="songcard acard" onclick={() => void library.openArtist(artist.id)}>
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
        <div class="songrow albumrow">
          <div class="idx"></div>
          <div class="thumb"></div>
          <button type="button" class="st playlist-open" onclick={() => void library.openPlaylist(playlist.id)}><span class="sttext"><b>{playlist.name}</b></span></button>
          <div class="sartist">Playlist</div>
          <div class="salbum">{playlist.songCount ?? 0} songs</div>
          <div class="votes"></div>
          <div class="sdur"></div>
          <span class="playlist-actions">{#if keep.ready}<button type="button" class="sdl"
            disabled={downloadingCollections.includes(`playlist:${playlist.id}`)}
            aria-busy={downloadingCollections.includes(`playlist:${playlist.id}`)}
            title="Download playlist for offline" aria-label={`Download ${playlist.name} for offline`}
            onclick={() => void downloadCollection("playlist", playlist.id)}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/></svg>
          </button>{/if}</span>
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
          currentId={player.track?.id ?? null}
          playing={player.playing}
          {sort}
          {dir}
          canStar={false}
          empty="No songs are kept on this device."
          onsort={setSort}
          onplay={(index) => playRow(sortSongs(keptSongs, sort, dir), index)}
          onqueue={(index) => {const song = sortSongs(keptSongs, sort, dir)[index]; if (song) queue(song);}}
          onstar={() => {}}
          ondownload={(song) => void keep.forget(song.id)}
          onremove={(index) => {
            const song = sortSongs(keptSongs, sort, dir)[index];
            if (song) void keep.forget(song.id);
          }}
        />
      </div>
    {:else}
      <p class="hint">
        No songs are kept on this device yet. Open an album or a playlist and choose
        “Keep for offline”.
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
    padding: 8px 14px 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .kept-note {
    color: var(--accent);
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

  .covercell img.coverart {
    width: 100%;
    height: 100%;
    object-fit: cover;
    border-radius: inherit;
    display: block;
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

  @media (max-width: 700px) {
    .player-shell {
      padding: 6px 10px 0;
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
