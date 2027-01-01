<script lang="ts">
  /* One plasma background canvas for the player surfaces. The shader and palette
     sampler live in the shared `web/js/player-bg.js` module, imported once by the entry point. */
  import { playerBg, type PlayerBgApi } from "../../lib/player/neural-bg";
  import { ditherState } from "../../lib/app/ditherSettings.svelte";
  import { paletteLevels } from "../../lib/app/dither";

  const DITHER_TYPE: Record<string, number> = { bayer2: 0, bayer4: 1, bayer8: 2, noise: 3, threshold: 4 };

  interface Props {
    className?: string;
    url?: string | null;
    title?: string;
    active?: boolean;
    animate?: boolean;
    image?: HTMLImageElement | null;
  }

  let { className = "", url = null, title = "", active = false, animate = true, image = null }: Props = $props();
  let canvas: HTMLCanvasElement | undefined = $state();

  $effect(() => {
    const el = canvas;
    if (!el) return;
    const api: PlayerBgApi | undefined = playerBg();
    api?.apply(el, {
      url: url ?? "", title, image: image ?? undefined, active, animate,
      dither: ditherState.enabled,
      ditherType: DITHER_TYPE[ditherState.type] ?? 1,
      ditherLevels: paletteLevels(ditherState.palette),
    });
  });

  $effect(() => {
    const el = canvas;
    if (!el) return;
    return () => playerBg()?.release(el);
  });
</script>

<canvas class={className} aria-hidden="true" bind:this={canvas}></canvas>
