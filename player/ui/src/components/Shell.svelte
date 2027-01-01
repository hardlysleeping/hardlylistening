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
  import { ordered, type MenuOrder, type EditorOptions } from "../../../../web/js/menu-order.js";
  import type { SubsonicClient } from "../lib/subsonic/client";
  import { avoidSideDock } from "../lib/ui/side-dock";
  import { onDestroy, tick, untrack } from "svelte";
  import type { Library } from "../lib/library/store.svelte";
  import type { PlayerStore } from "../lib/player/store.svelte";
  import type { KeepStore } from "../lib/keep/store.svelte";
  import type { WidgetStore } from "../lib/widgets/store.svelte";
  import StorageProgress from "./StorageProgress.svelte";
  import type { Appearance } from "../lib/app/appearance.svelte";
  import Settings from "./Settings.svelte";
  import SphereView from "./SphereView.svelte";
  import ExpandingSearch from "./player/ExpandingSearch.svelte";
  import PageBackground from "./PageBackground.svelte";
  import type { Album, Artist, ListeningActivity, Song } from "../lib/subsonic";
  import { matches, sortAlbums, sortSongs, type AlbumSortKey, type SongSortKey, type SortDir } from "../lib/library/sort";
  import { SVG } from "../lib/ui/icons";
  import ActivityFeed from "./ActivityFeed.svelte";
  import Concerts from "./Concerts.svelte";
  import IncognitoToggle from "./IncognitoToggle.svelte";
  import PinsPanel from "./PinsPanel.svelte";
  import SocialControl from "./SocialControl.svelte";
  import { socialPreferences } from "../lib/app/socialPrefs.svelte";
  import { albumTarget, isPlaylistDiscussionTarget, isPlaylistPinTarget } from "../lib/hardly/albumTarget";
  import type { PinKind } from "../lib/hardly/pins";
  import type { SocialItem } from "../lib/hardly/social";
  import { shareSongToActivity } from "../lib/hardly/shareUi";
  import type { HistoryAvailability, PlayHistory } from "../lib/hardly/history";
  import {
    filterUnheard,
    RULE_LABELS,
    ruleEmptyMessage,
    ruleSuccessMessage,
    SHUFFLE_RULE_IDS,
    type ShuffleRule,
  } from "../lib/hardly/shuffleRules";
  import Cover from "./Cover.svelte";
  import LocalLibrary from "./LocalLibrary.svelte";
  import type { LocalLibraryStore } from "../lib/local/store.svelte";
  import AlbumCard from "./library/AlbumCard.svelte";
  import { collectionHold } from "./library/collectionHold";
  import PlaylistCollection from "./library/PlaylistCollection.svelte";
  import SongTable from "./library/SongTable.svelte";
  import SongRow from "./library/SongRow.svelte";
  import { canBack, isShowing, record, rootHistory, type DetailEntry, type NavHistory } from "../lib/app/navstack";

  interface Props {
    library: Library;
    player: PlayerStore;
    keep: KeepStore;
    /** Home-screen widget settings; present only where the native widget command exists. */
    widgets?: WidgetStore;
    onsignout: () => void;
    /** A successful remote library request means a startup offline flag is stale. */
    ononline?: () => void;
    /** What this device should be called. Local only; see `AccountRecord.name`. */
    onrename: (name: string) => void;
    serverLabel: string;
    appearance: Appearance;
    backgroundActive?: boolean;
    /** Keep the page effect mounted but static while a player surface covers it. */
    backgroundAnimate?: boolean;
    who: string;
    /** The saved display name exactly, or empty; the settings field edits this. */
    name: string;
    released: string;
    /** No server this launch: the library on screen is what this device remembers. */
    offline?: boolean;
    /** Close the queue sheet when another destination is chosen. */
    onclosequeue?: () => void;
    /** The on-device library; absent or unavailable hides its entry points. */
    local?: LocalLibraryStore;
    /** No server account: the local destination and appearance settings only. */
    standalone?: boolean;
    /** The connected server advertises `hardlyImport`, so local files may be uploaded. */
    canUpload?: boolean;
    /** The active account id, used to bind an upload. */
    accountId?: string;
    menuServer?: SubsonicClient | null;
    /** Standalone: return to the sign-in screen and clear the remembered mode. */
    onconnect?: () => void;
  }

  let { library, player, keep, widgets, onsignout, ononline, onrename, serverLabel, appearance, backgroundActive = true, backgroundAnimate = true, who, name, released, offline = false, onclosequeue, local, standalone = false, canUpload = false, accountId = "", menuServer = null, onconnect }: Props = $props();

  let settingsOpen = $state(false);
  let sphereOpen = $state(false);
  let activityOpen = $state(false);
  let localOpen = $state(false);
  let navEl = $state<HTMLElement>();
  let navThumb = $state({ x: 0, w: 0, ready: false });
  let viewsEl = $state<HTMLElement>();
  let viewsThumb = $state({ x: 0, w: 0, ready: false });
  let layoutEl = $state<HTMLElement>();
  let layoutThumb = $state({ x: 0, w: 0, ready: false });
  let navMini = $state(false);

  function measureSegment(el: HTMLElement | undefined, current: { x: number; w: number; ready: boolean }): { x: number; w: number; ready: boolean } {
    if (!el) return { x: 0, w: 0, ready: false };
    const active = el.querySelector<HTMLElement>("button.on");
    if (!active) return { x: 0, w: 0, ready: false };
    const base = el.getBoundingClientRect();
    const rect = active.getBoundingClientRect();
    if (!rect.width) return { x: 0, w: 0, ready: false };
    const next = { x: rect.left - base.left, w: rect.width, ready: true };
    return next.x === current.x && next.w === current.w && next.ready === current.ready ? current : next;
  }

  $effect(() => {
    void viewsEl; void tab; void ordered(menuGroups.library, menuSession.orders.library);
    void tick().then(() => untrack(() => { viewsThumb = measureSegment(viewsEl, viewsThumb); }));
    if (!viewsEl) return;
    const observer = new ResizeObserver(() => { viewsThumb = measureSegment(viewsEl, viewsThumb); });
    observer.observe(viewsEl);
    return () => observer.disconnect();
  });

  $effect(() => {
    void layoutEl; void layout; void menuGroups.layout; void menuSession.orders.layout;
    void tick().then(() => untrack(() => { layoutThumb = measureSegment(layoutEl, layoutThumb); }));
    if (!layoutEl) return;
    const observer = new ResizeObserver(() => { layoutThumb = measureSegment(layoutEl, layoutThumb); });
    observer.observe(layoutEl);
    return () => observer.disconnect();
  });

  // The bottom nav's glass segment thumb slides/snaps to the active destination.
  function measureNavThumb(): void {
    if (!navEl) return;
    const active = navEl.querySelector<HTMLElement>("button.active");
    if (!active) { navThumb = { x: 0, w: 0, ready: false }; return; }
    const base = navEl.getBoundingClientRect();
    const rect = active.getBoundingClientRect();
    if (!rect.width) { navThumb = { x: 0, w: 0, ready: false }; return; }
    navThumb = { x: rect.left - base.left, w: rect.width, ready: true };
  }

  $effect(() => {
    void navEl; void settingsOpen; void sphereOpen; void activityOpen; void viewLocal;
    void libraryDestination; void tab; void detail; void menuSession.orders; void standalone;
    void tick().then(() => untrack(measureNavThumb));
    if (!navEl) return;
    const observer = new ResizeObserver(() => measureNavThumb());
    observer.observe(navEl);
    window.addEventListener("resize", measureNavThumb);
    return () => { observer.disconnect(); window.removeEventListener("resize", measureNavThumb); };
  });

  // Scrolling minimizes the bottom menu; stopping brings it back.
  $effect(() => {
    const root = document.documentElement;
    root.dataset.navMinimized = navMini ? "on" : "off";
    return () => { delete root.dataset.navMinimized; };
  });

  $effect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = window.scrollY;
    const onScroll = () => {
      if (settingsOpen || sphereOpen || searchOpen || document.body.classList.contains("fullplayer")) return;
      const y = window.scrollY;
      if (Math.abs(y - last) > 3) {
        last = y;
        navMini = true;
      }
      clearTimeout(timer);
      timer = setTimeout(() => { navMini = false; }, 480);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => { window.removeEventListener("scroll", onScroll); clearTimeout(timer); };
  });
  let pinsOpen = $state(false);
  const pinsEnabled = $derived(library.pinsSupported && socialPreferences.enabled);
  const hasLocal = $derived(Boolean(local?.available));
  const viewLocal = $derived(Boolean(standalone) || localOpen);

  const menuGroups = $derived({
    main: ["library", ...(hasLocal ? ["local"] : []), ...(socialPreferences.enabled ? ["activity"] : []), "kept", "settings"],
    library: ["playlists", "artists", "albums", "songs", "favorites"],
    tools: [...(pinsEnabled ? ["pins"] : []), "shuffle"],
    layout: ["cards", "grid", "list"],
  });
  const menuSession = $derived.by(() => {
    const server = menuServer;
    const key = "hl.player.menus.v1." + accountId;
    let orders = $state<MenuOrder>({});
    let revision = 0;
    try { orders = JSON.parse(localStorage.getItem(key) || "{}") || {}; } catch { /* device storage unavailable */ }
    function commit(next: MenuOrder) {
      orders = next;
      try { localStorage.setItem(key, JSON.stringify(next)); } catch { if (!server) throw new Error("Menu storage unavailable"); }
    }
    return {
      get orders() { return orders; },
      async refresh() {
        if (!server) return;
        const request = ++revision;
        try {
          const next = await server.menuOrder();
          if (request === revision) commit(next);
        } catch { /* The last order stays usable when offline. */ }
      },
      async save(group: string, items: string[]) {
        revision++;
        const next = server ? await server.menuOrder(group, items) : { ...orders, [group]: items };
        revision++;
        commit(next);
      },
    };
  });
  $effect(() => {
    const session = menuSession;
    const refresh = () => { if (!document.hidden) void session.refresh(); };
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  });
  const menus = $derived.by((): EditorOptions => {
    const session = menuSession;
    const orders = session.orders;
    return {
      groups: menuGroups,
      note: menuServer ? "Saved to your account. Shared items follow you across devices." : "Saved on this device for this account.",
      read: () => orders,
      save: session.save,
    };
  });

  function isPinned(kind: PinKind, target: string): boolean {
    return library.pins.some((pin) => pin.kind === kind && pin.target === target);
  }

  function togglePin(kind: PinKind, target: string, enabled: boolean): void {
    void library.togglePin(kind, target, enabled).catch(() => {});
  }

  function togglePins(): void {
    if (!pinsEnabled) {
      pinsOpen = false;
      return;
    }
    pinsOpen = !pinsOpen;
    if (pinsOpen) {
      window.scrollTo(0, 0);
      void library.refreshPins();
    }
  }

  $effect(() => {
    if (socialPreferences.enabled) return;
    if (pinsOpen) pinsOpen = false;
    if (activityOpen) {
      activityOpen = false;
      library.closeDetail();
      window.scrollTo(0, 0);
    }
  });
  let activity = $state<ListeningActivity[]>([]);
  let communityActivity = $state<SocialItem[] | null>(null);
  let activityLoading = $state(false);
  let activityError = $state("");
  let activityLoaded = $state(false);
  let activitySection = $state<"activity" | "concerts">("activity");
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
    if (!activityOpen || settingsOpen || activitySection !== "activity") return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void loadActivity();
    }, 30000);
    return () => clearInterval(timer);
  });
  function openActivity(): void {
    if (!socialPreferences.enabled) return;
    onclosequeue?.();
    settingsOpen = false;
    sphereOpen = false;
    localOpen = false;
    pinsOpen = false;
    library.closeDetail();
    activityOpen = true;
    searchInput = "";
    window.scrollTo(0, 0);
    void library.loadIncognito();
    if (activitySection === "activity") void loadActivity();
  }

  function openLocal(): void {
    onclosequeue?.();
    settingsOpen = false;
    sphereOpen = false;
    activityOpen = false;
    pinsOpen = false;
    localOpen = true;
    window.scrollTo(0, 0);
  }


  type Tab = "albums" | "songs" | "artists" | "playlists" | "favorites" | "kept";

  let tab = $state<Tab>("albums");
  let searchInput = $state("");
  let searchOpen = $state(false);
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
  type LibSort = "recent" | "oldest" | "title" | "artist" | "album" | "duration" | "plays";
  const SORT_LABELS: Record<LibSort, string> = {
    recent: "Newest added",
    oldest: "Oldest added",
    title: "Title",
    artist: "Artist",
    album: "Album",
    duration: "Time",
    plays: "Most played",
  };
  const SORT_ORDER: LibSort[] = ["recent", "oldest", "title", "artist", "album", "duration", "plays"];
  const SORT_KEY: Record<LibSort, SongSortKey> = {
    recent: "added",
    oldest: "added",
    title: "title",
    artist: "artist",
    album: "album",
    duration: "duration",
    plays: "plays",
  };
  const SORT_DIR: Record<LibSort, SortDir> = {
    recent: "desc",
    oldest: "asc",
    title: "asc",
    artist: "asc",
    album: "asc",
    duration: "asc",
    plays: "desc",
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
      const saved = localStorage.getItem("hl.librarySortDir");
      return saved === "asc" || saved === "desc" ? saved : SORT_DIR[rememberedSort];
    } catch {
      return SORT_DIR[rememberedSort];
    }
  })());

  // One button cycles the wall shapes; the choice is remembered. `hex` (the original
  // interlocking honeycomb) stays alongside the offset `honeycomb`, plus bento mosaic,
  // justified rows and masonry.
  const GRID_STYLES = ["std", "honeycomb", "hex", "mosaic", "justified", "masonry"] as const;
  type GridStyle = (typeof GRID_STYLES)[number];
  // The cycle stated as a table rather than index arithmetic, so the type needs no assertion.
  const NEXT_GRID_STYLE: Record<GridStyle, GridStyle> = {
    std: "honeycomb", honeycomb: "hex", hex: "mosaic",
    mosaic: "justified", justified: "masonry", masonry: "std",
  };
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
  // Clear the detail cover on exit so other pages can follow the playing track.
  const pageArt = $derived.by(() => {
    const art = library.album ? albumArt(library.album)
      : library.artist ? library.covers[library.artist.coverArt ?? ""] ?? ""
      : library.playlist?.entry?.[0]?.coverArt ? library.covers[library.playlist.entry[0].coverArt] ?? ""
      : "";
    return art || "";
  });

  $effect(() => {
    const root = document.documentElement;
    if (pageArt) root.style.setProperty("--page-art", `url(${JSON.stringify(pageArt)})`);
    else root.style.removeProperty("--page-art");
    return () => root.style.removeProperty("--page-art");
  });

  const title = $derived(
    library.album ? "Album" : library.artist ? "Artist" : library.playlist ? "Playlist" :
    tab === "albums" ? "Albums" : tab === "songs" ? "Songs" : tab === "artists" ? "Artists" :
    tab === "playlists" ? "Playlists" : tab === "kept" ? "Downloads" : "Liked",
  );

  function countLabel(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? "" : "s"}`;
  }

  // One quiet number beside the title, matching the site's `#libcount`: how many items the
  // current top-level library view holds, not how many survive the search box.
  const titleCount = $derived.by(() => {
    if (activityOpen || library.album || library.artist || library.playlist) return "";
    if (tab === "albums") return countLabel(library.albums.length, "album");
    if (tab === "songs") return countLabel(library.songs.length, "song");
    if (tab === "artists") return countLabel(library.artists.length, "artist");
    if (tab === "playlists") return countLabel(library.playlists.length, "playlist");
    if (tab === "kept") return countLabel(keep.rows.length, "song");
    if (tab === "favorites") return countLabel(library.starred.songs.length, "song");
    return "";
  });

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
    localOpen = false;
    settingsOpen = false;
    sphereOpen = false;
    pinsOpen = false;
    selectionMode = false;
    selectedIds = new Set();
    searchInput = "";
    nav = rootHistory();
    detailScroll.clear();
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

  // The host's density/compact marks, set on `<html>` exactly as `applySongCols()` does.
  $effect(() => {
    const root = document.documentElement;
    const n = Math.min(Math.max(columns, 2), columnsMax());
    root.style.setProperty("--song-cols", String(n));
    root.style.setProperty("--cover-cols", String(n));
    root.style.setProperty("--hex-cols", String(n));
    root.dataset.colsTier = n <= 2 ? "duo" : n === 3 ? "trio" : "dense";
    if (compact && tab !== "artists" && tab !== "playlists") root.dataset.cardstyle = "compact";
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
  const hasLayouts = $derived(tab === "albums" || tab === "songs" || tab === "playlists" || tab === "artists" || tab === "favorites" || tab === "kept");
  const hasFilters = $derived(tab === "albums" || tab === "songs" || tab === "favorites" || tab === "kept");
  const gridWall = $derived(!detail && hasLayouts && layout === "grid");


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
    void filteredPlaylists.length;
    void filteredArtists.length;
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
        cell.classList.toggle("hex-shift", (style === "hex" || style === "honeycomb") && row % 2 === 1);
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

  /* Morph between cards / covers / rows: record the visible tiles, switch the layout, then
     FLIP each shared item from its old box into its new one. */
  function setLayout(next: Layout): void {
    if (next === layout) return;
    const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) { layout = next; return; }
    const keyOf = (el: Element) => {
      const node = el as HTMLElement;
      return node.dataset.id || node.dataset.album || "";
    };
    const collect = () => {
      const map = new Map<string, DOMRect>();
      for (const el of document.querySelectorAll<HTMLElement>("#liblist [data-id], #liblist [data-album]")) {
        const key = keyOf(el);
        if (!key || map.has(key)) continue;
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height || rect.bottom < 0 || rect.top > innerHeight) continue;
        map.set(key, rect);
      }
      return map;
    };
    const before = collect();
    layout = next;
    void tick().then(() => {
      for (const el of document.querySelectorAll<HTMLElement>("#liblist [data-id], #liblist [data-album]")) {
        const from = before.get(keyOf(el));
        if (!from) continue;
        const to = el.getBoundingClientRect();
        if (!to.width || !to.height) continue;
        const dx = from.left - to.left;
        const dy = from.top - to.top;
        const sx = from.width / to.width;
        const sy = from.height / to.height;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.02 && Math.abs(sy - 1) < 0.02) continue;
        try {
          el.animate(
            [
              { transformOrigin: "top left", transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0.82 },
              { transformOrigin: "top left", transform: "translate(0, 0) scale(1, 1)", opacity: 1 },
            ],
            { duration: 420, easing: "cubic-bezier(.22,.8,.25,1)" },
          );
        } catch { /* WAAPI absent: the switch still happens */ }
      }
    });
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
  type ShufflePool = { list: Song[]; local: boolean; empty: string; success: string };

  function shuffleCount(list: readonly Song[]): string {
    return `Shuffling ${list.length} song${list.length === 1 ? "" : "s"}`;
  }

  async function finishShuffle(pool: ShufflePool, rule: ShuffleRule | undefined): Promise<void> {
    if (!pool.list.length) {
      say(pool.empty);
      return;
    }
    if (!rule) {
      await player.playQueue(shuffled(pool.list), 0);
      say(pool.success);
      return;
    }
    let loaded: { history: PlayHistory; now: number };
    try {
      loaded = await library.loadHistory(pool.local);
    } catch (error) {
      say(error instanceof Error ? error.message : String(error));
      return;
    }
    const list = filterUnheard(pool.list, rule, loaded.now, loaded.history);
    if (!list.length) {
      say(ruleEmptyMessage(rule));
      return;
    }
    await player.playQueue(shuffled(list), 0);
    say(ruleSuccessMessage(rule, list.length));
  }

  async function shuffleContext(rule?: ShuffleRule): Promise<void> {
    if (shuffling) return;
    shuffling = true;
    try {
      const collection = library.playlist ?? library.album;
      if (collection) {
        const list = shown;
        await finishShuffle({
          list,
          local: offline || !navigator.onLine,
          empty: `No songs in ${library.playlist ? "this playlist" : "this album"} yet.`,
          success: `Shuffling ${collection.name}`,
        }, rule);
        return;
      }

      if (library.artist) {
        const local = offline || !navigator.onLine;
        const all = await artistSongs(library.artist);
        const list = local ? all.filter((song) => keep.has(song.id)) : all;
        await finishShuffle({
          list,
          local,
          empty: local && all.length ? "No songs from this artist downloaded for offline shuffle yet." : "No songs in this artist yet.",
          success: shuffleCount(list),
        }, rule);
        return;
      }

      if (searching && tab === "songs") {
        const local = offline || !navigator.onLine;
        const list = local ? shown.filter((song) => keep.has(song.id)) : shown.slice();
        await finishShuffle({
          list,
          local,
          empty: local && shown.length ? "No downloaded songs match that for offline shuffle." : "No songs match that.",
          success: shuffleCount(list),
        }, rule);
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
        const local = offline || !navigator.onLine;
        const available = local ? songs.filter((song) => keep.has(song.id)) : songs;
        await finishShuffle({
          list: available,
          local,
          empty: "No playable tracks match this view.",
          success: shuffleCount(available),
        }, rule);
        return;
      }

      if (tab === "kept") {
        const list = keptSongs.slice();
        const local = offline || !navigator.onLine;
        await finishShuffle({
          list,
          local,
          empty: "No songs downloaded for offline shuffle yet.",
          success: shuffleCount(list),
        }, rule);
        return;
      }

      if (tab === "favorites") {
        const local = offline || !navigator.onLine;
        const list = local
          ? shown.filter((song) => keep.has(song.id))
          : shown.slice();
        await finishShuffle({
          list,
          local,
          empty: local && library.starred.songs.length ? "No liked songs downloaded for offline shuffle yet." : library.error || "No liked songs to shuffle yet.",
          success: shuffleCount(list),
        }, rule);
        return;
      }

      if (tab === "songs" && !(offline || !navigator.onLine)) {
        if (!library.songs.length) await library.loadSongs();
        const list = library.songs.slice();
        await finishShuffle({
          list,
          local: false,
          empty: library.error || "No songs to shuffle yet.",
          success: shuffleCount(list),
        }, rule);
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
      await finishShuffle({
        list,
        local,
        empty: local ? "No songs downloaded for offline shuffle yet." : library.error || "No songs to shuffle yet.",
        success: shuffleCount(list),
      }, rule);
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

  const LONG_PRESS_MS = 500;
  const LONG_PRESS_SLOP = 10;
  const SHUFFLE_HINT = "Long-press or right-click for shuffle rules";
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let holdStart = { x: 0, y: 0 };
  let swallowShuffleClick = false;

  function cancelHold(): void {
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
  }

  function openShuffleRules(button: HTMLElement): void {
    if (shuffleRulesOpen || shuffling) return;
    shuffleAvailability = library.historyAvailability(offline || !navigator.onLine);
    shuffleReturnFocus = button;
    actionSong = null;
    playlistPickerSongs = null;
    shuffleRulesOpen = true;
  }

  function handleShufflePointerDown(event: PointerEvent): void {
    if (!event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
    swallowShuffleClick = false;
    cancelHold();
    const button = event.currentTarget as HTMLElement;
    holdStart = { x: event.clientX, y: event.clientY };
    holdTimer = setTimeout(() => {
      holdTimer = null;
      openShuffleRules(button);
      swallowShuffleClick = true;
    }, LONG_PRESS_MS);
  }

  function handleShufflePointerMove(event: PointerEvent): void {
    if (holdTimer === null) return;
    if (Math.hypot(event.clientX - holdStart.x, event.clientY - holdStart.y) > LONG_PRESS_SLOP) cancelHold();
  }

  function handleShuffleClick(): void {
    if (swallowShuffleClick) {
      swallowShuffleClick = false;
      return;
    }
    void shuffleContext();
  }

  function handleShuffleContextMenu(event: MouseEvent): void {
    event.preventDefault();
    cancelHold();
    openShuffleRules(event.currentTarget as HTMLElement);
    swallowShuffleClick = true;
  }

  function handleShuffleKeydown(event: KeyboardEvent): void {
    swallowShuffleClick = false;
    if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
      event.preventDefault();
      openShuffleRules(event.currentTarget as HTMLElement);
    }
  }
  onDestroy(cancelHold);

  let shuffleButton = $state<HTMLButtonElement | null>(null);
  // Svelte's attribute typing lags the ARIA attribute; set it on the node so the button
  // announces the long-press hint alongside its shuffle label.
  $effect(() => {
    shuffleButton?.setAttribute("aria-description", SHUFFLE_HINT);
  });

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

  async function playPlaylist(id: string, shuffle: boolean): Promise<void> {
    try {
      const tracks = (await library.offlinePlaylist(id)).entry ?? [];
      if (!tracks.length) return say("This playlist is empty.");
      await player.playQueue(shuffle ? shuffled(tracks) : tracks, 0);
    } catch (error) {
      say(error instanceof Error ? error.message : "Playlist could not be loaded.");
    }
  }

  function keepAlbum(album: Album): void {
    void downloadCollection("album", album.id);
  }

  function keptIn(album: Album): number {
    return (library.albumPreview(album).song ?? []).filter((song) => keep.has(song.id)).length;
  }

  // The album hero gets the 640 px copy (the wall only needs 300 px). Keep the smaller copy on
  // screen while the large one resolves so the page never flashes a blank square.
  let albumHeroArt = $state("");
  $effect(() => {
    const album = library.album;
    if (!album?.coverArt) { albumHeroArt = ""; return; }
    const id = album.coverArt;
    let alive = true;
    albumHeroArt = library.covers[id] ?? "";
    void library.rememberCover(id, 640).then((url) => {
      if (alive && url) albumHeroArt = url;
    }).catch(() => {});
    return () => { alive = false; };
  });

  /** What the song table reads: a kept copy is a fact about a row, not a screen's decision. */
  const keepView = $derived({
    available: keep.ready,
    has: (id: string) => keep.has(id),
    stateOf: (id: string) => (keep.keeping(id) ? ("downloading" as const) : null),
  });

  /* Playlists are the one thing this client writes, so the controls live where the lists are: a
     name field above the Playlists tab makes one and opens it, and an open playlist carries its
     rename, its add of whatever is playing, and a remove on every row. Every write is answered by
     re-reading the server, so what is on screen is what the server holds. */
  let creatingPlaylist = $state(false);
  let newName = $state("");
  let renaming = $state(false);
  let renameTo = $state("");
  let playlistMutationBusy = $state(false);

  function focusName(input: HTMLInputElement) { input.focus(); }

  async function makePlaylist(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (playlistMutationBusy || !newName.trim()) return;
    playlistMutationBusy = true;
    try {
      if (await library.createPlaylist(newName.trim())) {
        newName = "";
        creatingPlaylist = false;
      }
    } finally { playlistMutationBusy = false; }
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
          if (!await library.restorePlaylistStep(playlistId, { removeIndex: expected.length - progress.removed - 1 })) {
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
        if (!await library.restorePlaylistStep(playlistId, { add: original[progress.added]!.id })) {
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
  const artistIndex = $derived.by(() => {
    const letters = new Map<string, number>();
    filteredArtists.forEach((artist, i) => {
      const initial = artist.name.trim().normalize("NFD").charAt(0).toUpperCase();
      const letter = /^[A-Z]$/.test(initial) ? initial : "#";
      if (!letters.has(letter)) letters.set(letter, i);
    });
    return [...letters.entries()];
  });

  function jumpArtist(index: number) {
    document.getElementById("artist-" + index)?.scrollIntoView({block: "start"});
  }
  function scrubArtists(event: PointerEvent) {
    const rail = event.currentTarget as HTMLElement;
    if (event.type === "pointerdown") rail.setPointerCapture(event.pointerId);
    if (!rail.hasPointerCapture(event.pointerId)) return;
    const rect = rail.getBoundingClientRect();
    const index = Math.floor((event.clientY - rect.top) * artistIndex.length / rect.height);
    const entry = artistIndex[Math.max(0, Math.min(artistIndex.length - 1, index))];
    if (entry) jumpArtist(entry[1]);
  }
  const filteredPlaylists = $derived(library.playlists.filter((playlist) => namedMatch(playlist.name)).sort((a, b) => a.name.localeCompare(b.name)));
  const searchLabel = $derived(activityOpen ? "Filter activity" : library.artist ? "Filter artist albums" : detail ? "Filter tracks" : `Search ${title.toLowerCase()}`);

  // The wall and the album list are drawn from the server's own order, so a sort has to be
  // applied here. Song lists sort themselves (`SongTable`), and nothing else does.
  const albumSort = $derived<AlbumSortKey>(sort === "plays" ? "title" : sort);
  const orderedAlbums = $derived(sortAlbums(filteredResults(library.albums, library.results.albums, (album) => namedMatch(album.name, album.artist)), albumSort, dir));

  function openSongAlbum(song: Song, index: number): void {
    if (song.albumId) void openAlbumDetail(song.albumId);
    else playRow(orderedSongs, index);
  }

  function setLibSort(value: LibSort): void {
    libSort = value;
    dir = SORT_DIR[value];
  }

  /* Back over detail pages, shown inside each album, artist and playlist surface.
   *
   * Every detail opened is one history entry — including an album opened from inside an artist —
   * so Back retraces the path that got here. The list itself is the history's root, which is why
   * the first album is a step away from it. The rules live in `navstack.ts` so they can be read
   * and tested without a browser. */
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
  const detailScroll = new Map<number, number>();
  // Set while our own Back is fetching, so the watcher below does not record the move as
  // a fresh page and grow the history with where we just came from.
  let navPending = false;

  $effect(() => {
    const entry = detailEntry;
    if (untrack(() => isShowing(nav, entry))) return;
    untrack(() => { searchInput = ""; clearSelection(); if (entry) { activityOpen = false; settingsOpen = false; window.scrollTo(0, 0); } });
    if (navPending) {
      navPending = false;
      return;
    }
    untrack(() => {
      for (const index of detailScroll.keys()) {
        if (index > nav.at) detailScroll.delete(index);
      }
      nav = record(nav, entry);
    });
  });

  const canGoBack = $derived(canBack(nav));

  async function goTo(index: number): Promise<void> {
    if (index < 0 || index >= nav.entries.length) return;
    const entry = nav.entries[index] ?? null;
    detailScroll.set(nav.at, window.scrollY);
    navPending = true;
    clearSelection();
    try {
      if (!entry) {
        library.closeDetail();
        nav = { ...nav, at: index };
        await tick();
        if (nav.at === index && isShowing(nav, detailEntry)) window.scrollTo(0, detailScroll.get(index) ?? 0);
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
      if (opened) {
        nav = { ...nav, at: index };
        await tick();
        if (nav.at === index && isShowing(nav, detailEntry)) window.scrollTo(0, detailScroll.get(index) ?? 0);
      }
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
  function keptCoverId(row: { id: string; coverArt?: string }): string | undefined {
    const full = songsById.get(row.id);
    return row.coverArt || full?.coverArt || full?.albumId;
  }
  // A kept index row is authoritative for "on this device", not for metadata: rows written by
  // older builds can carry empty artwork or album text. Fill blanks from the catalogue row.
  const keptSongs = $derived(keep.rows.map((song) => {
    const full = songsById.get(song.id);
    return {
      ...full,
      ...song,
      title: song.title || full?.title || "",
      artist: song.artist || full?.artist || "",
      album: song.album || full?.album || "",
      coverArt: keptCoverId(song) ?? "",
    };
  }).filter((song) => matches(song, query)));
  const orderedSongs = $derived(sortSongs(tab === "kept" && !detail ? keptSongs : shown, sort, dir));
  const selectionList = $derived(tab === "kept" && !detail ? keptSongs : shown);
  const selectedSongs = $derived(selectionList.filter((song) => selectedIds.has(song.id)));
  const allSelectedStarred = $derived(selectedSongs.length > 0 && selectedSongs.every((song) => library.starredIds.has(song.id)));
  const allSelectedKept = $derived(selectedSongs.length > 0 && selectedSongs.every((song) => keep.has(song.id)));

  let selectionMode = $state(false);
  let selectedIds = $state<Set<string>>(new Set());
  let actionSong = $state<Song | null>(null);
  let actionHeld = $state(false);
  let actionSongPosition = $state<number | null>(null);
  let actionPoint = $state<{ x: number; y: number } | null>(null);
  let actionMenuPos = $state<{ left: number; top: number } | null>(null);
  let actionFresh = false;
  let playlistPickerSongs = $state<Song[] | null>(null);
  let shuffleRulesOpen = $state(false);
  let shellRoot = $state<HTMLElement | null>(null);
  $effect(() => {
    const edge = appearance.playerPosition;
    if (!shellRoot || !player.track || (edge !== "left" && edge !== "right")) return;
    // Density and view changes can replace grid tracks without replacing cards.
    void layout;
    void gridStyle;
    const dock = document.getElementById("player");
    if (dock) return avoidSideDock(shellRoot, dock, edge === "left");
  });
  let actionDialog = $state<HTMLElement | null>(null);
  let pickerDialog = $state<HTMLElement | null>(null);
  let shuffleDialog = $state<HTMLElement | null>(null);
  let deleteDialog = $state<HTMLElement | null>(null);
  let storageDialog = $state<HTMLElement | null>(null);
  let shuffleReturnFocus: HTMLElement | null = null;
  let shuffleAvailability = $state<HistoryAvailability>({ state: "available", reason: "" });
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
      if (keep.storagePrompt) keep.cancelStoragePrompt();
      else if (keep.pendingDelete) keep.cancelDelete();
      else if (shuffleRulesOpen) shuffleRulesOpen = false;
      else if (playlistPickerSongs) playlistPickerSongs = null;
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
    const modalOpen = Boolean(actionSong || playlistPickerSongs || shuffleRulesOpen || keep.pendingDelete || keep.storagePrompt);
    const dialog = keep.storagePrompt ? storageDialog : keep.pendingDelete ? deleteDialog : shuffleRulesOpen ? shuffleDialog : playlistPickerSongs ? pickerDialog : actionSong ? actionDialog : null;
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
      const target = shuffleReturnFocus ?? pickerReturnFocus ?? dialogReturnFocus;
      shuffleReturnFocus = null;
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

  let heroOrigin: { rect: DOMRect; src: string; background: string } | null = null;

  function captureHeroOrigin(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    const card = target?.closest<HTMLElement>(".covercell, .album-card, .albumrow, .artist-tile, .playlist-card");
    if (!card) { heroOrigin = null; return; }
    const art = card.querySelector<HTMLElement>(".coverart, .thumb, .acover, .artist-photo");
    const img = (art ?? card).querySelector<HTMLImageElement>("img");
    const rect = (art ?? card).getBoundingClientRect();
    heroOrigin = {
      rect,
      src: img?.src ?? "",
      background: art ? getComputedStyle(art).background : "",
    };
    setTimeout(() => { heroOrigin = null; }, 0);
  }

  $effect(() => {
    const root = shellRoot;
    if (!root) return;
    root.addEventListener("click", captureHeroOrigin, true);
    return () => root.removeEventListener("click", captureHeroOrigin, true);
  });

  function animateHeroFrom(origin: { rect: DOMRect; src: string; background: string } | null): void {
    if (!origin || origin.rect.width < 4) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    void tick().then(() => {
      requestAnimationFrame(() => {
        const target = shellRoot?.querySelector<HTMLElement>(".hero .hart");
        if (!target) return;
        const to = target.getBoundingClientRect();
        if (!to.width || !to.height) return;
        const clone = document.createElement("div");
        clone.setAttribute("aria-hidden", "true");
        clone.style.cssText = `position:fixed;left:${origin.rect.left}px;top:${origin.rect.top}px;width:${origin.rect.width}px;height:${origin.rect.height}px;z-index:70;pointer-events:none;border-radius:12px;overflow:hidden;box-shadow:0 22px 52px -18px #000d;background:${origin.background || "var(--panel2)"};`;
        if (origin.src) {
          const image = document.createElement("img");
          image.src = origin.src;
          image.style.cssText = "width:100%;height:100%;object-fit:cover;display:block";
          clone.appendChild(image);
        }
        document.body.appendChild(clone);
        try {
          const radius = getComputedStyle(target).borderRadius;
          const animation = clone.animate([
            { left: `${origin.rect.left}px`, top: `${origin.rect.top}px`, width: `${origin.rect.width}px`, height: `${origin.rect.height}px`, borderRadius: "12px", opacity: 1 },
            { left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px`, borderRadius: radius, opacity: 0.96 },
          ], { duration: 420, easing: "cubic-bezier(.2,.8,.25,1)", fill: "forwards" });
          animation.onfinish = () => clone.remove();
          animation.oncancel = () => clone.remove();
        } catch { clone.remove(); }
      });
    });
  }

  async function openAlbumDetail(id: string): Promise<Album | null> {
    const origin = heroOrigin; heroOrigin = null;
    detailScroll.set(nav.at, window.scrollY);
    clearSelection();
    pinsOpen = false;
    const album = await library.openAlbum(id);
    if (album) animateHeroFrom(origin);
    return album;
  }

  async function openArtistDetail(id: string) {
    const origin = heroOrigin; heroOrigin = null;
    detailScroll.set(nav.at, window.scrollY);
    clearSelection();
    pinsOpen = false;
    const artist = await library.openArtist(id);
    if (artist) animateHeroFrom(origin);
    return artist;
  }

  async function openPlaylistDetail(id: string) {
    const origin = heroOrigin; heroOrigin = null;
    detailScroll.set(nav.at, window.scrollY);
    clearSelection();
    pinsOpen = false;
    const playlist = await library.openPlaylist(id);
    if (playlist) animateHeroFrom(origin);
    return playlist;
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

  /** Ask the delete question; nothing is removed until the person confirms in the dialog. */
  function requestRemoveDownloads(kind: "one" | "selected", list: readonly Song[]): void {
    const modalWasOpen = Boolean(actionSong || playlistPickerSongs || shuffleRulesOpen || keep.pendingDelete || keep.storagePrompt);
    if (!modalWasOpen) dialogReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : dialogReturnFocus;
    keep.requestDelete(kind, list.map((song) => song.id));
  }

  async function confirmRemoveDownloads(): Promise<void> {
    const request = keep.pendingDelete;
    if (!request) return;
    const removed = await keep.confirmDelete();
    actionSong = null;
    if (request.kind === "selected" || request.kind === "all") clearSelection();
    if (!removed.length) {
      if (keep.error) say(keep.error);
      return;
    }
    say(`Removed ${removed.length} download${removed.length === 1 ? "" : "s"}`);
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
    if (tab === "kept") {
      requestRemoveDownloads("selected", list);
      return;
    }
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

  async function shareToActivity(song: Song): Promise<void> {
    try {
      say(await shareSongToActivity((id) => library.shareSong(id), song.id));
    } catch (error) {
      say(error instanceof Error ? error.message : "Could not share this song to Activity.");
    }
  }

  function menuFor(song: Song, sourceIndex: number, opener?: HTMLElement, point?: { x: number; y: number }, hold = false): void {
    dialogReturnFocus = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    dialogReturnFocus?.focus({ preventScroll: true });
    actionPoint = point ?? (() => {
      const box = opener?.getBoundingClientRect();
      return box ? { x: box.left + 16, y: box.top + 16 } : null;
    })();
    actionMenuPos = null;
    actionFresh = hold;
    actionHeld = hold;
    actionSong = song;
    actionSongPosition = library.playlist && sourceIndex >= 0 ? sourceIndex : null;
    clearSelection();
  }

  /* A long press opens the menu before the finger lifts. The release that follows is
     still part of that opening gesture, not a click elsewhere: swallow it (even if the
     finger lands on the scrim or an option) until the next real pointerdown. */
  $effect(() => {
    if (!actionSong || !actionFresh) return;
    const clearFresh = () => { actionFresh = false; };
    const swallowOpeningClick = (event: Event) => {
      if (!actionFresh || (event instanceof MouseEvent && !event.detail)) return;
      actionFresh = false;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", clearFresh, true);
    window.addEventListener("pointerdown", clearFresh, true);
    window.addEventListener("click", swallowOpeningClick, true);
    return () => {
      window.removeEventListener("keydown", clearFresh, true);
      window.removeEventListener("pointerdown", clearFresh, true);
      window.removeEventListener("click", swallowOpeningClick, true);
    };
  });

  $effect(() => {
    if (!actionSong || !actionDialog) return;
    const point = actionPoint;
    void tick().then(() => {
      if (!actionDialog || !actionSong) return;
      const box = actionDialog.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let left = (vw - box.width) / 2;
      let top = (vh - box.height) / 2;
      if (point) {
        left = point.x + box.width + 8 > vw ? point.x - box.width : point.x;
        top = point.y + box.height + 8 > vh ? point.y - box.height : point.y;
      }
      actionMenuPos = {
        left: Math.max(8, Math.min(left, vw - box.width - 8)),
        top: Math.max(8, Math.min(top, vh - box.height - 8)),
      };
    });
  });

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
    sphereOpen = false;
    settingsOpen = true;
    window.scrollTo(0, 0);
  }
</script>

{#snippet songWall()}
    {#if layout === "grid"}
      <div class="covergrid song-cover-grid" data-style={gridStyle} aria-label={title}>
        {#each orderedSongs as song, index (song.id)}
          <button type="button" class="covercell" use:collectionHold={(node) => menuFor(song, index, node, undefined, true)} class:playing={player.track?.id === song.id} data-id={song.id} title={`${song.title}${song.album ? ` — ${song.album}` : ""}`} aria-label={`${song.title} — ${song.albumId ? "open album" : "play song"}`} onclick={() => selectionMode ? toggleSelection(song) : openSongAlbum(song, index)} aria-pressed={selectionMode ? selectedIds.has(song.id) : undefined}>
            <span class="coverart"><Cover {library} coverArt={song.coverArt || song.albumId} label={song.album ?? song.title} /></span>
            {#if library.starredIds.has(song.id)}<span class="marks" aria-hidden="true"><span class="mark like">♥</span></span>{/if}
            <span class="covername"><b>{song.title}</b></span>
          </button>
        {/each}
      </div>
    {:else}
      <div class="songgrid song-card-grid" aria-label={title}>
        {#each orderedSongs as song, index (song.id)}
          <SongRow
            card={true}
            {compact}
            {song}
            {index}
            {library}
            art={library.covers[song.coverArt || song.albumId || ""] ?? ""}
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
            onopenalbum={song.albumId ? () => openSongAlbum(song, index) : undefined}
            onplay={() => playRow(orderedSongs, index)}
            onqueue={() => queue(song)}
            onstar={() => void library.toggleStar("song", song.id)}
            ondownload={() => download(song)}
            onaction={(opener, point, hold) => menuFor(song, index, opener, point, hold)}
            canPin={pinsEnabled}
            pinned={isPinned("track", song.id)}
            onpin={() => togglePin("track", song.id, !isPinned("track", song.id))}
          />
        {/each}
      </div>
    {/if}
{/snippet}

<section id="view-library" class="player-shell" class:detail-open={Boolean(detail)} bind:this={shellRoot}>
  {#if appearance.artBackground && appearance.pageBackground !== "wash"}
    <PageBackground mode={appearance.pageBackground} url={pageArt || player.cover || ""} active={backgroundActive} animate={player.playing && backgroundAnimate} />
  {/if}
  {#if !settingsOpen && !viewLocal && !sphereOpen}
  <div class="library-header" class:detail-heading={Boolean(detail)}>
    <div class="library-heading">
      {#if detail && canGoBack}
        <button type="button" class="backbtn detail-back" aria-label="Back" title="Back" onclick={() => void goTo(nav.at - 1)}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5"/><path d="m11 18-6-6 6-6"/></svg>
          <span class="detail-back-label">Back</span>
        </button>
      {/if}
      <div class="heading-text">
        <h1 id="libtitle">{activityOpen ? "Activity" : detail && !heroVisible ? detail.name : title}</h1>
        {#if titleCount}<span class="title-count">{titleCount}</span>{/if}
      </div>
      {#each ordered(menuGroups.tools, menuSession.orders.tools) as item (item)}
        {#if item === "pins"}
          <button type="button" id="btn-pins" class="header-button" class:active={pinsOpen} aria-label={pinsOpen ? "Hide pins" : "Show pins"} aria-expanded={pinsOpen} aria-controls="pins-panel" onclick={togglePins}>
                    <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.8l-1.8-.9A2 2 0 0 1 15 10.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>
                  </button>
        {:else if item === "shuffle"}
          {#if activityOpen && activitySection === "activity"}
          <button type="button" class="header-button" aria-label="Refresh activity" disabled={activityLoading} onclick={() => void loadActivity()}>↻</button>
          {:else if !activityOpen}
          <button type="button" class="header-button" id={mobileHeader ? "btn-shuffle-mobile" : "btn-shuffle"} title={`${shuffleTitle} — ${SHUFFLE_HINT}`} aria-label={shuffleTitle} disabled={shuffling} bind:this={shuffleButton}
                  onpointerdown={handleShufflePointerDown}
                  onpointermove={handleShufflePointerMove}
                  onpointerup={cancelHold}
                  onpointercancel={cancelHold}
                  onpointerleave={cancelHold}
                  onblur={cancelHold}
                  onclick={handleShuffleClick}
                  oncontextmenu={handleShuffleContextMenu}
                  onkeydown={handleShuffleKeydown}>
                  <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7h4l5 10h6m-15 0h4l1.6-3.2M14 7h4m-1.5-2.5L19 7l-2.5 2.5m0 5L19 17l-2.5 2.5"/></svg>
                </button>
          {/if}
        {/if}
      {/each}
    </div>
  </div>
    {#if pinsOpen && pinsEnabled}
      <div class="pins-pop" id="pins-panel">
        <PinsPanel
          {library}
          title="Pinned"
          onplay={(song) => player.playSong(song)}
          onalbum={(id) => void openAlbumDetail(id)}
          onplaylist={(target) => void openPlaylistDetail(target)}
        />
      </div>
    {/if}
  {/if}

  <Settings
    inline={true}
    {menus}
    {appearance}
    open={settingsOpen}
    {standalone}
    {who}
    {name}
    {serverLabel}
    {released}
    {keep}
    {widgets}
    {library}
    onclose={() => (settingsOpen = false)}
    onsignout={onsignout}
    {onrename}
    onsphere={() => { settingsOpen = false; sphereOpen = true; window.scrollTo(0, 0); }}
  />

  <!-- Glass bottom menu adapted from Uiverse.io by narmesh_sah — https://uiverse.io/narmesh_sah/purple-quail-14
       MIT License, Copyright (c) narmesh_sah (Narmesh Kumar Sah) -->
  <div class="hl-glass-menu" class:search-open={searchOpen}>
    <div class="hl-glass-shapes" aria-hidden="true">
      <div class="hl-glass-shape--triangle">
        <svg viewBox="0 0 512 512" fill="none" aria-hidden="true"><path fill="#27b4be" d="M278.3 48.3c6.6 3.8 12.1 9.3 15.9 15.9l182.5 319.3c11.7 20.5 4.6 46.5-15.9 58.2-6.4 3.7-13.7 5.6-21.2 5.6H42.7C19.1 447.3 0 428.2 0 404.7c0-7.4 1.9-14.7 5.6-21.2L188.1 64.2c11.7-20.5 37.7-27.6 58.2-15.9Z"/></svg>
      </div>
      <div class="hl-glass-shape--circle"></div>
      <div class="hl-glass-shape--square"></div>
    </div>
    <div class="hl-glass-menu__bar">
  <nav id="appnav" class="player-destinations" aria-label="Main navigation" bind:this={navEl}>
    <span
      class="nav-thumb"
      class:ready={navThumb.ready}
      aria-hidden="true"
      style:--thumb-x={`${navThumb.x}px`}
      style:--thumb-w={`${navThumb.w}px`}
    ></span>
    {#if standalone}
      <button type="button" class:active={!settingsOpen} aria-current={!settingsOpen ? "page" : undefined} onclick={openLocal}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M10.5 18h3"/></svg><span class="dest-label">On this device</span>
      </button>
      <button type="button" class:active={settingsOpen || sphereOpen} aria-expanded={settingsOpen || sphereOpen} onclick={openSettings}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M10 3h4l.7 3 2.2 1.3 2.9-.8 2 3.5-2.2 2.2v2.5l2.2 2.1-2 3.5-2.9-.8-2.2 1.3-.7 3h-4l-.7-3-2.2-1.3-2.9.8-2-3.5 2.2-2.1v-2.5L2.2 10l2-3.5 2.9.8L9.3 6z" transform="translate(1 0) scale(.92)"/></svg><span class="dest-label">Settings</span>
      </button>
      {#if onconnect}
        <button type="button" onclick={onconnect}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 17l5-5-5-5"/><path d="M15 12H4"/><path d="M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6"/></svg><span class="dest-label">Connect</span>
        </button>
      {/if}
    {:else}
      {#each ordered(menuGroups.main, menuSession.orders.main) as item (item)}
        {#if item === "library"}
          <button type="button" class:active={!viewLocal && libraryDestination && !settingsOpen && !activityOpen} aria-current={!viewLocal && libraryDestination && !settingsOpen && !activityOpen ? "page" : undefined} onclick={() => open("albums")}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="4" height="16" rx="1"/><rect x="10" y="4" width="4" height="16" rx="1"/><path d="m17 5 4 14"/></svg><span class="dest-label">Library</span>
                </button>
        {:else if item === "local"}
          <button type="button" class:active={viewLocal && !settingsOpen && !activityOpen} aria-current={viewLocal && !settingsOpen && !activityOpen ? "page" : undefined} onclick={openLocal}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M10.5 18h3"/></svg><span class="dest-label">On this device</span>
                  </button>
        {:else if item === "activity"}
          <button type="button" class:active={activityOpen && !settingsOpen} aria-current={activityOpen && !settingsOpen ? "page" : undefined} onclick={openActivity}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12h4l3-7 4 14 3-7h4"/></svg><span class="dest-label">Activity</span>
                </button>
        {:else if item === "kept"}
          <button type="button" class:active={tab === "kept" && !detail && !settingsOpen && !activityOpen && !viewLocal} aria-current={tab === "kept" && !detail && !settingsOpen && !activityOpen && !viewLocal ? "page" : undefined} onclick={() => open("kept")}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5v11m-4.5-4.5 4.5 4.5 4.5-4.5M4.5 19.5h15"/></svg><span class="dest-label">Downloads</span>
                </button>
        {:else if item === "settings"}
          <button type="button" class:active={settingsOpen || sphereOpen} aria-expanded={settingsOpen || sphereOpen} onclick={openSettings}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M10 3h4l.7 3 2.2 1.3 2.9-.8 2 3.5-2.2 2.2v2.5l2.2 2.1-2 3.5-2.9-.8-2.2 1.3-.7 3h-4l-.7-3-2.2-1.3-2.9.8-2-3.5 2.2-2.1v-2.5L2.2 10l2-3.5 2.9.8L9.3 6z" transform="translate(1 0) scale(.92)"/></svg><span class="dest-label">Settings</span>
                </button>
        {/if}
      {/each}
    {/if}
  </nav>
      <ExpandingSearch
        bind:value={searchInput}
        bind:open={searchOpen}
        prompt={searchLabel}
        onsubmit={(event) => void submitSearch(event)}
      />
    </div>
  </div>
  <button type="button" class="nav-mini" aria-label="Show navigation" title="Show navigation" onclick={() => (navMini = false)}>
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h10"/></svg>
  </button>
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
    <div class="song-action-scrim song-action-pop">
      <button type="button" class="song-action-backdrop" aria-label="Close song actions" onclick={() => (actionSong = null)}></button>
      <div
        bind:this={actionDialog}
        class="song-action-sheet song-action-menu"
        class:held={actionHeld}
        class:placing={!actionMenuPos}
        style:left={actionMenuPos ? `${actionMenuPos.left}px` : undefined}
        style:top={actionMenuPos ? `${actionMenuPos.top}px` : undefined}
        role="dialog"
        aria-modal="true"
        aria-label={`Actions for ${actionSong.title}`}
        tabindex="-1"
        onkeydown={handleDialogKeydown}
      >
        {#if actionHeld}
          <div class="song-action-preview" aria-hidden="true">
            <div class="sap-art">
              <Cover {library} coverArt={actionSong.coverArt || actionSong.albumId} label={actionSong.title} size={300} />
            </div>
            <div class="sap-meta">
              <b>{actionSong.title}</b>
              <span>{actionSong.artist ?? ""}{actionSong.album ? ` · ${actionSong.album}` : ""}</span>
            </div>
          </div>
        {/if}
        {#if layout === "grid" && !detail}
          <button type="button" onclick={() => { const song = actionSong; actionSong = null; if (song) void player.playSong(song); }}>Play</button>
        {/if}
        {#if actionSong.albumId || actionSong.artistId}
          <div class="song-action-links">
            {#if actionSong.albumId}
              <button
                type="button"
                class="song-action-icon"
                aria-label="Open album"
                title="Open album"
                onclick={() => { const id = actionSong?.albumId; actionSong = null; if (id) void openAlbumDetail(id); }}
              >{@html SVG.album(20)}</button>
            {/if}
            {#if actionSong.artistId}
              <button
                type="button"
                class="song-action-icon"
                aria-label="Open artist"
                title="Open artist"
                onclick={() => { const id = actionSong?.artistId; actionSong = null; if (id) void openArtistDetail(id); }}
              >{@html SVG.artist(20)}</button>
            {/if}
          </div>
        {/if}
        <button type="button" onclick={() => { if (actionSong) queue(actionSong); actionSong = null; }}>Play next</button>
        {#if library.shareSupport() === "available"}
          <button type="button" onclick={() => { const song = actionSong; actionSong = null; if (song) void shareToActivity(song); }}>Share to Activity</button>
        {/if}
        {#if socialPreferences.enabled}
          <SocialControl {library} kind="track" target={actionSong.id} title={actionSong.title} />
        {/if}
        <button type="button" onclick={() => { if (actionSong) void toggleStars([actionSong]); }}>{actionSong && library.starredIds.has(actionSong.id) ? "Unlike" : "Like"}</button>
        {#if widgets?.ready}
          <button type="button" onclick={() => { const song = actionSong; if (!song) return; if (widgets?.isPinned(song.id)) widgets?.unpin(song.id); else widgets?.pin(song); actionSong = null; }}>{actionSong && widgets?.isPinned(actionSong.id) ? "Unpin from widget" : "Pin to widget"}</button>
        {/if}
        {#if keep.ready}
          {#if actionSong && keep.has(actionSong.id)}
            <button type="button" onclick={() => { const song = actionSong; if (song) requestRemoveDownloads("one", [song]); actionSong = null; }}>Delete download</button>
          {:else}
            <button type="button" onclick={() => { const song = actionSong; actionSong = null; if (song) void download(song); }}>Download for offline</button>
          {/if}
        {/if}
        <button type="button" disabled={playlistMutationBusy} onclick={() => { if (actionSong) void openPlaylistPicker([actionSong]); }}>Add to playlist</button>
        {#if library.playlist}
          <button type="button" class="destructive" disabled={playlistMutationBusy} onclick={() => { const index = actionSongPosition; actionSong = null; if (index !== null) void removeAt(index); }}>Remove from this playlist</button>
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

  {#if shuffleRulesOpen}
    <div class="song-action-scrim">
      <button type="button" class="song-action-backdrop" aria-label="Close shuffle rules" onclick={() => (shuffleRulesOpen = false)}></button>
      <div bind:this={shuffleDialog} class="song-action-sheet shuffle-rules" role="dialog" aria-modal="true" aria-label="Shuffle rules" tabindex="-1" onkeydown={handleDialogKeydown}>
        <div class="song-action-heading">
          <div><b>Shuffle</b><span>Applies to this shuffle only</span></div>
          <button type="button" aria-label="Close shuffle rules" onclick={() => (shuffleRulesOpen = false)}>×</button>
        </div>
        <button type="button" disabled={shuffling} onclick={() => { shuffleRulesOpen = false; void shuffleContext(); }}>Shuffle</button>
        {#each SHUFFLE_RULE_IDS as rule (rule)}
          <button type="button" disabled={shuffling || shuffleAvailability.state !== "available"} onclick={() => { shuffleRulesOpen = false; void shuffleContext(rule); }}>{RULE_LABELS[rule]}</button>
        {/each}
        {#if shuffleAvailability.state !== "available"}
          <p class="shuffle-reason" role="status">{shuffleAvailability.reason}</p>
        {/if}
      </div>
    </div>
  {/if}

  {#if keep.storagePrompt}
    <div class="song-action-scrim">
      <button type="button" class="song-action-backdrop" aria-label="Close where to save" onclick={() => keep.cancelStoragePrompt()}></button>
      <div bind:this={storageDialog} class="song-action-sheet storage-prompt" role="dialog" aria-modal="true" aria-labelledby="storage-prompt-title" tabindex="-1" onkeydown={handleDialogKeydown}>
        <div class="song-action-heading">
          <div><b id="storage-prompt-title">Where should downloads be saved?</b><span>Choose a folder in Files, or keep songs inside the app for now</span></div>
          <button type="button" aria-label="Close where to save" onclick={() => keep.cancelStoragePrompt()}>×</button>
        </div>
        <p class="hint">Songs kept inside the app are deleted with it. A folder in Files or iCloud Drive keeps them after the app is gone.</p>
        {#if keep.storageBusy}<StorageProgress {keep} />{/if}
        <button type="button" disabled={keep.storageBusy} onclick={() => void keep.chooseForFirstKeep()}>{keep.storageBusy ? "Choosing…" : "Choose folder…"}</button>
        <button type="button" onclick={() => keep.keepInsideAppForNow()}>Keep inside the app for now</button>
        <button type="button" onclick={() => keep.cancelStoragePrompt()}>Cancel</button>
        {#if keep.storageError}<p class="hint" role="alert">{keep.storageError}</p>{/if}
      </div>
    </div>
  {/if}

  {#if keep.pendingDelete}
    <div class="song-action-scrim">
      <button type="button" class="song-action-backdrop" aria-label="Cancel delete" onclick={() => keep.cancelDelete()}></button>
      <div bind:this={deleteDialog} class="song-action-sheet confirm-sheet" role="alertdialog" aria-modal="true" aria-labelledby="delete-confirm-message" aria-describedby="delete-confirm-detail" tabindex="-1" onkeydown={handleDialogKeydown}>
        <p id="delete-confirm-message" class="confirm-message">{keep.pendingDelete.message}</p>
        <p id="delete-confirm-detail" class="hint">Only downloaded songs are removed. This cannot be undone.</p>
        <div class="confirm-actions">
          <button type="button" onclick={() => keep.cancelDelete()}>Cancel</button>
          <button type="button" class="destructive" onclick={() => void confirmRemoveDownloads()}>{keep.pendingDelete.confirmLabel}</button>
        </div>
      </div>
    </div>
  {/if}

  {#if offline}
    <p class="hint" role="status">No connection. Showing what this device has — downloads still play.</p>
  {/if}
  {#if library.pendingCount > 0}
    <p class="hint" role="status">{library.pendingCount} change{library.pendingCount === 1 ? "" : "s"} saved on this device and waiting to sync.</p>
  {/if}
  {#if keep.error}<p class="hint" role="status">{keep.error}</p>{/if}
  {#if widgets?.error && !settingsOpen}<p class="hint" role="status">{widgets.error}</p>{/if}

  {#if !settingsOpen}
  {#if sphereOpen}
    <SphereView {library} onback={() => { sphereOpen = false; settingsOpen = true; window.scrollTo(0, 0); }} />
  {:else if viewLocal}
    {#if local}
      <LocalLibrary {local} {player} connected={!standalone} canUpload={!standalone && canUpload} {accountId} />
    {/if}
  {:else if activityOpen && socialPreferences.enabled}
    {#if library.concertsEnabled}
      <nav class="seg" aria-label="Activity section">
        <button type="button" class:on={activitySection === "activity"} aria-pressed={activitySection === "activity"}
          onclick={() => { activitySection = "activity"; void loadActivity(); }}>Activity</button>
        <button type="button" class:on={activitySection === "concerts"} aria-pressed={activitySection === "concerts"}
          onclick={() => { activitySection = "concerts"; }}>Concerts</button>
      </nav>
    {/if}
    {#if activitySection === "concerts" && library.concertsEnabled}
      <Concerts load={(query) => library.concerts(query)} />
    {:else}
    <IncognitoToggle state={library.incognito} ontoggle={() => library.setIncognito(!library.incognito.enabled)} />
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
    {/if}
  {:else}
  {#if !detail}
    <div class="libbar">
      <nav class="seg" id="libviews" aria-label="Library section" bind:this={viewsEl}>
      <span class="seg-blob" class:ready={viewsThumb.ready} aria-hidden="true" style:--blob-x={`${viewsThumb.x}px`} style:--blob-w={`${viewsThumb.w}px`}></span>
      {#each ordered(menuGroups.library, menuSession.orders.library) as item (item)}
        {#if item === "playlists"}
          <button data-view="playlists" class:on={tab === "playlists"} aria-pressed={tab === "playlists"} onclick={() => open("playlists")} title="Playlists" aria-label="Playlists">
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7"
                      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h9"/><path d="M4 11h9"/>
                      <path d="M4 16h6"/><circle cx="17.5" cy="17" r="2.5"/><path d="M20 17V8.5l-3 .8"/></svg>
                  </button>
        {:else if item === "artists"}
          <button data-view="artists" class:on={tab === "artists"} aria-pressed={tab === "artists"} onclick={() => open("artists")} title="Artists" aria-label="Artists">
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7"
                      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.4"/>
                      <path d="M4.8 20c.7-3.3 3.6-5.6 7.2-5.6s6.5 2.3 7.2 5.6"/></svg>
                  </button>
        {:else if item === "albums"}
          <button data-view="albums" class:on={tab === "albums"} aria-pressed={tab === "albums"} onclick={() => open("albums")} title="Albums" aria-label="Albums">
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7"
                      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.2"/>
                      <circle cx="12" cy="12" r="2.2"/></svg>
                  </button>
        {:else if item === "songs"}
          <button data-view="songs" class:on={tab === "songs"} aria-pressed={tab === "songs"} onclick={() => open("songs")} title="Songs" aria-label="Songs">
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7"
                      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V6.5l9-2V16"/>
                      <circle cx="6.6" cy="18" r="2.4"/><circle cx="15.6" cy="16" r="2.4"/></svg>
                  </button>
        {:else if item === "favorites"}
          <button data-view="favorites" title="Liked" aria-label="Liked" class:on={tab === "favorites"} aria-pressed={tab === "favorites"} onclick={() => open("favorites")}>
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 8.6c0 4.4-8.8 9.8-8.8 9.8S3.2 13 3.2 8.6C3.2 4.5 8.7 3 12 7c3.3-4 8.8-2.5 8.8 1.6z"/></svg>
                  </button>
        {/if}
      {/each}
</nav>
    </div>
  {/if}
  {#if remoteSearching}<p class="search-status" role="status">Searching server…</p>{/if}

  {#if !detail && (hasLayouts || hasFilters)}
    {#if hasLayouts}
    <div class="liblayout">
    <div class="density" id="densityrow" hidden={layout === "list"}>
      <input type="range" id="songcols" min="2" max={columnsMax()} step="1" bind:value={columns}
        aria-label="Items per row" aria-describedby="dcolsn">
      <output class="dcolsn" id="dcolsn" for="songcols">{columns}</output>
    </div>
    <div class="libtoolright">
        <button type="button" id="compactbtn" title="Compact cards" aria-label="Compact cards"
          aria-pressed={compact} class:on={compact} hidden={layout !== "cards" || (tab === "artists" || tab === "playlists")} onclick={() => (compact = !compact)}>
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
            <rect x="3.5" y="3.5" width="9" height="9" rx="1.4"/>
            <rect x="15.2" y="3.5" width="5.3" height="4.2" rx="1.2"/>
            <rect x="15.2" y="10" width="5.3" height="2.5" rx="1.2"/>
            <rect x="3.5" y="15.2" width="5.3" height="5.3" rx="1.2"/>
            <rect x="11.3" y="15.2" width="4.3" height="5.3" rx="1.2"/>
          </svg>
          <svg data-grid="honeycomb" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
            stroke-width="1.6" stroke-linejoin="round" aria-hidden="true">
            <path d="M8 3.2l3.4 2v3.9l-3.4 2-3.4-2V5.2z"/>
            <path d="M16 3.2l3.4 2v3.9l-3.4 2-3.4-2V5.2z"/>
            <path d="M12 13l3.4 2v3.9l-3.4 2-3.4-2V15z"/>
          </svg>
          <svg data-grid="justified" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
            stroke-width="1.6" stroke-linejoin="round" aria-hidden="true">
            <rect x="3.2" y="4" width="10" height="6.4" rx="1.2"/><rect x="15" y="4" width="5.8" height="6.4" rx="1.2"/>
            <rect x="3.2" y="13.6" width="5.4" height="6.4" rx="1.2"/><rect x="10.4" y="13.6" width="10.4" height="6.4" rx="1.2"/>
          </svg>
          <svg data-grid="masonry" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
            stroke-width="1.6" stroke-linejoin="round" aria-hidden="true">
            <rect x="3.4" y="3.5" width="7.4" height="9.6" rx="1.2"/><rect x="13.2" y="3.5" width="7.4" height="5.8" rx="1.2"/>
            <rect x="3.4" y="15" width="7.4" height="5.5" rx="1.2"/><rect x="13.2" y="11.2" width="7.4" height="9.3" rx="1.2"/>
          </svg>
        </button>
        {#if hasFilters}
        <button type="button" id="filterbtn" class="chip small" aria-expanded={filtersOpen} class:on={filtersOpen} aria-controls="libfilters"
          title="Sort and refresh" aria-label="Sort" onclick={() => (filtersOpen = !filtersOpen)}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9"
            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 5v14"/><path d="m4.5 8.5 3.5-3.5 3.5 3.5"/><path d="M16 19V5"/><path d="m12.5 15.5 3.5 3.5 3.5-3.5"/></svg>
        </button>
        {/if}
    </div>
      <nav class="seg icons" id="layoutseg" aria-label="Layout" hidden={!hasLayouts} bind:this={layoutEl}>
      <span class="seg-blob" class:ready={layoutThumb.ready} aria-hidden="true" style:--blob-x={`${layoutThumb.x}px`} style:--blob-w={`${layoutThumb.w}px`}></span>
      {#each ordered(menuGroups.layout, menuSession.orders.layout) as item (item)}
        {#if item === "cards"}
          <button data-layout="cards" class:on={layout === "cards"} aria-pressed={layout === "cards"} onclick={() => setLayout("cards")} title="Cards" aria-label="Cards">
                    <!-- A card, not a square: one wide tile with a caption line under it reads as "cards"
                         at 16 px, where four 8x7 rectangles against four 7x7 squares did not. The app's
                         own button carries the same glyph. -->
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"
                      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.2" y="4" width="17.6" height="11" rx="2"/>
                      <path d="M6.4 18.4h11.2"/></svg>
                  </button>
        {:else if item === "grid"}
          <button data-layout="grid" class:on={layout === "grid"} aria-pressed={layout === "grid"} onclick={() => setLayout("grid")} title="Covers only" aria-label="Covers only">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"
                      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="3.5" width="7" height="7" rx="1.4"/>
                      <rect x="13.5" y="3.5" width="7" height="7" rx="1.4"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.4"/>
                      <rect x="13.5" y="13.5" width="7" height="7" rx="1.4"/></svg>
                  </button>
        {:else if item === "list"}
          <button data-layout="list" class:on={layout === "list"} aria-pressed={layout === "list"} onclick={() => setLayout("list")} title="List" aria-label="List">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8"
                      stroke-linecap="round" aria-hidden="true"><path d="M4 6.5h16"/><path d="M4 12h16"/><path d="M4 17.5h16"/></svg>
                  </button>
        {/if}
      {/each}
</nav>
    </div>
    {/if}
    {#if hasFilters}
    <div class="libfilters" id="libfilters">
      <select id="libsort" aria-label="Sort" title="Sort" value={libSort} onchange={(event) => setLibSort(event.currentTarget.value as LibSort)}>
        {#each SORT_ORDER as key (key)}<option value={key}>{SORT_LABELS[key]}</option>{/each}
      </select>
      <button type="button" id="libsortdir" class="chip small" class:on={dir === "desc"} aria-pressed={dir === "desc"} title="Reverse the order" aria-label="Reverse the order" onclick={() => (dir = dir === "asc" ? "desc" : "asc")}>
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{#if dir === "asc"}<path d="M12 20V5"/><path d="m6.5 11 5.5-6 5.5 6"/>{:else}<path d="M12 4v15"/><path d="m6.5 13 5.5 6 5.5-6"/>{/if}</svg>
      </button>
      <button type="button" class="chip small" disabled={library.syncing} onclick={() => void refreshLibrary()}>{library.syncing ? "Refreshing…" : "Refresh"}</button>
    </div>
    {/if}
  {/if}

  <div id="liblist">
  {#if selectionMode}
    <div class="bulkbar" role="toolbar" aria-label="Selected song actions">
      <span>{selectedIds.size} selected</span>
      <button type="button" onclick={selectAllVisible}>Select all</button>
      {#if selectedSongs.length}
        <button type="button" onclick={() => void toggleStars(selectedSongs)}>{allSelectedStarred ? "Unlike" : "Like"}</button>
        {#if keep.ready}
          <button type="button" onclick={() => allSelectedKept ? requestRemoveDownloads("selected", selectedSongs) : void keepSongs(selectedSongs)}>{allSelectedKept ? "Delete downloads" : "Download"}</button>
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
      {@const albumPinTarget = albumTarget(album.artist, album.name)}
      <div class="hero" use:observeHero>
        <div class="hart">
          {#if albumHeroArt || albumArt(album)}
            <img src={albumHeroArt || albumArt(album)} alt="" />
          {:else}
            <Cover {library} coverArt={album.coverArt} label={album.name} size={640} />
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
              class="ghost toggle-pill {album.starred ? "on" : ""}"
              aria-pressed={Boolean(album.starred)}
              onclick={() => void library.toggleStar("album", album.id)}>{album.starred ? "Unlike album" : "Like album"}</button
            >
            {#if pinsEnabled && albumPinTarget}
              <button
                type="button"
                class="ghost {isPinned("album", albumPinTarget) ? "on" : ""}"
                aria-pressed={isPinned("album", albumPinTarget)}
                title={isPinned("album", albumPinTarget) ? `Unpin ${album.name}` : `Pin ${album.name}`}
                aria-label={isPinned("album", albumPinTarget) ? `Unpin ${album.name}` : `Pin ${album.name}`}
                onclick={() => togglePin("album", albumPinTarget, !isPinned("album", albumPinTarget))}
              >{isPinned("album", albumPinTarget) ? "Unpin album" : "Pin album"}</button>
            {/if}
            {#if albumPinTarget}
              <SocialControl {library} kind="album" target={albumPinTarget} title={album.name} />
            {/if}
          </div>
        </div>
      </div>
      <div class="detaillist tracklist">
        <SongTable
          {library}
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
        <div class="hart round"><Cover {library} coverArt={artist.coverArt} label={artist.name} size={640} /></div>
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
            keptCount={keptIn(album)}
            canDownload={keep.ready}
            downloading={downloadingCollections.includes(`album:${album.id}`) || keepingAny(library.albumPreview(album).song)}
            downloaded={allKept(library.albumPreview(album).song)}
            current={player.track?.albumId === album.id}
            compact={compact}
            onopen={() => void openAlbumDetail(album.id)}
            onplay={() => void playAlbum(album)}
            onqueue={() => void playAlbum(album, true)}
            onstar={() => void library.toggleStar("album", album.id)}
            ondownload={() => keepAlbum(album)}
          />
        {/each}
      </div>
      {#if library.concertsEnabled}
        {#key artist.id}
          <Concerts artist={artist.name} load={(query) => library.concerts(query)} />
        {/key}
      {/if}
    {:else if library.playlist}
      {@const playlist = library.playlist}
      {@const canPinPlaylist = pinsEnabled && isPlaylistPinTarget(playlist.id)}
      {@const canDiscussPlaylist = isPlaylistDiscussionTarget(playlist.id)}
      <div class="hero" use:observeHero>
        <div class="hart"><Cover {library} coverArt={playlist.entry?.[0]?.coverArt} label={playlist.name} size={640} /></div>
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
            {#if canPinPlaylist}
              <button
                type="button"
                class="ghost {isPinned("playlist", playlist.id) ? "on" : ""}"
                aria-pressed={isPinned("playlist", playlist.id)}
                title={isPinned("playlist", playlist.id) ? `Unpin ${playlist.name}` : `Pin ${playlist.name}`}
                aria-label={isPinned("playlist", playlist.id) ? `Unpin ${playlist.name}` : `Pin ${playlist.name}`}
                onclick={() => togglePin("playlist", playlist.id, !isPinned("playlist", playlist.id))}
              >{isPinned("playlist", playlist.id) ? "Unpin playlist" : "Pin playlist"}</button>
            {/if}
            {#if canDiscussPlaylist}
              <SocialControl {library} kind="playlist" target={playlist.id} title={playlist.name} />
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
          {library}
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
          onaction={(song, index, opener, point, hold) => menuFor(song, (playlist.entry ?? []).indexOf(shown[index] ?? song), opener, point, hold)}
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
    <div class={layout === "list" ? "songtable" : layout === "grid" ? "covergrid album-cover-grid" : "songgrid"} data-style={gridStyle}>
      {#each orderedAlbums as album, index (album.id)}
        {#if layout === "grid"}
          <button type="button" class="covercell" class:playing={player.track?.albumId === album.id} data-id={album.id} title={album.name} aria-label={`${album.name} — open album`} onclick={() => void openAlbumDetail(album.id)}>
            <span class="coverart"><Cover {library} coverArt={album.coverArt} label={album.name} /></span>
            {#if album.starred}<span class="marks" aria-hidden="true"><span class="mark like">♥</span></span>{/if}
            <span class="covername"><b>{album.name}</b></span>
          </button>
        {:else}
          <AlbumCard
            {library}
            {album}
            {index}
            row={layout === "list"}
            {compact}
            starred={Boolean(album.starred)}
            keptCount={keptIn(album)}
            canDownload={keep.ready}
            downloading={downloadingCollections.includes(`album:${album.id}`) || keepingAny(library.albumPreview(album).song)}
            downloaded={allKept(library.albumPreview(album).song)}
            current={player.track?.albumId === album.id}
            onopen={() => void openAlbumDetail(album.id)}
            onplay={() => void playAlbum(album)}
            onqueue={() => void playAlbum(album, true)}
            onstar={() => void library.toggleStar("album", album.id)}
            ondownload={() => keepAlbum(album)}
          />
        {/if}
      {/each}
    </div>
    {#if searching && !orderedAlbums.length && !remoteSearching}<p class="hint">No albums match your search.</p>{/if}
    {#if library.loadingAlbums}
      <p class="hint">Loading…</p>
    {:else if !library.albumsDone && !searching}
      <button type="button" class="chip small" onclick={() => void library.loadAlbums()}>Show more</button>
    {/if}
  {:else if tab === "songs" || tab === "favorites"}
    {#if layout !== "list" && orderedSongs.length}
      {@render songWall()}
    {:else}
      <div class="detaillist tracklist">
        <SongTable
          {library}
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
    {@const indexed = artistIndex.length > 1 && filteredArtists.length > 8}
    <div class:indexed class={layout === "grid" ? "covergrid" : layout === "cards" ? "songgrid" : "artist-list"}>
      {#each filteredArtists as artist, i (artist.id)}
        {@const count = artist.albumCount ?? artist.album?.length ?? 0}
        <button type="button" id={"artist-" + i} class="artist-tile" class:covercell={layout === "grid"}
          aria-label={artist.name} onclick={() => void openArtistDetail(artist.id)}>
          <span class="artist-photo" class:coverart={layout === "grid"}><Cover {library} coverArt={artist.coverArt} label={artist.name} /></span>
          {#if layout !== "grid"}
            <span class="artist-copy"><b>{artist.name}</b><small>{countLabel(count, "album")}</small></span>
          {/if}
        </button>
      {/each}
    </div>
    {#if indexed}
      <nav class="artist-index" aria-label="Jump to artist" onpointerdown={scrubArtists} onpointermove={scrubArtists}>
        {#each artistIndex as [letter, i] (letter)}
          <button type="button" onclick={() => jumpArtist(i)}>{letter}</button>
        {/each}
      </nav>
    {/if}
  {:else if tab === "playlists"}
    {#if creatingPlaylist}
      <form class="newlist" onsubmit={makePlaylist}>
        <input type="text" bind:value={newName} placeholder="Playlist name" aria-label="New playlist name"
          autocomplete="off" autocorrect="off" enterkeyhint="done" use:focusName />
        <button type="submit" class="chip small" disabled={!newName.trim() || playlistMutationBusy}>Create</button>
        <button type="button" class="chip small" disabled={playlistMutationBusy} onclick={() => creatingPlaylist = false}>Cancel</button>
      </form>
    {:else}
      <button type="button" class="create-playlist" onclick={() => creatingPlaylist = true}>
        <span aria-hidden="true">+</span> New playlist
      </button>
    {/if}
    {#if library.playlistsError}<p class="hint" role="status">{library.playlistsError}</p>{/if}
    {#if !library.playlists.length && !library.loadingPlaylists && !library.playlistsError}
      <p class="hint" role="status">No playlists on this server yet.</p>
    {/if}
    {#if searching && !filteredPlaylists.length}<p class="hint">No playlists match your search.</p>{/if}
    <PlaylistCollection onplay={(id, shuffle) => void playPlaylist(id, shuffle)} {library} {keep} playlists={filteredPlaylists} {layout} {gridStyle} {downloadingCollections} onopen={(id) => void openPlaylistDetail(id)} ondownload={(id) => void downloadCollection("playlist", id)} />
  {:else if tab === "kept"}
    {#if keep.error}
      <!-- A shell without the keep commands says so, rather than drawing an empty folder that
           looks like a person kept nothing. -->
      <p class="hint">{keep.error}</p>
    {:else if keep.rows.length}
      {#if layout !== "list" && orderedSongs.length}
        {@render songWall()}
      {:else}
      <div class="detaillist tracklist">
        <SongTable
          {library}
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
          ondownload={(song) => requestRemoveDownloads("one", [song])}
          onremove={(index) => {
            const song = sortSongs(keptSongs, sort, dir)[index];
            if (song) requestRemoveDownloads("one", [song]);
          }}
        />
      </div>
      {/if}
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
  .song-cover-grid .covercell { -webkit-touch-callout: none; user-select: none; }
  .song-cover-grid .covercell[aria-pressed="true"] { outline: 3px solid var(--accent); outline-offset: -3px; }
  .indexed { margin-right: 26px; }
  .artist-index {
    position: fixed;
    z-index: 9;
    right: 2px;
    top: max(22%, calc(env(safe-area-inset-top, 0px) + 80px));
    bottom: calc(var(--nav-h, 58px) + var(--safe-b, 0px) + 12px);
    display: flex;
    flex-direction: column;
    justify-content: center;
    touch-action: none;
    user-select: none;
  }
  :global(body.hasplayer) .artist-index { bottom: calc(var(--nav-h, 58px) + var(--safe-b, 0px) + 124px); }
  .artist-index button {
    flex: 1;
    font-size: 11px;
    font-weight: 700;
    padding: 0;
    min-height: 0;
    width: 30px;
    color: var(--accent);
    background: none;
    border: none;
  }
  .artist-tile {
    display: grid;
    align-items: center;
    min-width: 0;
    gap: 8px;
    padding: 8px;
    text-align: left;
    color: var(--text);
    background: var(--panel);
    border-radius: 12px;
    border: 1px solid var(--line);
    scroll-margin-top: calc(var(--hdr, 78px) + 10px);
  }
  .artist-list .artist-tile { grid-template-columns: 44px minmax(0, 1fr); width: 100%; margin-bottom: 5px; gap: 12px; }
  .artist-photo, .artist-copy { display: block; min-width: 0; }
  .artist-photo :global(.acover) { width: 100%; height: 100%; }
  .artist-copy b, .artist-copy small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .artist-copy b { font-size: 14px; }
  .artist-copy small { color: var(--dim); font-size: 12px; }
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
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    padding: calc(env(safe-area-inset-top, 0px) + 2px) 0 6px;
    background: var(--bg);
    box-shadow: 16px 0 var(--bg), -16px 0 var(--bg);
  }
  /* While the compact player is docked at the top, the sticky header parks under it
     instead of sliding behind the bar. */
  :global(:root[data-playerpos="top"] body:has(#player.on)) .library-header {
    top: calc(118px + env(safe-area-inset-top, 0px));
  }
  /* Art behind the page: the page owns the wash from the status bar down. Scroll the title
     with the content instead of painting an opaque bar across the art. */
  :global(:root[data-bgart="on"]) .library-header {
    position: static;
    background: transparent;
    box-shadow: none;
  }

  .library-heading { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .heading-text { container-type: inline-size; flex: 1; min-width: 0; display: flex; align-items: baseline; gap: 8px; }
  .heading-text h1 {
    margin: 0;
    min-width: 0;
    font-size: 32px;
    font-weight: 750;
    line-height: 1.12;
    letter-spacing: -1.1px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .title-count { flex: none; color: var(--dim); font-size: 13px; white-space: nowrap; }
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
  .pins-pop {
    box-sizing: border-box;
    min-width: 0;
    padding: 0 0 10px;
    border-bottom: 1px solid var(--line);
  }
  .header-button.active { color: var(--accent); }
  .player-shell .libbar { position: relative; flex-wrap: nowrap; }
  .player-shell .liblayout .libtoolright #filterbtn {
    position: static;
    transform: none;
    margin: 0;
    order: 99;
    width: 32px;
    min-width: 32px;
    height: 32px;
    min-height: 0;
    padding: 0;
    display: grid;
    place-items: center;
    border-radius: 999px;
    background: var(--panel);
    border: 1px solid var(--line);
    color: var(--dim);
  }
  .player-shell .liblayout .libtoolright #filterbtn.on {
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    border-color: color-mix(in srgb, var(--accent) 55%, transparent);
    box-shadow: none;
  }
  @media (max-width: 360px) {
    .library-heading { gap: 4px; }
    .heading-text { gap: 4px; }
    .heading-text h1 { font-size: 26px; letter-spacing: -.8px; }
    .title-count { font-size: 11px; }
    .player-shell .libbar { gap: 6px; }
    .player-shell .libbar #libviews { gap: 2px; }
    .player-shell .libbar #libviews button { width: 40px; min-width: 40px; }
  }
  @container (max-width: 220px) {
    .heading-text h1 { font-size: clamp(20px, 16cqw, 27px); letter-spacing: -.6px; }
    .heading-text .title-count { font-size: 11px; }
  }
  @media (max-width: 430px) {
    .heading-text { flex-direction: column; justify-content: center; gap: 1px; }
    .heading-text .title-count { line-height: 1.15; }
  }
  .detail-heading .heading-text h1 { font-size: 21px; letter-spacing: -.35px; }
  .library-heading .detail-back {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 40px;
    margin: 0;
    padding: 0 12px 0 10px;
    border-radius: 999px;
    background: var(--panel);
    border: 1px solid var(--line);
    color: var(--text);
    font-size: 13px;
    font-weight: 600;
  }
  .library-heading .detail-back:hover {
    background: var(--panel2);
  }
  @media (max-width: 760px) {
    .library-heading .detail-back {
      width: 40px;
      padding: 0;
      border-radius: 50%;
    }
    .library-heading .detail-back-label {
      position: absolute;
      width: 1px;
      height: 1px;
      margin: -1px;
      padding: 0;
      overflow: hidden;
      clip: rect(0 0 0 0);
      clip-path: inset(50%);
      white-space: nowrap;
      border: 0;
    }

    /* The phone layout row is one line of three matched surfaces: the density pill on
       the left, the three layout segments in the centre, and the compact-cards circle on
       the right. A symmetric grid keeps the segments on the page's centre line. */
    .player-shell .liblayout {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
      align-items: center;
      column-gap: 8px;
      min-height: 40px;
      margin: 0 0 12px;
    }
    .player-shell .liblayout .density {
      grid-column: 1;
      grid-row: 1;
      position: static;
      transform: none;
      justify-self: start;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 40px;
      padding: 0 10px;
      border: 1px solid var(--line);
      border-radius: 999px;
      background: var(--panel);
    }
    .player-shell .liblayout .density input[type="range"] {
      width: 56px;
      height: 32px;
      margin: 0;
    }
    .player-shell .liblayout .density input[type="range"]::-webkit-slider-runnable-track {
      height: 4px;
      border: 0;
      background: var(--line);
    }
    .player-shell .liblayout .density input[type="range"]::-moz-range-track {
      height: 4px;
      border: 0;
      background: var(--line);
    }
    .player-shell .liblayout .dcolsn {
      min-width: 14px;
      padding: 0;
      border: 0;
      border-radius: 0;
      background: transparent;
      font-size: 12px;
      line-height: 1;
    }
    .player-shell .liblayout #layoutseg {
      grid-column: 2;
      grid-row: 1;
      position: static;
      transform: none;
      justify-self: center;
    }
    .player-shell .liblayout .libtoolright {
      grid-column: 3;
      grid-row: 1;
      position: static;
      transform: none;
      justify-self: end;
    }
    .player-shell .liblayout .libtoolright #compactbtn,
    .player-shell .liblayout .libtoolright #gridstylebtn,
    .player-shell .liblayout .libtoolright #filterbtn {
      width: 40px;
      min-width: 40px;
      height: 40px;
    }
  }
  @media (max-width: 400px) and (min-width: 345px) {
    .player-shell .liblayout .density input[type="range"] { width: 44px; }
  }
  @media (max-width: 344px) {
    .player-shell .liblayout { column-gap: 6px; }
    .player-shell .liblayout .density { padding: 0 8px; }
    .player-shell .liblayout .density input[type="range"] { width: 34px; }
  }
  @media (max-width: 760px) {
    .player-shell :global(.hero) { display: flex; flex-direction: column; align-items: center; gap: 18px; padding: 10px 0 16px; }
    .player-shell :global(.hero .hart) { width: min(56vw, 240px); height: auto; aspect-ratio: 1; border-radius: var(--card-radius, 12px); }
    .player-shell :global(.hero .hmeta) { text-align: center; width: 100%; flex: none; }
    .player-shell :global(.hero .kicker) { display: none; }
    .player-shell :global(.hero h3) { margin: 0; font-size: 26px; }
    .player-shell :global(.hero .hacts), .player-shell :global(.hero .hedit) { justify-content: center; }
  }
  .player-shell :global([data-beside-player]) {
    box-sizing: border-box;
    justify-self: start;
    align-self: start;
    width: var(--dock-width);
    min-width: 0;
    max-width: var(--dock-width);
    min-height: var(--dock-height);
    translate: var(--dock-x) 0;
  }
  .player-shell :global(.songcard[data-beside-player] > .thumb) {
    height: var(--dock-art);
    aspect-ratio: auto;
  }
  .player-shell :global(.songtable .songrow[data-beside-player] .rowacts),
  .player-shell :global(.songtable .songrow[data-beside-player] .playlist-actions) { gap: 0; }
  .player-shell :global(.songtable .songrow[data-beside-player] :is(.rowacts,.playlist-actions) button) {
    min-width: 28px; width: 28px; padding-inline: 0;
  }
  .player-shell :global(.libbar[data-beside-player] #libviews) { min-width: 0; flex: 1; }
  .player-shell :global(.libbar[data-beside-player] #libviews button) { min-width: 0; flex: 1; padding: 0; }
  .player-shell :global(.sheet-body [data-beside-player].seg) { flex-wrap: wrap; }
  .player-shell :global(.hero[data-beside-player] .hart) { max-width: 100%; }
  .activity-list { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0; min-width: 0; }
  .activity-row { display: flex; align-items: center; gap: 12px; border-bottom: 1px solid var(--line); padding: 12px 0; }
  .activity-art { width: 58px; flex: 0 0 58px; padding: 0; border: 0; background: transparent; }
  .activity-copy { flex: 1; min-width: 0; display: grid; gap: 2px; }
  .activity-copy b, .activity-copy span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .activity-copy span, .activity-copy small { color: var(--dim); }
  .search-status { color: var(--dim); font-size: 12px; margin: 0; }
  .player-destinations {
    display: flex; justify-content: space-evenly;
    position: relative;
    height: 100%;
    padding: 2px;
    transition: opacity .2s ease;
  }
  .player-destinations button {
    position: relative; z-index: 1;
    display: flex; flex: 1; min-width: 0;
    flex-direction: column; align-items: center; justify-content: center; gap: 3px;
    border: 0; background: none; color: var(--dim);
    font: inherit; font-size: 11px; font-weight: 600;
  }
  .nav-thumb {
    position: absolute; top: 2px; bottom: 2px; left: 0;
    z-index: 0; width: var(--thumb-w, 0px); pointer-events: none;
    transform: translateX(var(--thumb-x, 0px)); opacity: 0;
    border-radius: 999px;
    background: linear-gradient(180deg, color-mix(in srgb, var(--panel2) 72%, transparent), color-mix(in srgb, var(--panel) 58%, transparent));
    border: 1px solid color-mix(in srgb, #fff 20%, transparent);
    box-shadow: 0 4px 14px -6px #000b, inset 0 1px 0 color-mix(in srgb, #fff 22%, transparent);
    -webkit-backdrop-filter: blur(16px) saturate(1.5);
    backdrop-filter: blur(16px) saturate(1.5);
    transition: transform .42s cubic-bezier(.34,1.56,.64,1), width .34s cubic-bezier(.34,1.56,.64,1), opacity .18s ease;
  }
  .nav-thumb.ready { opacity: 1; }
  .player-destinations svg { width: 24px; height: 24px; flex: 0 0 24px; }
  .player-destinations .active { color: var(--accent-text, var(--accent)); }
  .header-button:active, .player-destinations button:active { opacity: .65; }
  .nav-mini {
    display: none;
    position: fixed; left: 10px; bottom: calc(44px + var(--safe-b, 0px)); z-index: 85;
    width: 44px; height: 44px; min-width: 44px; min-height: 44px; padding: 0;
    place-items: center; border-radius: 50%;
    border: 1px solid color-mix(in srgb, #fff 20%, var(--line));
    background: color-mix(in srgb, var(--panel) 68%, transparent);
    color: var(--text);
    -webkit-backdrop-filter: blur(18px) saturate(1.5);
    backdrop-filter: blur(18px) saturate(1.5);
    box-shadow: 0 8px 22px -10px #000c, inset 0 1px 0 color-mix(in srgb, #fff 24%, transparent);
  }
  :global(:root[data-nav-minimized="on"]) .nav-mini { display: grid; animation: nav-mini-in .22s ease-out; }

  @keyframes nav-mini-in {
    from { opacity: 0; transform: translateY(8px) scale(.9); }
    to { opacity: 1; transform: none; }
  }
  @media (prefers-reduced-motion: reduce) {
    .nav-thumb { transition: none; }
    :global(:root[data-nav-minimized="on"]) .nav-mini { animation: none; }
  }
  /* A phone bar is icons only: shorter than the labelled dock, with the label kept in the
     accessibility tree so the buttons still announce their destination. */
  @media (max-width: 760px) {
    .player-destinations button { gap: 0; }
    .player-destinations .dest-label {
      position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
      overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%);
      white-space: nowrap; border: 0;
    }
  }

  @media (min-width: 761px) and (hover:hover) {
    .player-destinations button { flex-direction: row; gap: 8px; font-size: 14px; }
  }

  /* Follow-style toggle pill: the pressed state keeps a compact check badge and a softer fill. */
  .hacts .ghost.toggle-pill {
    display: inline-flex; align-items: center; gap: 7px;
    min-height: 40px; padding: 0 16px; border-radius: 999px;
    transition: padding .24s ease, gap .24s ease, background .24s ease, border-color .24s ease, color .24s ease;
  }
  .hacts .ghost.toggle-pill.on {
    padding: 0 13px 0 8px;
    color: var(--accent-text, var(--accent));
    border-color: color-mix(in srgb, var(--accent) 45%, var(--line));
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }
  .hacts .ghost.toggle-pill.on::before {
    content: "✓";
    display: grid; place-items: center;
    width: 22px; height: 22px; border-radius: 50%;
    background: var(--accent); color: var(--accent-ink, #08110d);
    font-size: 12px; font-weight: 800;
    animation: toggle-check-flash .7s ease-out;
  }
  @keyframes toggle-check-flash {
    0% { transform: scale(.5); opacity: .2; box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent) 55%, transparent); }
    55% { transform: scale(1.08); opacity: 1; box-shadow: 0 0 0 8px transparent; }
    100% { transform: none; opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .hacts .ghost.toggle-pill, .hacts .ghost.toggle-pill.on::before { transition: none; animation: none; }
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

  /* `.hero .hart` is the host's own 208 px / 132 px (player.css): an override here was making
     the detail cover smaller than the host's at both widths. */
  .hart.round {
    border-radius: 50%;
    overflow: hidden;
  }

  /* The playlist's own writes, under its Play and Keep row: rename and "add the playing song". */
  .hedit,
  .hrename,
  .newlist {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .hedit {
    margin-top: 8px;
  }

  .create-playlist {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    width: 100%;
    min-height: 44px;
    margin-bottom: 12px;
    border-radius: 12px;
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 9%, var(--panel));
    border: 1px solid color-mix(in srgb, var(--accent) 25%, transparent);
    font-weight: 600;
  }
  .create-playlist span { font-size: 22px; font-weight: 400; }
  form.newlist input { flex-basis: 100%; font-size: 16px; }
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
  .song-action-scrim.song-action-pop {
    align-items: flex-start;
    justify-content: flex-start;
    padding: 0;
    background: #0006;
    backdrop-filter: none;
  }
  .song-action-sheet.song-action-menu {
    position: fixed;
    width: min(248px, calc(100vw - 16px));
    max-height: min(70vh, 560px);
    gap: 4px;
    padding: 8px;
    border-radius: 12px;
    box-shadow: 0 12px 32px #0008;
    overscroll-behavior: contain;
  }
  .song-action-menu.placing { opacity: 0; }
  .song-action-menu.held {
    width: min(276px, calc(100vw - 16px));
    padding: 10px;
    border-radius: 18px;
    background: color-mix(in srgb, var(--panel) 86%, transparent);
    -webkit-backdrop-filter: blur(24px) saturate(1.35);
    backdrop-filter: blur(24px) saturate(1.35);
    border-color: color-mix(in srgb, #fff 18%, var(--line));
    box-shadow: 0 24px 60px -16px #000e, inset 0 1px 0 color-mix(in srgb, #fff 20%, transparent);
  }
  .song-action-preview {
    display: grid;
    gap: 10px;
    padding: 8px 8px 12px;
    margin: 0 0 4px;
    border-radius: 12px;
    background: linear-gradient(180deg, color-mix(in srgb, var(--panel2) 74%, transparent), color-mix(in srgb, var(--panel) 66%, transparent));
    border: 1px solid color-mix(in srgb, #fff 12%, var(--line));
    transform-origin: center bottom;
    animation: sap-lift .28s cubic-bezier(.2,.9,.25,1.12);
  }
  .sap-art {
    width: 100%;
    height: 112px;
    border-radius: 9px;
    overflow: hidden;
    box-shadow: 0 12px 26px -12px #000c;
  }
  .sap-art :global(.acover) {
    width: 100%;
    height: 100%;
    aspect-ratio: auto;
    border-radius: 0;
  }
  .sap-meta { display: grid; gap: 2px; min-width: 0; padding: 0 2px; }
  .sap-meta b, .sap-meta span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sap-meta b { font-size: 13.5px; }
  .sap-meta span { color: var(--dim); font-size: 11.5px; }
  @keyframes sap-lift {
    from { opacity: 0; transform: translateY(8px) scale(.94); }
    to { opacity: 1; transform: none; }
  }
  @media (prefers-reduced-motion: reduce) { .song-action-preview { animation: none; } }
  .song-action-sheet.song-action-menu > button {
    min-height: 40px;
    padding: 8px 10px;
    border: 0;
    border-radius: 8px;
    background: transparent;
  }
  .song-action-links {
    display: flex;
    gap: 4px;
    padding-bottom: 6px;
    margin-bottom: 2px;
    border-bottom: 1px solid var(--line);
  }
  .song-action-links > button {
    flex: 1 1 0;
    min-height: 40px;
    padding: 0;
    display: grid;
    place-items: center;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--panel2);
    color: var(--text);
  }
  .song-action-links > button:hover,
  .song-action-links > button:focus-visible {
    border-color: var(--accent);
    color: var(--accent);
  }
  .song-action-sheet.song-action-menu > button:hover,
  .song-action-sheet.song-action-menu > button:focus-visible {
    background: var(--panel2);
  }
  .song-action-sheet > button span { float: right; color: var(--dim); font-size: 12px; }
  .song-action-sheet > button:active,
  .bulkbar button:active { transform: scale(.98); }
  #btn-shuffle, #btn-shuffle-mobile { touch-action: manipulation; -webkit-touch-callout: none; user-select: none; }
  .shuffle-reason { margin: 2px 3px 0; color: var(--dim); font-size: 12px; }
  .shuffle-rules > button:disabled { opacity: .45; }
  .confirm-sheet { gap: 12px; }
  .confirm-message { margin: 0; font-size: 14.5px; line-height: 1.45; font-weight: 600; }
  .confirm-sheet .confirm-actions { display: flex; gap: 8px; justify-content: flex-end; }
  .confirm-sheet .confirm-actions button {
    flex: 0 0 auto;
    min-height: 40px;
    padding: 8px 15px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--panel2);
    color: var(--text);
    font: inherit;
    font-size: 13px;
  }
  .confirm-sheet .confirm-actions .destructive {
    color: #ffb3b3;
    border-color: color-mix(in srgb, #ff6f91 45%, var(--line));
  }
  :global(.covergrid .covercell .coverart .acover) {
    width: 100%; height: 100%; aspect-ratio: auto; border-radius: inherit;
  }
  :global(.covergrid .covercell .coverart .acover .cover) {
    width: 100%; height: 100%; object-fit: cover;
  }
</style>
