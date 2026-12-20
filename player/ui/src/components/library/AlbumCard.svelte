<script lang="ts">
  /* The shared website's albumCard() and albumRow() grid areas. */
  import type { Album } from "../../lib/subsonic";
  import type { Library } from "../../lib/library/store.svelte";
  import { SVG } from "../../lib/ui/icons";
  import Cover from "../Cover.svelte";

  interface Props {
    library: Library;
    album: Album;
    starred?: boolean;
    keptCount?: number;
    row?: boolean;
    index?: number;
    compact?: boolean;
    current?: boolean;
    canDownload?: boolean;
    downloading?: boolean;
    downloaded?: boolean;
    onopen: () => void;
    onplay: () => void;
    onqueue: () => void;
    onstar: () => void;
    ondownload: () => void;
  }

  let { library, album, starred = false, keptCount = 0, row = false, index = 0, compact = false,
    current = false, canDownload = true, downloading = false, downloaded = false,
    onopen, onplay, onqueue, onstar, ondownload }: Props = $props();

  const count = $derived(album.songCount ?? album.song?.length ?? 0);
  const countLabel = $derived(`${count} song${count === 1 ? "" : "s"}`);
  const held = $derived(downloaded || (count > 0 && keptCount === count));
  const downloadLabel = $derived(held ? "Available offline" : downloading ? "Downloading…" : "Download for offline");
  const duration = $derived(album.duration ? `${Math.floor(album.duration / 60)}:${String(Math.floor(album.duration % 60)).padStart(2, "0")}` : countLabel);

  let expanded = $state(false);
  let cardNode = $state<HTMLElement>();
  let compactHeight = $state(0);
  $effect(() => { if (!compact) expanded = false; });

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

  function open(): void {
    if (!row && compact && !expanded) {
      compactHeight = cardNode?.offsetHeight ?? 0;
      expanded = true;
    }
    else onopen();
  }
</script>

