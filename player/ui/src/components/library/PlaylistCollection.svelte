<script lang="ts">
  import type { Library } from "../../lib/library/store.svelte";
  import type { KeepStore } from "../../lib/keep/store.svelte";
  import { socialPreferences } from "../../lib/app/socialPrefs.svelte";
  import { isPlaylistPinTarget } from "../../lib/hardly/albumTarget";
  import type { Playlist, Song } from "../../lib/subsonic";
  import { SVG } from "../../lib/ui/icons";
  import { collectionHold } from "./collectionHold";
  import CollectionMenu from "./CollectionMenu.svelte";
  import Cover from "../Cover.svelte";

  interface Props {
    library: Library;
    keep: KeepStore;
    playlists: Playlist[];
    layout: "cards" | "grid" | "list";
    gridStyle: "std" | "hex" | "mosaic" | "honeycomb" | "justified" | "masonry";
    downloadingCollections: string[];
    onopen: (id: string) => void;
    onplay: (id: string, shuffle: boolean) => void;
    ondownload: (id: string) => void;
  }

  let { library, keep, playlists, layout, gridStyle, downloadingCollections, onopen, onplay, ondownload }: Props = $props();
  let menu = $state<{ opener: HTMLButtonElement; playlist: Playlist } | null>(null);
  const COLLAGE_STEPS = [12, 9, 8, 6, 4, 3, 2, 1];

  function observePlaylist(node: HTMLElement, playlist: Playlist) {
    let summary = playlist;
    if (!("IntersectionObserver" in window)) {
      library.ensurePlaylistPreview(summary);
      return { update(next: Playlist) { summary = next; library.ensurePlaylistPreview(summary); } };
    }
    let visible = false;
    const observer = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
      if (visible) library.ensurePlaylistPreview(summary);
    }, { rootMargin: "160px" });
    observer.observe(node);
    return {
      update(next: Playlist) {
        summary = next;
        if (visible) library.ensurePlaylistPreview(summary);
      },
      destroy() { observer.disconnect(); },
    };
  }

  function initials(name: string): string {
    return name.trim().split(/\s+/).slice(0, 2).map((word) => word[0] || "").join("").toUpperCase() || "♫";
  }

  function tracks(playlist: Playlist): Song[] | undefined {
    return library.playlistPreview(playlist)?.entry;
  }

  function art(playlist: Playlist): { id: string; label: string }[] {
    const covers = new Map<string, string>();
    for (const song of tracks(playlist) ?? []) {
      if (song.coverArt && !covers.has(song.coverArt)) covers.set(song.coverArt, song.album || song.title);
      if (covers.size >= 12) break;
    }
    if (!covers.size && playlist.coverArt) covers.set(playlist.coverArt, playlist.name);
    const limit = layout === "list" ? 4 : 12;
    const count = COLLAGE_STEPS.find((step) => step <= limit && step <= covers.size) ?? 0;
    return [...covers.entries()].slice(0, count).map(([id, label]) => ({ id, label }));
  }

  function count(playlist: Playlist): number | undefined {
    return playlist.songCount ?? tracks(playlist)?.length;
  }

  function keptCount(playlist: Playlist): number | undefined {
    const songs = tracks(playlist);
    if (!songs || (playlist.songCount !== undefined && songs.length !== playlist.songCount)) return undefined;
    return songs.filter((song) => keep.has(song.id)).length;
  }

  function allKept(playlist: Playlist): boolean {
    const total = count(playlist);
    return total !== undefined && total > 0 && keptCount(playlist) === total;
  }

  function downloading(playlist: Playlist): boolean {
    return downloadingCollections.includes(`playlist:${playlist.id}`) ||
      (tracks(playlist) ?? []).some((song) => keep.keeping(song.id));
  }

  function canPin(playlist: Playlist): boolean {
    return library.pinsSupported && socialPreferences.enabled && isPlaylistPinTarget(playlist.id);
  }

  function pinned(playlist: Playlist): boolean {
    return library.pins.some((pin) => pin.kind === "playlist" && pin.target === playlist.id);
  }

  function togglePin(playlist: Playlist): void {
    menu = null;
    void library.togglePin("playlist", playlist.id, !pinned(playlist)).catch(() => {});
  }
