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
  import { SVG } from "../../lib/ui/icons";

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
  class="ghost lsave keep-control"
  class:on={view.phase === "kept"}
  class:armed={view.phase === "failed"}
  data-phase={view.phase}
  title={view.title}
  aria-label={view.label}
  aria-pressed={view.pressed}
  aria-busy={view.busy}
  disabled={view.disabled}
  onclick={download}
>
  <span class="keep-glyph" aria-hidden="true">
    {#if view.phase === "downloading"}
      {@html SVG.download(16)}
    {:else if view.phase === "kept"}
      {@html SVG.downloaded(16)}
    {:else if view.phase === "failed"}
      {@html SVG.retry(16)}
    {:else}
      {@html SVG.download(16)}
    {/if}
  </span>
</button>
