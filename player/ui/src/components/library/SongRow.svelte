<script lang="ts">
  /* One song, in the host's own row.
   *
   * The class list and the child order are `web/js/library.js`'s `songRow()`: `.songrow`, an
   * index cell, the thumb, the title block with its save control, artist, album, time, and the
   * action cell. The host's stylesheet is imported by this build (`app.css` → `web/styles/app.css`),
   * so the grid, the hover states and the playing bars are the same rules the web app renders.
   *
   * What is different is only what a Subsonic client can honestly do: no votes (a server without
   * the extension has none), a star instead of a library save, and a download that keeps the file
   * on this device instead of one that starts work on the server.
   */
  import type { Song } from "../../lib/subsonic";
  import { SVG } from "../../lib/ui/icons";

  interface Props {
    song: Song;
    index: number;
    art?: string;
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
    onaction?: (opener: HTMLElement) => void;
    /** Present where this row can be dropped from the list it is shown in. */
    onremove?: () => void;
  }

  let { song, index, art = "", current, playing, starred, kept, busy, canStar, canDownload, card = false, compact = false, onopenalbum, onplay, onqueue, onstar, ondownload, onremove, selected = false, selectionMode = false, onselect, onaction }: Props = $props();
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

  function pointerDown(event: PointerEvent): void {
    if (!onaction || event.button !== 0 || (event.pointerType !== "touch" && event.pointerType !== "pen")) return;
    if ((event.target as HTMLElement).closest("button, input, a")) return;
    const opener = event.currentTarget as HTMLElement;
    pointerStart = { x: event.clientX, y: event.clientY, id: event.pointerId, type: event.pointerType };
    cancelPress();
    pressTimer = setTimeout(() => {
      pressTimer = null;
      suppressClick = true;
      onaction(opener);
    }, 480);
  }

  function pointerMove(event: PointerEvent): void {
    if (!pointerStart || event.pointerId !== pointerStart.id) return;
    const dx = event.clientX - pointerStart.x;
    const dy = event.clientY - pointerStart.y;
    if (Math.abs(dy) > 12) cancelPress();
    if (onremove && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) cancelPress();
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

{#snippet menuButton()}
  {#if onaction}
    <button
      type="button"
      class="rowmore song-action-trigger"
      class:snext={card}
      class:card-more={card}
      aria-label={`Actions for ${song.title}`}
      title="Song actions"
      onclick={(event) => { event.stopPropagation(); onaction?.(event.currentTarget as HTMLElement); }}
    >⋯</button>
  {/if}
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
    if (onaction) { event.preventDefault(); onaction(event.currentTarget as HTMLElement); }
  }}
  onkeydown={keyboard}
>
  <div class="idx" class:playing={current}>
    {#if current}<span class="nowbars" aria-hidden="true"><i></i><i></i><i></i></span>{:else}{index + 1}{/if}
  </div>
  <div class="thumb">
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
      {@render menuButton()}
      {#if current}<span class="nowbars" aria-hidden="true"><i></i><i></i><i></i></span>{/if}
    {/if}
  </div>
  <div class="st">
    <span class="sttext"><b>{song.title}</b></span>
    {#if card}<div class="rowactions">{@render likeButton()}</div>{/if}
  </div>
  <div class="sartist">{song.artist || "—"}{#if busy === "downloading"} <span class="download-status">· Downloading…</span>{/if}</div>
  <div class="salbum">{song.album ?? ""}</div>
  <div class="votes"></div>
  <div class="sdur">{clock(song.duration)}</div>
  {#if card}
    <span class="send">{@render downloadButton()}{@render playButton()}</span>
  {:else}
    <div class="rowacts">
      {@render downloadButton()}
      {@render likeButton()}
      {#if onaction}
        {@render menuButton()}
      {:else}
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
  .songrow .rowacts > :global(.rowmore) { font-size: 20px; }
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

  /* Menu in the opposite corner from the website's play-next chip. */
  .songcard .thumb .card-more {
    left: auto;
    right: var(--chip);
    font-size: 20px;
    line-height: 1;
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
