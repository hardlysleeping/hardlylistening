<script lang="ts">
  /* Dithered copy of the playing artwork for the compact/fullscreen player. It overlays the
     original only when Bayer dither and "Dither player artwork" are on. */
  import { ditherImageUrl } from "../../lib/app/dither";
  import { ditherState } from "../../lib/app/ditherSettings.svelte";

  let { src }: { src: string } = $props();
  let url = $state<string | null>(null);
  $effect(() => {
    const active = ditherState.enabled && ditherState.playerArt && Boolean(src);
    if (!active) { url = null; return; }
    let alive = true;
    url = null;
    void ditherImageUrl(src, ditherState.type, ditherState.palette).then((next) => {
      if (alive) url = next;
    });
    return () => { alive = false; };
  });
</script>

{#if url && ditherState.enabled && ditherState.playerArt}
  <img class="glitch-art dither-art" src={url} alt="" aria-hidden="true" draggable="false" />
{/if}
