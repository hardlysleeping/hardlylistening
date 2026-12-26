<script lang="ts">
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
</script>

{#if supported}
  <section class="pins" aria-label={title}>
    <h3>{title}</h3>
    {#if library.pinsError}<p class="pins-error" role="alert">{library.pinsError}</p>{/if}
    {#if library.pins.length}
      <ul class="pin-list">
        {#each library.pins as pin (keyOf(pin))}
          {@const label = pinLabel(pin)}
          <li class="pin-row">
            <div class="pin-main">
              {#if pin.kind === "track" && pin.song}
                {#if onplay}
                  <button type="button" class="pin-title" aria-label={`Play ${label}`} onclick={() => void onplay(pin.song!)}>
                    <b>{label}</b>
                    <small>{pin.song.artist || "Unknown artist"}</small>
                  </button>
                {:else}
                  <span class="pin-title"><b>{label}</b><small>{pin.song.artist || "Unknown artist"}</small></span>
                {/if}
              {:else if pin.kind === "album" && pin.albumId && onalbum}
                <button type="button" class="pin-title" aria-label={`Open album ${label}`} onclick={() => onalbum(pin.albumId!)}>
                  <b>{label}</b>
                  <small>{pin.artist || "Album"}</small>
                </button>
              {:else if pin.kind === "playlist" && onplaylist}
                <button type="button" class="pin-title" aria-label={`Open playlist ${label}`} onclick={() => onplaylist(pin.target, pin.name)}>
                  <b>{label}</b>
                  <small>Playlist</small>
                </button>
              {:else}
                <span class="pin-title"><b>{label}</b><small>{pin.kind === "album" ? (pin.artist || "Album") : pin.kind === "playlist" ? "Playlist" : pin.target}</small></span>
              {/if}
            </div>
            <button
              type="button"
              class="pin-remove"
              aria-label={`Unpin ${label}`}
              disabled={busy === keyOf(pin)}
              onclick={() => void unpin(pin)}
            >Unpin</button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="pins-empty">No pins yet.</p>
    {/if}
  </section>
{/if}

<style>
  .pins {
    display: grid;
    gap: 8px;
  }

  .pins h3 {
    margin: 0;
    font-size: 0.8rem;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--dim, #9a9aa8);
  }

  .pins-error {
    margin: 0;
    color: #ff8f8f;
    font-size: 0.82rem;
  }

  .pins-empty {
    margin: 0;
    color: var(--dim, #9a9aa8);
    font-size: 0.85rem;
  }

  .pin-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 2px;
  }

  .pin-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 0;
    border-top: 1px solid var(--line, #34343d);
  }

  .pin-main {
    flex: 1 1 auto;
    min-width: 0;
  }

  .pin-title {
    border: 0;
    background: transparent;
    color: inherit;
    padding: 0;
    font: inherit;
    display: grid;
    gap: 1px;
    text-align: left;
    width: 100%;
    min-width: 0;
  }

  .pin-title b,
  .pin-title small {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pin-title small {
    color: var(--dim, #9a9aa8);
    font-size: 0.78rem;
  }

  .pin-remove {
    flex: none;
    border: 1px solid var(--line, #34343d);
    background: transparent;
    color: inherit;
    border-radius: 999px;
    min-height: 30px;
    padding: 2px 9px;
    font: inherit;
    font-size: 0.78rem;
  }

  .pin-remove:disabled {
    opacity: 0.55;
  }
</style>
