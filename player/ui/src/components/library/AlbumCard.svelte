<script lang="ts">
  /* One album, in the host's own card.
   *
   * `web/js/library.js`'s `albumCard()` is the shape: `.songcard.acard` with the cover in
   * `.thumb`, the duration in `.sdur`, a queue-next and play pair in `.send`, the title line with
   * its save control, the artist line, the song count in `.salbum` and the vote row. The host
   * stylesheet draws it; this file only supplies the same children with Subsonic data.
   */
  import type { Album } from "../../lib/subsonic";
  import type { Library } from "../../lib/library/store.svelte";
  import Cover from "../Cover.svelte";

  interface Props {
    library: Library;
    album: Album;
    starred?: boolean;
    keptCount?: number;
    onopen: () => void;
    onplay: () => void;
    onqueue: () => void;
    onstar: () => void;
    ondownload: () => void;
  }

  let { library, album, starred = false, keptCount = 0, onopen, onplay, onqueue, onstar, ondownload }: Props = $props();

  const count = $derived(album.songCount ?? album.song?.length ?? 0);

  let menu = $state(false);
  let actions = $state<HTMLElement>();
  $effect(() => {
    if (!menu) return;
    const dismiss = (event: PointerEvent) => {
      if (!actions?.contains(event.target as Node)) menu = false;
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  });
  function act(action: () => void): void {
    menu = false;
    action();
  }
</script>

<div class="album-card" data-album={album.id}>
  <button type="button" class="album-open" aria-label={album.name} onclick={onopen}>
    <div class="album-art">
      <Cover {library} coverArt={album.coverArt} label={album.name} />
      {#if keptCount > 0}
        <span class="offline-mark" title={`${keptCount} tracks available offline`}>✓</span>
      {/if}
    </div>
    <div class="album-text"><b>{album.name}</b><span>{album.artist ?? `${count} songs`}</span></div>
  </button>
  <div class="album-actions" bind:this={actions}>
    <button type="button" class="album-more" aria-label={`More actions for ${album.name}`} aria-expanded={menu} onclick={() => (menu = !menu)}>
      <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>
    </button>
    {#if menu}
      <div class="album-menu">
        <button type="button" onclick={() => act(onplay)}>Play album</button>
        <button type="button" onclick={() => act(onqueue)}>Play next</button>
        <button type="button" onclick={() => act(onstar)}>{starred ? "Unlike album" : "Like album"}</button>
        <button type="button" onclick={() => act(ondownload)}>Download for offline</button>
      </div>
    {/if}
  </div>
</div>

<style>
  .album-card {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 44px;
    gap: 0;
    min-width: 0;
    position: relative;
  }
  .album-open {
    display: grid;
    grid-column: 1 / -1;
    gap: 8px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
    min-width: 0;
  }
  .album-art { position: relative; aspect-ratio: 1; border-radius: var(--card-radius, 10px); overflow: hidden; background: var(--panel); }
  .album-art :global(.acover) { width: 100%; height: 100%; border-radius: inherit; }
  .album-text { display: grid; gap: 2px; padding: 0 44px 2px 1px; min-width: 0; }
  .album-text b, .album-text span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .album-text b { font-size: 14px; font-weight: 650; }
  .album-text span { color: var(--dim); font-size: 12px; }
  :global(html[data-cardstyle="compact"]) .album-text span { display: none; }
  :global(html[data-density="cozy"]) .album-open { gap: 4px; }
  .offline-mark { position: absolute; bottom: 8px; left: 8px; color: var(--accent); background: var(--bg); border-radius: 50%; width: 24px; height: 24px; display: grid; place-items: center; }
  .album-actions { position: absolute; right: 0; bottom: 0; }
  .album-more {
    display: grid; place-items: center;
    width: 44px; height: 44px;
    padding: 0; border: 0; background: none; color: var(--dim); cursor: pointer;
  }
  .album-menu {
    position: absolute; z-index: 25; right: 0; bottom: 44px; min-width: min(180px, 80vw);
    padding: 6px; border-radius: 12px; background: var(--panel2); border: 1px solid var(--line);
    box-shadow: 0 12px 30px #0006;
  }
  .album-menu button {
    display: block; width: 100%; padding: 10px 12px; min-height: 44px; text-align: left;
    background: none; border: 0; color: var(--text); font: inherit; font-size: 13px; white-space: nowrap;
  }
</style>
