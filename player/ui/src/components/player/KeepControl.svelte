<script lang="ts">
  /* Keep one song on this device, from the compact bar or the fullscreen foot.
   *
   * The placement is the host's add-to-library slot (`#plsave`, `#pfsave`): same box, same
   * `.ghost.lsave` states, so the row and the player read as one control. What differs is the
   * action — this client keeps a copy for offline playback (`KeepStore.keep`), the same action a
   * song row's `.sdl` button takes, and removal stays in the Downloads list.
   */
  import type { KeepStore } from "../../lib/keep/store.svelte";
  import type { Song } from "../../lib/subsonic";
  import { keepControlView } from "../../lib/player/keep-control";

  interface Props {
    keep: KeepStore;
    song: Song;
  }

  let { keep, song }: Props = $props();

  let failedId = $state<string | null>(null);
  const view = $derived(keepControlView(keep, song, failedId));

  $effect(() => {
    // A past failure belongs to the song it was tried on, never to the next track.
    song.id;
    failedId = null;
  });

  function download(event: MouseEvent): void {
    event.stopPropagation();
    if (view.disabled) return;
    const id = song.id;
    failedId = null;
    void keep.keep(song).then((ok) => {
      if (!ok && !keep.has(id)) failedId = id;
    });
  }
</script>

<button
  type="button"
  class="ghost lsave"
  class:on={view.phase === "kept"}
  class:armed={view.phase === "failed"}
  title={view.title}
  aria-label={view.label}
  aria-pressed={view.pressed}
  aria-busy={view.busy}
  disabled={view.disabled}
  onclick={download}
>
  {#if view.phase === "downloading"}
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 4v10"/><path d="m8 10 4 4 4-4"/><path d="M5 20h14"/></svg>
  {:else if view.phase === "kept"}
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>
  {:else}
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 20h14"/></svg>
  {/if}
</button>
