<script lang="ts">
  /* List tracks opt into the shared stylesheet's trackrow layout. Keep .smeta
     together for swipes. Website rows have a direct artist cell and cards
     lay out the metadata children individually. */
  import { onDestroy, untrack } from "svelte";
  import "./library-cards.css";
  import type { Song } from "../../lib/subsonic";
  import type { Library } from "../../lib/library/store.svelte";
  import { observeArtwork } from "../../lib/ui/observe-artwork";
  import { SVG } from "../../lib/ui/icons";
  import NowPlayingBars from "../player/NowPlayingBars.svelte";

  interface Props {
    song: Song;
    index: number;
    art?: string;
    library?: Library;
    current: boolean;
    playing: boolean;
    starred: boolean;
    kept: boolean;
    busy: "queued" | "downloading" | "error" | null;
    canStar: boolean;
    canDownload: boolean;
    card?: boolean;
    compact?: boolean;
    onopenalbum?: () => void;
    onplay: () => void;
    onqueue: () => void;
    onstar: () => void;
    ondownload: () => void;
    selected?: boolean;
    selectionMode?: boolean;
    onselect?: () => void;
    onaction?: (opener: HTMLElement, point?: { x: number; y: number }, hold?: boolean) => void;
    /** Present where this row can be dropped from the list it is shown in. */
    onremove?: () => void;
    /** Present on a HardlyListening server with pins enabled. */
    pinned?: boolean;
    canPin?: boolean;
    onpin?: () => void;
  }

  let { song, index, art = "", library, current, playing, starred, kept, busy, canStar, canDownload, card = false, compact = false, onopenalbum, onplay, onqueue, onstar, ondownload, onremove, pinned = false, canPin = false, onpin, selected = false, selectionMode = false, onselect, onaction }: Props = $props();
  let nearViewport = $state(false);
  const coverId = $derived(song.coverArt || song.albumId);
  $effect(() => {
    if (!nearViewport || !coverId || art || !library) return;
    const id = coverId;
    untrack(() => { void library?.rememberCover(id); });
  });

  function observeThumbnail(node: HTMLElement) {
    return observeArtwork(node, (near) => { nearViewport = near; });
  }
  let swiped = $state(false);
  let expanded = $state(false);
  let cardNode = $state<HTMLElement>();
  let compactHeight = $state(0);
  $effect(() => { if (!compact) expanded = false; });
  let pressTimer: ReturnType<typeof setTimeout> | null = null;
  let pointerStart: { x: number; y: number; id: number; type: string } | null = null;
  let suppressClick = false;
  let swipeGesture = false;

  function cancelPress(): void {
    if (pressTimer) clearTimeout(pressTimer);
    pressTimer = null;
  }

  onDestroy(cancelPress);

  function pointerDown(event: PointerEvent): void {
    suppressClick = swipeGesture = false;
    if (!onaction || event.button !== 0 || (event.pointerType !== "touch" && event.pointerType !== "pen")) return;
    if ((event.target as HTMLElement).closest("button, input, a")) return;
    const opener = event.currentTarget as HTMLElement;
    const point = { x: event.clientX, y: event.clientY };
    pointerStart = { x: point.x, y: point.y, id: event.pointerId, type: event.pointerType };
    cancelPress();
    pressTimer = setTimeout(() => {
      pressTimer = null;
      suppressClick = true;
      onaction(opener, point, true);
    }, 480);
  }

  function pointerMove(event: PointerEvent): void {
    if (!pointerStart || event.pointerId !== pointerStart.id) return;
    const dx = event.clientX - pointerStart.x;
    const dy = event.clientY - pointerStart.y;
    if (Math.hypot(dx, dy) > 12) cancelPress();
    if (onremove && dx < -48 && Math.abs(dx) > Math.abs(dy)) {
      swiped = true;
      swipeGesture = true;
    } else if (dx > 48 && Math.abs(dx) > Math.abs(dy)) {
      swiped = false;
      swipeGesture = true;
    }
  }

  function pointerEnd(event: PointerEvent): void {
    if (pointerStart?.id === event.pointerId) pointerStart = null;
    cancelPress();
  }

  function activate(event?: MouseEvent): void {
    if (suppressClick) { suppressClick = false; return; }
    if (swipeGesture) { swipeGesture = false; return; }
    if (swiped) { swiped = false; return; }
    if (selectionMode) { onselect?.(); return; }
    if (card && compact && !expanded) {
      compactHeight = cardNode?.offsetHeight ?? 0;
      expanded = true;
      return;
    }
    const target = event?.target as HTMLElement | undefined;
    const albumTarget = target?.closest(".thumb") || (card && target?.closest(".sttext"));
    if (onopenalbum && (albumTarget || (!event && card))) onopenalbum();
    else if (card && compact) expanded = false;
    else onplay();
  }

  function keyboard(event: KeyboardEvent): void {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activate();
    } else if ((event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) && onaction) {
      event.preventDefault();
      onaction(event.currentTarget as HTMLElement);
    }
  }

  function clock(seconds: number | undefined): string {
    if (!seconds || !Number.isFinite(seconds)) return "";
    const total = Math.floor(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  }
</script>

{#snippet downloadButton()}
  {#if canDownload}
    <button
      type="button"
      class="sdl"
      class:on={kept}
      class:busy={busy === "queued" || busy === "downloading"}
      class:failed={busy === "error"}
      title={kept ? "Downloaded for offline" : busy === "downloading" || busy === "queued" ? "Downloading…" : "Download song for offline"}
      aria-label={kept ? "Downloaded for offline" : "Download song for offline"}
      disabled={kept || busy === "downloading" || busy === "queued"}
      aria-pressed={kept}
      aria-busy={busy === "queued" || busy === "downloading"}
      onclick={(event) => { event.stopPropagation(); ondownload(); }}
    >
      {#if kept}
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>
      {:else}
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 20h14"/></svg>
      {/if}
    </button>
  {/if}
{/snippet}

{#snippet likeButton()}
  {#if canStar}
    <button
      type="button"
      class="ghost lsave"
      class:on={starred}
      title={starred ? "Unlike song" : "Like song"}
      aria-label={starred ? "Unlike song" : "Like song"}
      aria-pressed={starred}
      onclick={(event) => { event.stopPropagation(); onstar(); }}
    >
      <svg viewBox="0 0 24 24" width="15" height="15" fill={starred ? "currentColor" : "none"} stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 8.7c0 5-8.8 11-8.8 11s-8.8-6-8.8-11a4.7 4.7 0 0 1 8.8-2.1 4.7 4.7 0 0 1 8.8 2.1Z"/></svg>
    </button>
  {/if}
{/snippet}

{#snippet pinButton()}
  {#if canPin && onpin}
    <button
      type="button"
      class="ghost lsave pincontrol"
      class:on={pinned}
      title={pinned ? `Unpin ${song.title}` : `Pin ${song.title}`}
      aria-label={pinned ? `Unpin ${song.title}` : `Pin ${song.title}`}
      aria-pressed={pinned}
      onclick={(event) => { event.stopPropagation(); onpin(); }}
    >
      <svg viewBox="0 0 24 24" width="15" height="15" fill={pinned ? "currentColor" : "none"} stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.8l-1.8-.9A2 2 0 0 1 15 10.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>
    </button>
  {/if}
{/snippet}

{#snippet playButton()}
  <button
    type="button"
    class="splay"
    title={current && playing ? "Pause" : "Play"}
    aria-label={current && playing ? "Pause" : "Play"}
    onclick={(event) => { event.stopPropagation(); onplay(); }}
  >
    {@html current && playing ? SVG.pause(13) : SVG.play(13)}
  </button>
{/snippet}

{#snippet nextButton()}
  <button
    type="button"
    class:snext={card}
    class:row-next={!card}
    title="Play next"
    aria-label="Play next"
    onclick={(event) => { event.stopPropagation(); onqueue(); }}
  >
    {@html SVG.toNext(16)}
  </button>
{/snippet}

{#if card && compact}
  <div class="compact-card-host" class:expanded style:height={expanded ? `${compactHeight}px` : "auto"}>
    {@render rowContent()}
  </div>
{:else}
  {@render rowContent()}
{/if}

{#snippet rowContent()}
<div
  class="songrow"
  class:songcard={card}
  class:playing={current}
  class:selected
  class:selection-mode={selectionMode}
  class:swiped
  class:has-remove={Boolean(onremove)}
  class:trackrow={!card}
  class:has-acts={!card}
  class:open={card && expanded}
  data-id={song.id}
  bind:this={cardNode}
  tabindex="0"
  role="row"
  aria-label={`${song.title}${current ? " — playing" : ""}`}
  aria-selected={selected}
  onclick={activate}
  onpointerdown={pointerDown}
  onpointermove={pointerMove}
  onpointerup={pointerEnd}
  onpointercancel={pointerEnd}
  oncontextmenu={(event) => {
    if (onaction) {
      event.preventDefault();
      cancelPress();
      if (!suppressClick) onaction(event.currentTarget as HTMLElement, { x: event.clientX, y: event.clientY }, Boolean(pointerStart));
    }
  }}
  onkeydown={keyboard}
>
  <div class="idx" class:playing={current}>
    {#if current && card}<span class="nowbars" aria-hidden="true"><i></i><i></i><i></i></span>{:else}{index + 1}{/if}
  </div>
  <div class="thumb" use:observeThumbnail>
    {#if art}
      <img src={art} alt="" loading="lazy" draggable="false" />
    {:else if card}
      <span class="artph" aria-hidden="true">♫</span>
    {/if}
    {#if selectionMode}
      <span class="select-mark" aria-hidden="true">{selected ? "✓" : ""}</span>
    {:else if kept}
      <span class="kept-badge cardmark" role="img" aria-label="Available offline" title="Available offline"></span>
    {/if}
    {#if card}
      {@render nextButton()}
      {#if current}<span class="nowbars" aria-hidden="true"><i></i><i></i><i></i></span>{/if}
    {/if}
  </div>
  <div class="st">
    <span class="sttext"><b>{song.title}</b></span>
    {#if card}<div class="rowactions">{@render pinButton()}{@render likeButton()}</div>{/if}
  </div>
  {#if card}
    <div class="cardmeta">
      <span class="sartist">{song.artist || "—"}</span>
      {#if song.album}<span class="cardmeta-sep"> · </span><span class="salbum">{song.album}</span>{/if}
    </div>
    {#if song.duration}<span class="sdur">{clock(song.duration)}</span>{/if}
  {:else}
  <div class="smeta">
    <div class="sartist">{song.artist || "—"}{#if busy === "downloading"} <span class="download-status">· Downloading…</span>{/if}</div>
    <div class="salbum">{song.album ?? ""}</div>
    <div class="votes"></div>
    <div class="sdur">
      {#if current}
        <NowPlayingBars {playing} label={playing ? "Playing" : "Paused"} />
      {:else}{clock(song.duration)}{/if}
    </div>
  </div>
  {/if}
  {#if card}
    <span class="send">{@render downloadButton()}{@render playButton()}</span>
  {:else}
    <div class="rowacts">
      {@render pinButton()}
      {@render downloadButton()}
      {@render likeButton()}
      {#if !onaction}
        {@render playButton()}
        {@render nextButton()}
      {/if}
    </div>
  {/if}
  {#if onremove}
    <button
      type="button"
      class="swipe-remove"
      title="Remove"
      aria-label={`Remove ${song.title}`}
      aria-hidden={!swiped}
      tabindex={swiped ? 0 : -1}
      onclick={(event) => {
        event.stopPropagation();
        swiped = false;
        onremove();
      }}
    >Remove</button>
  {/if}
</div>
{/snippet}

<style>
  .songrow { -webkit-touch-callout: none; user-select: none; }
  /* The website's list row uses its “more” area for the item menu. The app's
     offline and Like controls share that space so the main row stays compact. */
  .songrow .rowacts {
    grid-area: more;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 2px;
    min-width: 0;
  }
  .songrow .rowacts > :global(button) {
    width: 34px;
    height: 34px;
    min-width: 34px;
    min-height: 34px;
    padding: 0;
    display: grid;
    place-items: center;
    border: 0;
    background: transparent;
  }
  .songcard .sdl { padding: 0 3px; }
  .compact-card-host { position: relative; min-width: 0; }
  .compact-card-host.expanded > .songcard { position: absolute; inset: 0 0 auto; width: 100%; z-index: 6; }
  @container (max-width: 62px) {
    .songcard .sdl { display: inline-grid; min-width: 20px; min-height: 20px; padding: 0; }
    .songcard .splay { min-width: 24px; width: 24px; min-height: 24px; height: 24px; }
  }
  .songrow .rowacts .sdl { opacity: .9; }
  .songrow .sdl.on { color: var(--accent); opacity: 1; }
  .songrow .sdl.failed { color: var(--err); }
  .songrow .rowacts .lsave.on, .songrow .rowactions .lsave.on { color: var(--accent); }
  /* Symbol-morph toggle feel: the glyph settles in with a small scale/turn instead of snapping. */
  .songrow .lsave svg, .songrow .sdl svg { transition: transform .32s cubic-bezier(.34,1.56,.64,1), color .2s ease; }
  .songrow .lsave.on svg, .songrow .sdl.on svg { animation: symbol-morph-in .38s cubic-bezier(.34,1.56,.64,1); }
  .songrow .lsave:active svg, .songrow .sdl:active svg { transform: scale(.82); }
  @keyframes symbol-morph-in {
    0% { transform: scale(.68) rotate(-10deg); opacity: .45; }
    58% { transform: scale(1.12) rotate(4deg); opacity: 1; }
    100% { transform: none; opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .songrow .lsave svg, .songrow .sdl svg { transition: none; }
    .songrow .lsave.on svg, .songrow .sdl.on svg { animation: none; }
  }

  .songrow:not(.songcard) .thumb .kept-badge.cardmark {
    position: absolute;
    top: 2px;
    right: 2px;
    z-index: 2;
    width: 7px;
    height: 7px;
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 6px var(--accent);
    pointer-events: none;
  }
  .songrow .thumb .kept-badge.cardmark::before { display: none; }

  .songrow { touch-action: pan-y; }
  .songrow.has-remove { overflow: hidden; }
  .songrow.has-remove > :not(.swipe-remove) { transition: transform 160ms ease; }
  .songrow .swipe-remove {
    position: absolute;
    z-index: 3;
    inset: 0 0 0 auto;
    width: 88px;
    min-width: 88px;
    height: auto;
    border: 0;
    border-radius: 0 10px 10px 0;
    background: #a93443;
    color: white;
    font-weight: 650;
    transform: translateX(102%);
    transition: transform 160ms ease;
  }
  .songrow.swiped > :not(.swipe-remove) { transform: translateX(-88px); }
  .songrow.swiped .swipe-remove { transform: translateX(0); }
  .songrow .select-mark {
    position: absolute; z-index: 4; inset: 2px 2px auto auto;
    display: grid; place-items: center; width: 20px; height: 20px; border: 1px solid var(--dim);
    background: var(--panel); border-radius: 6px; font-size: 14px;
  }
  .songrow.selected .select-mark { border-color: var(--accent); background: var(--accent); color: #101014; }
  .songrow.selection-mode { background: color-mix(in srgb, var(--accent) 7%, var(--panel)); }
  .download-status { color: var(--accent-text, var(--accent)); }
  .songrow .sartist { min-width: 0; }
  .songrow:not(.songcard) .sartist { max-width: 100%; }
  @media (prefers-reduced-motion: reduce) {
    .songrow.has-remove > *, .songrow .swipe-remove { transition: none; }
  }
</style>
