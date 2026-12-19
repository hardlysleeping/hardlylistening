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

  let { song, index, art = "", current, playing, starred, kept, busy, canStar, canDownload, card = false, onplay, onqueue, onstar, ondownload, onremove, selected = false, selectionMode = false, onselect, onaction }: Props = $props();
  let swiped = $state(false);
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

  function activate(): void {
    if (suppressClick) { suppressClick = false; return; }
    if (swipeGesture) { swipeGesture = false; return; }
    if (swiped) { swiped = false; return; }
    if (selectionMode) onselect?.();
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

<div
  class="songrow"
  class:playing={current}
  class:selected
  class:selection-mode={selectionMode}
  class:swiped
  class:has-remove={Boolean(onremove)}
  class:has-actions={Boolean(onaction)}
  class:card
  data-id={song.id}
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
    {#if selectionMode}
      <span class="select-mark" aria-hidden="true">{selected ? "✓" : ""}</span>
    {:else if current}
      <span class="nowbars" aria-hidden="true"><i></i><i></i><i></i></span>
    {:else}
      {index + 1}
    {/if}
  </div>
  <div class="thumb">
    {#if art}
      <img src={art} alt="" loading="lazy" draggable="false" />
    {:else}
      <span class="artph" aria-hidden="true"></span>
    {/if}
    {#if kept}
      <span class="kept-badge cardmark" role="img" aria-label="Available offline" title="Available offline">✓</span>
    {/if}
  </div>
  <div class="st">
    <span class="sttext"><b>{song.title}</b></span>
    <i class="rowartist">{song.artist ?? ""}{#if busy === "downloading"} <span class="download-status">· Downloading…</span>{/if}</i>
  </div>
  <div class="salbum">{song.album ?? ""}</div>
  <div class="votes"></div>
  <div class="sdur">{clock(song.duration)}</div>
  <div class="rowacts">
    {#if canDownload}<button
      type="button"
      class="sdl {kept ? "on" : ""}"
      class:busy={busy === "downloading"}
      class:failed={busy === "error"}
      title={kept ? "Downloaded for offline" : busy === "downloading" ? "Downloading…" : "Download song for offline"}
      aria-label={kept ? "Downloaded for offline" : "Download song for offline"}
      disabled={kept || busy === "downloading"}
      aria-pressed={kept}
      onclick={(event) => {
        event.stopPropagation();
        ondownload();
      }}
    >
      {#if busy === "downloading"}
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 4v10"/><path d="m8 10 4 4 4-4"/><path d="M5 20h14"/></svg>
      {:else if kept}
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>
      {:else}
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 20h14"/></svg>
      {/if}
    </button>{/if}
    {#if canStar}<button
      type="button"
      class="ghost lsave {starred ? "on" : ""}"
      title={starred ? "Unlike song" : "Like song"}
      aria-label={starred ? "Unlike song" : "Like song"}
      aria-pressed={starred}
      onclick={(event) => {
        event.stopPropagation();
        onstar();
      }}
    >
      <svg viewBox="0 0 24 24" width="15" height="15" fill={starred ? "currentColor" : "none"} stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 8.7c0 5-8.8 11-8.8 11s-8.8-6-8.8-11a4.7 4.7 0 0 1 8.8-2.1 4.7 4.7 0 0 1 8.8 2.1Z"/></svg>
    </button>{/if}
    <button
      type="button"
      class="splay"
      title={current && playing ? "Pause" : "Play"}
      aria-label={current && playing ? "Pause" : "Play"}
      onclick={(event) => {
        event.stopPropagation();
        onplay();
      }}
    >
      {@html current && playing ? SVG.pause(13) : SVG.play(13)}
    </button>
    <button
      type="button"
      class="rowmore"
      title="Play next"
      aria-label="Play next"
      onclick={(event) => {
        event.stopPropagation();
        onqueue();
      }}
    >
      {@html SVG.toNext(16)}
    </button>
    {#if onaction}<button
      type="button"
      class="song-action-trigger"
      aria-label={`Actions for ${song.title}`}
      title="Song actions"
      onclick={(event) => { event.stopPropagation(); onaction(event.currentTarget as HTMLElement); }}
    >⋯</button>{/if}
    {#if onremove}<button
      type="button"
      class="swipe-remove"
      title="Remove"
      aria-label={`Remove ${song.title}`}
      onclick={(event) => {
        event.stopPropagation();
        swiped = false;
        onremove();
      }}
    >
      Remove
    </button>{/if}
  </div>
</div>

<style>
  /* The row's controls live in one cluster, and the host's songtable gives that cluster its
     `more` area — the same place its own "…" button sits — so the star, the keep button and
     play share the row's vertical centre instead of stacking under the title. */
  .songrow .rowacts {
    grid-area: more;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 2px;
    min-width: 0;
  }

  /* One square box per control, so the cluster is one line of glyphs on the row's centre.
     The host's own buttons disagree (keep, star, play, play-next are 34/30/32/26 here), which
     is what made the four sit on different axes. */
  .songrow .rowacts > button {
    width: 32px;
    height: 32px;
    min-width: 32px;
    min-height: 32px;
    padding: 0;
    display: grid;
    place-items: center;
  }

  /* A download is already shown by the checked action button. Keep the cover unobstructed and
     use one compact status chip at its corner instead of the host's wide inline “Kept” pill. */
  .songrow .thumb .kept-badge.cardmark {
    position: absolute;
    top: 2px;
    right: 2px;
    z-index: 2;
    display: grid;
    place-items: center;
    width: 15px;
    height: 15px;
    min-width: 15px;
    margin: 0;
    padding: 0;
    border: 1px solid color-mix(in srgb, var(--accent) 72%, white);
    border-radius: 50%;
    background: var(--accent);
    color: var(--accent-ink, #08110d);
    font-size: 10px;
    font-weight: 800;
    line-height: 1;
    box-shadow: 0 1px 4px #0009;
    pointer-events: none;
  }

  .songrow .thumb .kept-badge.cardmark::before { display: none; }

  .songrow { touch-action: pan-y; }
  .songrow .thumb { border-radius: min(8px, var(--card-radius, 8px)); }
  .songrow.has-remove { overflow: hidden; }
  .songrow.has-remove > .idx,
  .songrow.has-remove > .thumb,
  .songrow.has-remove > .st,
  .songrow.has-remove > .salbum,
  .songrow.has-remove > .votes,
  .songrow.has-remove > .sdur,
  .songrow.has-remove .rowacts > :not(.swipe-remove) {
    transition: transform 160ms ease;
  }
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
  .songrow.swiped > .idx,
  .songrow.swiped > .thumb,
  .songrow.swiped > .st,
  .songrow.swiped > .salbum,
  .songrow.swiped > .votes,
  .songrow.swiped > .sdur,
  .songrow.swiped .rowacts > :not(.swipe-remove) { transform: translateX(-88px); }
  .songrow.swiped .swipe-remove { transform: translateX(0); }
  .songrow .song-action-trigger { font-size: 22px; line-height: 1; color: var(--dim); }
  .songrow .select-mark { display: grid; place-items: center; width: 20px; height: 20px; border: 1px solid var(--dim); border-radius: 6px; font-size: 14px; }
  .songrow.selected .select-mark { border-color: var(--accent); background: var(--accent); color: #101014; }
  .songrow.selection-mode { background: color-mix(in srgb, var(--accent) 7%, var(--panel)); }
  @media (max-width: 760px) {
    .songrow.has-actions:not(.card) {
      min-height: 64px;
      height: auto;
      padding: 8px 6px;
      gap: 0 10px;
      grid-template-columns: 48px minmax(0, 1fr) auto;
      grid-template-rows: auto auto;
      grid-template-areas: "art st more" "art sartist more";
    }
    .songrow.has-actions:not(.card) .thumb { width: 44px; height: 44px; }
    .songrow.has-actions:not(.card) .st { grid-area: st; align-self: center; gap: 4px; }
    .songrow.has-actions .st b { font-size: 14px; }
    .songrow.has-actions .rowacts { gap: 0; }
    .songrow.has-actions .rowacts > button { width: 44px; min-width: 44px; height: 44px; min-height: 44px; border: 0; background: transparent; }
    .songrow.has-actions .rowacts > .sdl,
    .songrow.has-actions .rowacts > .splay,
    .songrow.has-actions .rowacts > .rowmore { display: none; }
    .songrow.has-actions .rowacts > .song-action-trigger { font-size: 26px; }
    .songrow.has-actions .rowacts > .lsave svg { width: 20px; height: 20px; }
    :global(html[data-density="cozy"]) .songrow.has-actions { min-height: 54px; padding-block: 4px; }
  }

  @media (prefers-reduced-motion: reduce) {
    .songrow.has-remove > *,
    .songrow.has-remove .rowacts > *,
    .songrow .swipe-remove { transition: none; }
  }

/* The row's artist line, under the title, the same as the host's compact row. */
  .download-status { color: var(--accent-text, var(--accent)); }
  .songrow .rowartist {
    display: block;
    font-style: normal;
    font-size: 11.5px;
    line-height: 1.3;
    color: var(--dim);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }

  /* A long title ends in an ellipsis, the host's own rule for a row (`.songrow .st b`). A
     rolling title was tried here and taken back out: in a list it spends most of its cycle
     showing the middle of a song's name, and it repeats the name twice for a screen reader. */
  .songrow .sttext,
  .songrow .sttext :global(b) {
    overflow: hidden;
    min-width: 0;
  }
</style>