</script>

{#snippet collage(playlist: Playlist)}
  {@const covers = art(playlist)}
  <div class="collage c{covers.length || 1}" aria-hidden="true">
    {#each covers as cover (cover.id)}
      <i><Cover {library} coverArt={cover.id} label={cover.label} /></i>
    {:else}
      <i class="ph">{initials(playlist.name)}</i>
    {/each}
  </div>
{/snippet}

{#snippet subtitle(playlist: Playlist)}
  {@const total = count(playlist)}
  {@const kept = keptCount(playlist)}
  {#if total !== undefined}
    {total} song{total === 1 ? "" : "s"}{#if kept !== undefined && kept > 0} · {kept}/{total} offline{/if}
  {:else}
    Songs
  {/if}
{/snippet}

{#snippet pin(playlist: Playlist, showLabel: boolean)}
  {#if canPin(playlist)}
    <button
      type="button"
      class="pincontrol"
      class:on={pinned(playlist)}
      title={pinned(playlist) ? `Unpin ${playlist.name}` : `Pin ${playlist.name}`}
      aria-label={pinned(playlist) ? `Unpin ${playlist.name}` : `Pin ${playlist.name}`}
      aria-pressed={pinned(playlist)}
      onclick={(event) => { event.stopPropagation(); togglePin(playlist); }}
    >
      <svg viewBox="0 0 24 24" width="19" height="19" fill={pinned(playlist) ? "currentColor" : "none"} stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.8l-1.8-.9A2 2 0 0 1 15 10.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>
      {#if showLabel}{pinned(playlist) ? "Unpin" : "Pin"}{/if}
    </button>
  {/if}
{/snippet}

{#snippet download(playlist: Playlist, showLabel: boolean)}
  {@const held = allKept(playlist)}
  {@const busy = downloading(playlist)}
  <button
    type="button"
    class="sdl"
    title={held ? "Available offline" : busy ? "Downloading…" : "Download playlist for offline"}
    aria-label={held ? `Available offline: ${playlist.name}` : `Download ${playlist.name} for offline`}
    aria-busy={busy}
    disabled={!keep.ready || busy || held || count(playlist) === 0}
    onclick={() => { menu = null; ondownload(playlist.id); }}
  >
    {#if held}
      <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>
    {:else}
      <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/></svg>
    {/if}
    {#if showLabel}{held ? "Available offline" : busy ? "Downloading…" : "Download"}{/if}
  </button>
{/snippet}

{#snippet actions(playlist: Playlist, showLabel = false)}
  {#each [false, true] as shuffle (shuffle)}
    {@const label = shuffle ? "Shuffle" : "Play"}
    <button type="button" title={label} aria-label={`${label} ${playlist.name}`}
      disabled={count(playlist) === 0} onclick={() => { menu = null; onplay(playlist.id, shuffle); }}>
      {@html shuffle ? SVG.shuffle(18) : SVG.play(20)}
      {#if showLabel}{label}{/if}
    </button>
  {/each}
  {@render download(playlist, showLabel)}
  {@render pin(playlist, showLabel)}
{/snippet}

{#if layout === "list"}
  <div class="songtable">
    {#each playlists as playlist (playlist.id)}
      <div class="songrow playlistrow" data-playlist={playlist.id} use:observePlaylist={playlist}>
        <div class="thumb playlist-cover" aria-hidden="true">{@render collage(playlist)}</div>
        <button type="button" class="playlist-open" aria-label={playlist.name} onclick={() => onopen(playlist.id)}></button>
        <div class="st"><span class="sttext"><b>{playlist.name}</b></span></div>
        <small>{@render subtitle(playlist)}</small>
        <span class="playlist-actions">{@render actions(playlist)}</span>
      </div>
    {/each}
  </div>
{:else if layout === "grid"}
  <div class="covergrid playlist-cover-grid" data-style={gridStyle} aria-label="Playlists">
    {#each playlists as playlist (playlist.id)}
      <button
        type="button"
        class="covercell"
        data-id={playlist.id}
        title={playlist.name}
        aria-label={`${playlist.name} — open`}
        use:observePlaylist={playlist}
        use:collectionHold={(opener) => menu = { opener, playlist }}
        aria-haspopup="dialog"
        onclick={() => onopen(playlist.id)}
      >
        <span class="coverart">{@render collage(playlist)}</span>
      </button>
    {/each}
  </div>
  {#if menu}
    {@const previewPlaylist = menu.playlist}
    <CollectionMenu opener={menu.opener} name={previewPlaylist.name} onclose={() => menu = null}>
      {#snippet preview()}
        <div class="preview-card">
          <div class="preview-art"><Cover {library} coverArt={previewPlaylist.coverArt} label={previewPlaylist.name} /></div>
          <div class="preview-text"><b>{previewPlaylist.name}</b><span>{previewPlaylist.songCount ?? 0} songs</span></div>
        </div>
      {/snippet}
      {@render actions(previewPlaylist, true)}
    </CollectionMenu>
  {/if}
{:else}
  <div class="plgrid">
    {#each playlists as playlist (playlist.id)}
      <div class="plcard" data-playlist={playlist.id} use:observePlaylist={playlist}>
        <button type="button" class="playlist-card-open" aria-label={playlist.name} onclick={() => onopen(playlist.id)}>
          {@render collage(playlist)}
          <div class="pbody">
            <div class="pt" title={playlist.name}>{playlist.name}</div>
            <div class="ps">
              <span class="plcount">{@render subtitle(playlist)}</span>
              {#if playlist.owner}<span class="plby" title={playlist.owner}>{playlist.owner}</span>{/if}
            </div>
          </div>
        </button>
        <div class="pacts">{@render actions(playlist)}</div>
      </div>
    {/each}
  </div>
{/if}

<style>
  .plcard { min-width: 0; }
  .playlist-card-open {
    display: flex; flex: 1; flex-direction: column; gap: 9px;
    min-width: 0; width: 100%; padding: 0; border: 0; background: none;
    color: inherit; font: inherit; text-align: left; cursor: pointer;
  }
  .playlist-card-open .pbody { width: 100%; }
  .collage i { min-height: 0; overflow: hidden; }
  .collage i :global(.acover) {
    width: 100%; height: 100%; aspect-ratio: auto; border-radius: 0; font-size: inherit;
  }
  .playlist-cover .collage, .coverart .collage {
    aspect-ratio: auto; height: 100%; border-radius: inherit;
  }
  .playlist-cover .collage i.ph { font-size: 12px; }
  .plcard .pacts {
    display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr);
    gap: 0; justify-items: center;
  }
  .playlistrow {
    grid-template-columns: 44px minmax(0, 1fr) auto;
    grid-template-areas: "art st st" "art smeta more";
    grid-template-rows: auto auto;
    align-content: center; min-height: 66px; padding: 6px 6px 6px 8px; gap: 2px 8px;
  }
  .playlistrow .playlist-open {
    position: absolute; grid-area: 1 / 1 / -1 / 3; inset: 0; z-index: 1;
    min-height: 0; width: 100%; height: 100%; border-radius: inherit;
  }
  .playlistrow .st { padding: 0; }
  .playlistrow small {
    grid-area: smeta; min-width: 0; color: var(--dim); font-size: 11.5px;
    line-height: 1.2; overflow-wrap: anywhere;
  }
  .playlist-actions { position: relative; z-index: 2; gap: 2px; }
  .playlist-actions > button, .pacts > button {
    width: 34px; min-width: 34px; height: 34px; min-height: 34px;
    display: grid; place-items: center; margin: 0; padding: 0;
    border: 0; border-radius: 10px; background: transparent; color: var(--dim);
  }
  .pacts > button { width: 100%; height: 44px; }
  .playlist-actions > button:is(:active,:focus-visible), .pacts > button:is(:active,:focus-visible) {
    background: var(--panel2); color: var(--text);
  }
  .playlist-actions > .on, .pacts > .on { color: var(--accent); }
  .covercell { touch-action: pan-y; -webkit-touch-callout: none; -webkit-user-select: none; user-select: none; }
</style>