{#snippet albumDownload()}
  <button type="button" class="sdl" class:held class:busy={downloading}
    title={downloadLabel} aria-label={downloadLabel} aria-pressed={held}
    aria-busy={downloading} disabled={!canDownload || downloading || held} onclick={ondownload}>
    {#if held}
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>
    {:else}
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 20h14"/></svg>
    {/if}
  </button>
{/snippet}

{#snippet albumLike()}
  <button type="button" class="ghost lsave" class:on={starred} title={starred ? "Unlike album" : "Like album"}
    aria-label={starred ? "Unlike album" : "Like album"} aria-pressed={starred} onclick={onstar}>
    <svg viewBox="0 0 24 24" width="15" height="15" fill={starred ? "currentColor" : "none"} stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 8.7c0 5-8.8 11-8.8 11s-8.8-6-8.8-11a4.7 4.7 0 0 1 8.8-2.1 4.7 4.7 0 0 1 8.8 2.1Z"/></svg>
  </button>
{/snippet}

{#if row}
  <div class="songrow albumrow" class:playing={current} data-album={album.id}>
    <button type="button" class="album-open" aria-label={album.name} onclick={open}></button>
    <div class="idx">{index + 1}</div>
    <div class="thumb"><Cover {library} coverArt={album.coverArt} label={album.name} /></div>
    <div class="st"><span class="sttext"><b>{album.name}</b></span></div>
    <div class="sartist">{album.artist || "—"}</div>
    <div class="salbum">{countLabel}</div>
    <div class="votes"></div>
    <div class="sdur">{duration}</div>
    <div class="album-row-actions" bind:this={actions}>
      {@render albumDownload()}
      {@render albumLike()}
      <button type="button" class="rowmore" aria-label={`More actions for ${album.name}`} aria-expanded={menu} onclick={() => menu = !menu}>⋯</button>
      {#if menu}
        <div class="album-menu">
          <button type="button" onclick={() => act(onplay)}>Play album</button>
          <button type="button" onclick={() => act(onqueue)}>Play next</button>
        </div>
      {/if}
    </div>
  </div>
{:else}
  {#if compact}
    <div class="compact-card-host" class:expanded style:height={expanded ? `${compactHeight}px` : "auto"}>
      {@render albumCard()}
    </div>
  {:else}
    {@render albumCard()}
  {/if}
{/if}

{#snippet albumCard()}
  <div class="songcard acard album-card" class:playing={current} class:open={expanded} data-album={album.id} bind:this={cardNode}>
    <div class="thumb">
      <Cover {library} coverArt={album.coverArt} label={album.name} />
      <button type="button" class="album-open" aria-label={album.name} onclick={open}></button>
      {#if keptCount > 0 || held}
        <span class="kept-badge cardmark" role="img" aria-label="Available offline" title={`${keptCount || count} tracks available offline`}></span>
      {/if}
      <button type="button" class="snext" title="Play next" aria-label="Play next" onclick={onqueue}>{@html SVG.toNext(16)}</button>
      {#if current}<span class="nowbars" aria-hidden="true"><i></i><i></i><i></i></span>{/if}
    </div>
    <span class="sdur">{duration}</span>
    <span class="send">
      {@render albumDownload()}
      <button type="button" class="splay" title="Play album" aria-label="Play album" onclick={onplay}>{@html SVG.play(13)}</button>
    </span>
    <div class="st">
      <span class="sttext"><button type="button" class="album-title-open" aria-label={`Open album ${album.name}`} tabindex="-1" onclick={open}><b>{album.name}</b></button></span>
      <div class="rowactions">{@render albumLike()}</div>
    </div>
    <div class="sartist">{album.artist || "—"}</div>
    <div class="salbum">{countLabel}</div>
    <div class="votes"></div>
  </div>
{/snippet}

<style>
  /* The open button sits over the non-interactive portion of the shared card/row.
     Its siblings are real controls, so opening an album never hijacks their taps. */
  .album-open {
    position: absolute;
    inset: 0;
    z-index: 1;
    border: 0;
    margin: 0;
    padding: 0;
    background: transparent;
    border-radius: inherit;
    cursor: pointer;
  }
  .albumrow .album-open { right: 108px; }
  .album-title-open {
    display: block; min-height: 0; width: 100%; min-width: 0;
    padding: 0; border: 0; background: transparent; color: inherit;
    text-align: left; font: inherit; overflow: hidden;
  }
  .thumb :global(.acover) { width: 100%; height: 100%; border-radius: inherit; }
  .sdur { pointer-events: none; }
  .songcard .sdl { padding: 0 3px; }
  .compact-card-host { position: relative; min-width: 0; }
  .compact-card-host.expanded > .songcard { position: absolute; inset: 0 0 auto; width: 100%; z-index: 6; }
  @container (max-width: 62px) {
    .songcard .sdl { display: inline-grid; min-width: 20px; min-height: 20px; padding: 0; }
    .songcard .splay { min-width: 24px; width: 24px; min-height: 24px; height: 24px; }
  }
  .album-row-actions .sdl { opacity: .9; }
  .sdl.held { color: var(--accent); opacity: 1; }
  .album-row-actions {
    grid-area: more;
    z-index: 2;
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .album-row-actions > :global(button) {
    position: static;
    display: grid;
    place-items: center;
    width: 34px;
    min-width: 34px;
    height: 34px;
    min-height: 34px;
    padding: 0;
    border: 0;
    background: transparent;
  }
  .album-row-actions .rowmore { font-size: 20px; }
  .album-menu {
    position: absolute; z-index: 25; right: 4px; top: 100%; min-width: min(160px, 80vw);
    padding: 6px; border-radius: 12px; background: var(--panel2); border: 1px solid var(--line);
    box-shadow: 0 12px 30px #0006;
  }
  .album-menu button {
    display: block; width: 100%; padding: 10px 12px; min-height: 44px; text-align: left;
    background: none; border: 0; color: var(--text); font: inherit; font-size: 13px; white-space: nowrap;
  }
</style>
