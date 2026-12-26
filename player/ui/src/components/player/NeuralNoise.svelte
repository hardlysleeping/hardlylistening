<script lang="ts">
  /* One neural-noise background canvas for the player surfaces. The shader and palette
     sampler live in the shared `web/js/player-bg.js` module, imported once by the entry point. */
  import { playerBg, type PlayerBgApi } from "../../lib/player/neural-bg";

  interface Props {
    className?: string;
    url?: string | null;
    title?: string;
    active?: boolean;
    image?: HTMLImageElement | null;
  }

  let { className = "", url = null, title = "", active = false, image = null }: Props = $props();
  let canvas: HTMLCanvasElement | undefined = $state();

  $effect(() => {
    const el = canvas;
    if (!el) return;
    const api: PlayerBgApi | undefined = playerBg();
    api?.apply(el, { url: url ?? "", title, image: image ?? undefined, active });
  });

  $effect(() => {
    const el = canvas;
    if (!el) return;
    return () => playerBg()?.release(el);
  });
</script>

<canvas class={className} aria-hidden="true" bind:this={canvas}></canvas>
