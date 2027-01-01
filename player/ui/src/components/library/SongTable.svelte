<script lang="ts">
  /* The host's song table: one header, one grid, the rows under it.
   *
   * `songHead()` in `web/js/library.js` is the shape reproduced here — the same eight columns in
   * the same order, each sortable through the same `.hcell` button so the active column and its
   * arrow come from the stylesheet rather than from a second set of styles.
   */
  import type { Song } from "../../lib/subsonic";
  import type { Library } from "../../lib/library/store.svelte";
  import { socialPreferences } from "../../lib/app/socialPrefs.svelte";
  import { headState, sortSongEntries, type SongSortKey, type SortDir } from "../../lib/library/sort";
  import SongRow from "./SongRow.svelte";

  /** What a row may say about a song's kept copy: any store that can answer these three. */
  export interface KeepView {
    readonly available: boolean;
    has(id: string): boolean;
    stateOf(id: string): "queued" | "downloading" | "error" | null;
  }

  interface Props {
    songs: Song[];
    covers?: Record<string, string>;
    currentId?: string | null;
    playing?: boolean;
    sort: SongSortKey;
    dir: SortDir;
    starred?: ReadonlySet<string>;
    offline?: KeepView | null;
    onsort: (key: SongSortKey) => void;
    onplay: (index: number) => void;
    onopenalbum?: (song: Song, index: number) => void;
    onqueue: (index: number) => void;
    onstar: (song: Song) => void;
    ondownload: (song: Song) => void;
    selected?: ReadonlySet<string>;
    selectionMode?: boolean;
    onselect?: (song: Song) => void;
    onaction?: (song: Song, sourceIndex: number, opener: HTMLElement, point?: { x: number; y: number }, hold?: boolean) => void;
    /** Present where a row can be dropped from the list it is shown in. */
    onremove?: (index: number) => void;
    empty?: string;
    canStar?: boolean;
    /** Supplies server capabilities and the member's pins; absent means no pin controls. */
    library?: Library;
  }

  let {
    songs,
    covers = {},
    currentId = null,
    playing = false,
    sort,
    dir,
    starred = new Set<string>(),
    offline = null,
    onsort,
    onplay,
    onopenalbum,
    onqueue,
    onstar,
    ondownload,
    selected = new Set<string>(),
    selectionMode = false,
    onselect,
    onaction,
    onremove,
    empty = "Nothing here yet.",
    canStar = true,
    library,
  }: Props = $props();

  const canPin = $derived(Boolean(library?.pinsSupported) && socialPreferences.enabled);

  function pinned(song: Song): boolean {
    return Boolean(library?.pins.some((pin) => pin.kind === "track" && pin.target === song.id));
  }

  function togglePin(song: Song): void {
    const enabled = !pinned(song);
    void library?.togglePin("track", song.id, enabled).catch(() => {});
  }

  const orderedEntries = $derived(sortSongEntries(songs, sort, dir));
  const ordered = $derived(orderedEntries.map((entry) => entry.song));
  const time = $derived(headState("duration", sort, dir));
  const cells: { key: SongSortKey; label: string; cls: string }[] = [
    { key: "title", label: "Title", cls: "h-title" },
    { key: "artist", label: "Artist", cls: "" },
    { key: "album", label: "Album", cls: "" },
  ];
</script>

<div class="songtable">
  <div class="songhead" role="row">
    <span>#</span><span></span>
    {#each cells as cell (cell.key)}
      {@const state = headState(cell.key, sort, dir)}
      <button
        type="button"
        class="hcell {cell.cls} {state.active ? "on" : ""}"
        data-sort={cell.key}
        aria-label={`Sort by ${cell.label.toLowerCase()}${state.active ? (dir === "asc" ? ", ascending" : ", descending") : ""}`}
        title={`Sort by ${cell.label.toLowerCase()}`}
        onclick={() => onsort(cell.key)}
      >
        {cell.label}{#if state.arrow}<i class="harrow">{state.arrow}</i>{/if}
      </button>
    {/each}
    <span class="h-votes"></span>
    <button
      type="button"
      class="hcell h-time {time.active ? "on" : ""}"
      data-sort="duration"
      aria-label={`Sort by time${time.active ? (dir === "asc" ? ", ascending" : ", descending") : ""}`}
      title="Sort by time"
      onclick={() => onsort("duration")}
    >
      Time{#if time.arrow}<i class="harrow">{time.arrow}</i>{/if}
    </button>
    <span></span>
  </div>

  {#if ordered.length}
    <!-- No key on the song id: a playlist may list the same song twice, and a keyed each with
         duplicate keys drops the extra rows rather than drawing them. -->
    {#each ordered as song, index}
      <SongRow
        {song}
        {index}
        {library}
        art={covers[song.coverArt || song.albumId || ""] ?? ""}
        {playing}
        {canStar}
        canDownload={offline?.available ?? false}
        current={song.id === currentId}
        starred={starred.has(song.id)}
        kept={offline?.has(song.id) ?? false}
        busy={offline?.stateOf(song.id) ?? null}
        selected={selected.has(song.id)}
        {selectionMode}
        onplay={() => onplay(index)}
        onopenalbum={onopenalbum ? () => onopenalbum(song, index) : undefined}
        onqueue={() => onqueue(index)}
        onstar={() => onstar(song)}
        ondownload={() => ondownload(song)}
        onremove={onremove ? () => onremove(index) : undefined}
        onselect={onselect ? () => onselect(song) : undefined}
        onaction={onaction ? (opener, point, hold) => onaction(song, orderedEntries[index]?.sourceIndex ?? -1, opener, point, hold) : undefined}
        {canPin}
        pinned={pinned(song)}
        onpin={() => togglePin(song)}
      />
    {/each}
  {:else}
    <div class="empty">{empty}</div>
  {/if}
</div>
