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
    onplay: () => void;
    onqueue: () => void;
    onstar: () => void;
    ondownload: () => void;
    /** Present where this row can be dropped from the list it is shown in. */
    onremove?: () => void;
  }

  let { song, index, art = "", current, playing, starred, kept, busy, canStar, canDownload, onplay, onqueue, onstar, ondownload, onremove }: Props = $props();

  function clock(seconds: number | undefined): string {
    if (!seconds || !Number.isFinite(seconds)) return "";
    const total = Math.floor(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  }
</script>

<div
  class="songrow"
  class:playing={current}
  data-id={song.id}
  tabindex="0"
  role="row"
  aria-label={`${song.title}${current ? " — playing" : ""}`}
  onclick={onplay}
  onkeydown={(event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onplay();
    }
  }}
>
  <div class="idx" class:playing={current}>
    {#if current}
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
      <span class="kept-badge cardmark" title="Kept on this device — plays without a connection">Kept</span>
    {/if}
  </div>
  <div class="st">
    <span class="sttext"><b>{song.title}</b></span>
    <i class="rowartist">{song.artist ?? ""}</i>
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
      title={starred ? "Starred" : "Star this song"}
      aria-label={starred ? "Starred" : "Star this song"}
      aria-pressed={starred}
      onclick={(event) => {
        event.stopPropagation();
        onstar();
      }}
    >
      <svg viewBox="0 0 24 24" width="15" height="15" fill={starred ? "currentColor" : "none"} stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.6 9.7l5.8-.8z"/></svg>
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
    {#if onremove}<button
      type="button"
      class="ghost lremove"
      title="Remove from this list"
      aria-label="Remove from this list"
      onclick={(event) => {
        event.stopPropagation();
        onremove();
      }}
    >
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 7h12"/><path d="M10 7V5.5h4V7"/><path d="M8 7l.8 12h6.4L16 7"/></svg>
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

/* The row's artist line, under the title, the same as the host's compact row. */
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
