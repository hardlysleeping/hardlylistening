<script lang="ts">
  import Cover from "./Cover.svelte";
  import type { Library } from "../lib/library/store.svelte";
  import type { HardlyPin } from "../lib/hardly/pins";
  import type { Song } from "../lib/subsonic";
  import { socialPreferences } from "../lib/app/socialPrefs.svelte";

  interface Props {
    library: Library;
    title?: string;
    onplay?: (song: Song) => void | Promise<unknown>;
    onalbum?: (albumId: string) => void;
    onplaylist?: (target: string, name?: string) => void;
  }

  let { library, title = "Pins", onplay, onalbum, onplaylist }: Props = $props();
  const supported = $derived(library.pinsSupported && socialPreferences.enabled);
  let busy = $state("");

  function keyOf(pin: HardlyPin): string {
    return pin.kind + "|" + pin.target;
  }

  async function unpin(pin: HardlyPin): Promise<void> {
    const key = keyOf(pin);
    if (busy) return;
    busy = key;
    try {
      await library.togglePin(pin.kind, pin.target, false);
    } catch {
      /* the store exposes the sentence in pinsError */
    } finally {
      busy = "";
    }
  }

  function pinLabel(pin: HardlyPin): string {
    if (pin.song) return pin.song.title || "Untitled";
    return pin.name || pin.target;
  }
  function artwork(pin: HardlyPin) {
    if (pin.kind === "track") return pin.song?.coverArt ?? pin.song?.albumId;
    if (pin.kind === "playlist") return library.playlists?.find(p => p.id === pin.target)?.coverArt;
    return library.albums?.find(a => a.id === pin.albumId)?.coverArt;
  }

  let grid = $state<HTMLUListElement>();
  let edit = $state(false);
  let start = $state(true);
  let end = $state(true);
  function measure() {
    if (!grid) return;
    start = grid.scrollLeft < 2;
    end = grid.scrollLeft + grid.clientWidth >= grid.scrollWidth - 2;
  }
  function page(direction: number) {
    grid?.scrollBy({ left: direction * (grid.clientWidth + 10) });
  }
  $effect(() => {
    const count = library.pins.length;
    if (!count) edit = false;
    if (!grid || !count) return;
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    measure();
    return () => observer.disconnect();
  });
</script>

{#if supported}
  <section class="pins" aria-label={title}>
    <div class="pin-head">
      <h3>{title}</h3>
      {#if library.pins.length}
        <span>{library.pins.length}</span>
        {#if !start || !end}
          <button aria-label="Previous pins" disabled={start} onclick={() => page(-1)}>‹</button>
          <button aria-label="Next pins" disabled={end} onclick={() => page(1)}>›</button>
        {/if}
        <button class="edit" aria-pressed={edit} onclick={() => edit = !edit}>{edit ? "Done" : "Edit"}</button>
      {/if}
    </div>
    {#if library.pinsError}<p role="alert">{library.pinsError}</p>{/if}
    {#if library.pins.length}
      <ul class="pin-list" bind:this={grid} onscroll={measure}>
        {#each library.pins as pin (keyOf(pin))}
          {@const label = pinLabel(pin)}
          {@const kind = pin.kind === "track" ? "Song" : pin.kind === "album" ? "Album" : "Playlist"}
          {@const available = pin.kind === "track" ? pin.song && onplay : pin.kind === "album" ? pin.albumId && onalbum : onplaylist}
          <li>
            <button type="button" class="tile" disabled={!available || edit}
              aria-label={pin.kind === "track" ? `Play ${label}` : `Open ${pin.kind} ${label}`}
              onclick={() => {
                if (pin.kind === "track" && pin.song) void onplay?.(pin.song);
                if (pin.kind === "album" && pin.albumId) onalbum?.(pin.albumId);
                if (pin.kind === "playlist") onplaylist?.(pin.target, pin.name);
              }}>
              <Cover {library} coverArt={artwork(pin)} {label} />
              <small>{kind}{pin.artist || pin.song?.artist ? " · " + (pin.artist || pin.song?.artist) : ""}</small>
              <b>{label}</b>
            </button>
            <button type="button" class="remove" hidden={!edit} aria-label={`Unpin ${label}`}
              disabled={!!busy} onclick={() => void unpin(pin)}>−</button>
          </li>
        {/each}
      </ul>
    {:else}
      <p>No pins yet. Pin a song, album or playlist to see it here.</p>
    {/if}
  </section>
{/if}

<style>
  .pin-head { display:flex; align-items:center; gap:4px; min-height:40px }
  h3 { font-size:16px; margin:0 }
  .pin-head span { margin:0 auto 0 4px; color:var(--dim); font-size:13px }
  button { background:none; color:inherit; border:0; padding:0; font:inherit; cursor:pointer }
  .pin-head button { width:40px; height:40px; font-size:24px }
  .pin-head .edit { width:auto; padding:0 6px; font-size:14px; color:var(--accent); font-weight:600 }
  .pin-head button:disabled { opacity:.35 }
  p { margin:4px 0 8px; color:var(--dim); font-size:14px }
  p[role="alert"] { color:var(--danger,#ff8f8f) }
  .pin-list { display:grid; grid-auto-flow:column; grid-auto-columns:calc((100% - 20px)/3);
    list-style:none; padding:0; margin:4px 0; gap:10px; overflow-x:auto; overscroll-behavior-x:contain;
    scroll-snap-type:x mandatory; scrollbar-width:none }
  li { position:relative; min-width:0; scroll-snap-align:start }
  .tile { display:grid; grid-template-columns:minmax(0,1fr); text-align:left; width:100%; gap:2px }
  .tile:disabled { opacity:.7 }
  .tile:focus-visible { outline-offset:-2px }
  small,b { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
  small { color:var(--dim); font-size:11px; margin-top:4px }
  b { font-size:13px }
  .remove:not([hidden]) { display:grid; place-items:center; position:absolute; top:0; right:0; width:44px; height:44px;
    border-radius:50%; background:#17171ee6; color:white; font-size:26px }
  @media (min-width:700px) { .pin-list { grid-auto-columns:calc((100% - 50px)/6) } }
  @media (prefers-reduced-motion:no-preference) { .pin-list { scroll-behavior:smooth } }
</style>
