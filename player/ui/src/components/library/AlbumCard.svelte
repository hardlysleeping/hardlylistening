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
  import { SVG } from "../../lib/ui/icons";
  import Cover from "../Cover.svelte";

  interface Props {
    library: Library;
    album: Album;
    art?: string;
    starred?: boolean;
    keptCount?: number;
    onopen: () => void;
    onplay: () => void;
    onqueue: () => void;
    onstar: () => void;
    ondownload: () => void;
  }

  let { library, album, art = "", starred = false, keptCount = 0, onopen, onplay, onqueue, onstar, ondownload }: Props = $props();

  const count = $derived(album.songCount ?? album.song?.length ?? 0);

  function long(seconds: number | undefined): string {
    if (!seconds) return "";
    const total = Math.floor(seconds);
    const hours = Math.floor(total / 3600);
    const minutes = Math.round((total % 3600) / 60);
    return hours ? `${hours} hr ${minutes} min` : `${minutes} min`;
  }
</script>

<div
  class="songcard acard"
  role="button"
  tabindex="0"
  data-album={album.id}
  aria-label={album.name}
  onclick={onopen}
  onkeydown={(event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onopen();
    }
  }}
>
  <div class="thumb">
    {#if art}
      <img class="acover" src={art} alt="" loading="lazy" draggable="false" />
    {:else}
      <Cover {library} coverArt={album.coverArt} label={album.name} />
    {/if}
    {#if keptCount > 0}
      <span class="kept-badge cardmark" title={`${keptCount} kept on this device`}>{keptCount}</span>
    {/if}
    <button
      type="button"
      class="ghost lsave starchip {starred ? "on" : ""}"
      title={starred ? "Starred" : "Star this album"}
      aria-label={starred ? "Starred" : "Star this album"}
      aria-pressed={starred}
      onclick={(event) => {
        event.stopPropagation();
        onstar();
      }}
    >
      <svg viewBox="0 0 24 24" width="14" height="14" fill={starred ? "currentColor" : "none"} stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.6 9.7l5.8-.8z"/></svg>
    </button>
    <button
      type="button"
      class="snext"
      title="Play next"
      aria-label="Play next"
      onclick={(event) => {
        event.stopPropagation();
        onqueue();
      }}>{@html SVG.toNext(16)}</button
    >
  </div>
  <span class="sdur">{album.duration ? long(album.duration) : `${count} songs`}</span>
  <span class="send">
    <button
      type="button"
      class="sdl"
      title="Keep this album on the device"
      aria-label="Keep this album on the device"
      onclick={(event) => {
        event.stopPropagation();
        ondownload();
      }}
    >
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 20h14"/></svg>
    </button>
    <button
      type="button"
      class="splay"
      title="Play album"
      aria-label="Play album"
      onclick={(event) => {
        event.stopPropagation();
        onplay();
      }}>{@html SVG.play(13)}</button
    >
  </span>
  <div class="st">
    <span class="sttext"><b>{album.name}</b></span>
    <div class="rowactions"></div>
  </div>
  <div class="sartist">{album.artist ?? ""}</div>
  <div class="salbum">{count} song{count === 1 ? "" : "s"}</div>
  <div class="votes"></div>
</div>

<style>
  /* The star floats on the cover as a corner chip, in the host's own chip vocabulary
     (`.songcard .thumb .snext` in `web/styles/components/library-row.css`), instead of sitting
     in the card's `save` track: that track's `auto` column took its min-content from the 40 px
     save button, which is what widened the card on a phone. The play-next chip keeps the other
     corner and the kept mark the top centre. */
  .songcard .thumb .starchip {
    position: absolute;
    top: var(--chip);
    right: var(--chip);
    z-index: 3;
    width: 28px;
    height: 28px;
    min-width: 28px;
    min-height: 28px;
    padding: 0;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: #0b0c11cc;
    color: #eef1f5;
    border: 1px solid #ffffff2e;
    box-shadow: none;
    backdrop-filter: blur(6px);
  }

  .songcard .thumb .starchip svg {
    width: 14px;
    height: 14px;
  }

  /* Starred changes the glyph, not the box, so the chip never reflows. */
  .songcard .thumb .starchip[aria-pressed="true"] {
    color: var(--accent);
    border-color: #ffffff2e;
    background: #0b0c11cc;
  }
</style>
