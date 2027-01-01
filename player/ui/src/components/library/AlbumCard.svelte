<script lang="ts">
  /* The shared website's albumCard() and albumRow() grid areas. */
  import "./library-cards.css";
  import type { Album } from "../../lib/subsonic";
  import type { Library } from "../../lib/library/store.svelte";
  import { socialPreferences } from "../../lib/app/socialPrefs.svelte";
  import { albumTarget } from "../../lib/hardly/albumTarget";
  import { SVG } from "../../lib/ui/icons";
  import { collectionHold } from "./collectionHold";
  import CollectionMenu from "./CollectionMenu.svelte";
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
  const pinTarget = $derived(albumTarget(album.artist, album.name));
  const canPin = $derived(Boolean(pinTarget) && library.pinsSupported && socialPreferences.enabled);
  const pinned = $derived(Boolean(pinTarget && library.pins.some((pin) => pin.kind === "album" && pin.target === pinTarget)));
  function togglePin(): void {
    if (!pinTarget) return;
    void library.togglePin("album", pinTarget, !pinned).catch(() => {});
  }

  let expanded = $state(false);
  let cardNode = $state<HTMLElement>();
  let compactHeight = $state(0);
  $effect(() => { if (!compact) expanded = false; });

  let menu = $state<HTMLButtonElement | null>(null);
  function act(action: () => void): void {
    menu = null;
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

{#snippet albumPin()}
  {#if canPin}
    <button type="button" class="ghost lsave pincontrol" class:on={pinned}
      title={pinned ? `Unpin ${album.name}` : `Pin ${album.name}`}
      aria-label={pinned ? `Unpin ${album.name}` : `Pin ${album.name}`}
      aria-pressed={pinned} onclick={(event) => { event.stopPropagation(); togglePin(); }}>
      <svg viewBox="0 0 24 24" width="15" height="15" fill={pinned ? "currentColor" : "none"} stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.8l-1.8-.9A2 2 0 0 1 15 10.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>
    </button>
  {/if}
{/snippet}

{#snippet albumLike()}
  <button type="button" class="ghost lsave" class:on={starred} title={starred ? "Unlike album" : "Like album"}
    aria-label={starred ? "Unlike album" : "Like album"} aria-pressed={starred} onclick={onstar}>
    <svg viewBox="0 0 24 24" width="15" height="15" fill={starred ? "currentColor" : "none"} stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 8.7c0 5-8.8 11-8.8 11s-8.8-6-8.8-11a4.7 4.7 0 0 1 8.8-2.1 4.7 4.7 0 0 1 8.8 2.1Z"/></svg>
  </button>
{/snippet}

{#if row}
  <div class="songrow albumrow trackrow has-acts" class:playing={current} data-album={album.id}>
    <button type="button" class="album-open" aria-label={album.name} onclick={open}
      aria-haspopup="dialog" use:collectionHold={(node) => menu = node}></button>
    <div class="idx">{index + 1}</div>
    <div class="thumb"><Cover {library} coverArt={album.coverArt} label={album.name} /></div>
    <div class="st"><span class="sttext"><b>{album.name}</b></span></div>
    <div class="smeta">
      <div class="sartist">{album.artist || "—"}</div>
      <div class="salbum">{countLabel}</div>
      {#if album.duration}<div class="sdur">{duration}</div>{/if}
    </div>
    <div class="album-row-actions rowacts">
      {@render albumPin()}
      {@render albumDownload()}
      {@render albumLike()}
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

{#if menu}
  <CollectionMenu opener={menu} name={album.name} onclose={() => menu = null}>
    {#snippet preview()}
      <div class="preview-card">
        <div class="preview-art"><Cover {library} coverArt={album.coverArt} label={album.name} /></div>
        <div class="preview-text"><b>{album.name}</b><span>{album.artist ?? ""} · {countLabel}</span></div>
      </div>
    {/snippet}
    <button type="button" onclick={() => act(onplay)}>{@html SVG.play(20)} Play album</button>
    <button type="button" onclick={() => act(onqueue)}>{@html SVG.toNext(20)} Play next</button>
    <button type="button" onclick={() => act(ondownload)} disabled={!canDownload || downloading || held}>
      {@html SVG.download(20)} {downloadLabel}
    </button>
    <button type="button" onclick={() => act(onstar)}>{starred ? "Unlike album" : "Like album"}</button>
    {#if canPin}<button type="button" onclick={() => act(togglePin)}>{pinned ? "Unpin album" : "Pin album"}</button>{/if}
  </CollectionMenu>
{/if}

{#snippet albumCard()}
  <div class="songcard acard album-card" class:playing={current} class:open={expanded} data-album={album.id} bind:this={cardNode}>
    <div class="thumb">
      <Cover {library} coverArt={album.coverArt} label={album.name} />
      <button type="button" class="album-open" aria-label={album.name} onclick={open}
        aria-haspopup="dialog" use:collectionHold={(node) => menu = node}></button>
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
      <div class="rowactions">{@render albumPin()}{@render albumLike()}</div>
    </div>
    <div class="cardmeta">
      <span class="sartist">{album.artist || "—"}</span>
      <span class="cardmeta-sep"> · </span>
      <span class="salbum">{countLabel}</span>
    </div>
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
    touch-action: pan-y; -webkit-touch-callout: none;
  }
  .albumrow .album-open { grid-area: 1 / 1 / -1 / 3; }
  .albumrow .sartist { max-width: 100%; }
  @media (max-width: 760px) {
    .albumrow {
      grid-template-areas: "art st st" "art smeta more";
      grid-template-rows: auto auto;
      min-height: 66px; padding: 6px 6px 6px 8px; gap: 2px 8px;
    }
  }
  .album-row-actions .lsave.on { color: var(--accent); }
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
</style>
