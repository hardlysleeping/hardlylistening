<script lang="ts">
  import type { Library } from "../../lib/library/store.svelte";
  import type { KeepStore } from "../../lib/keep/store.svelte";
  import type { Playlist, Song } from "../../lib/subsonic";
  import Cover from "../Cover.svelte";

  interface Props {
    library: Library;
    keep: KeepStore;
    playlists: Playlist[];
    layout: "cards" | "grid" | "list";
    gridStyle: "std" | "hex" | "mosaic";
    downloadingCollections: string[];
    onopen: (id: string) => void;
    ondownload: (id: string) => void;
  }

  let { library, keep, playlists, layout, gridStyle, downloadingCollections, onopen, ondownload }: Props = $props();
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

{#snippet download(playlist: Playlist, className: string)}
  {@const held = allKept(playlist)}
  {@const busy = downloading(playlist)}
  <button
    type="button"
    class={className}
    title={held ? "Available offline" : busy ? "Downloading…" : "Download playlist for offline"}
    aria-label={held ? `Available offline: ${playlist.name}` : `Download ${playlist.name} for offline`}
    aria-busy={busy}
    disabled={!keep.ready || busy || held || count(playlist) === 0}
    onclick={() => ondownload(playlist.id)}
  >
    {#if held}
      <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>
    {:else}
      <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/></svg>
    {/if}
  </button>
{/snippet}

{#if layout === "list"}
  <div class="songtable">
    {#each playlists as playlist (playlist.id)}
      <div class="songrow playlistrow" data-playlist={playlist.id} use:observePlaylist={playlist}>
        <div class="thumb playlist-cover" aria-hidden="true">{@render collage(playlist)}</div>
        <button type="button" class="st playlist-open" aria-label={playlist.name} onclick={() => onopen(playlist.id)}>
          <b>{playlist.name}</b><small>{@render subtitle(playlist)}</small>
        </button>
        <span class="playlist-actions">{@render download(playlist, "sdl")}</span>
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
        onclick={() => onopen(playlist.id)}
      >
        <span class="coverart">{@render collage(playlist)}</span>
      </button>
    {/each}
  </div>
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
        <div class="pacts">{@render download(playlist, "sdl")}</div>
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
  .pacts :global(.sdl) { min-width: 44px; min-height: 44px; display: grid; place-items: center; }
</style>
