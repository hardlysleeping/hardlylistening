<script lang="ts">
  import type { PageBackground } from "../lib/app/appearance.svelte";
  import { artworkBands, drawParticleField } from "../lib/ui/page-background";
  import Topographic from "./player/Topographic.svelte";

  let { mode, url, active, animate = true }: { mode: PageBackground; url: string; active: boolean; animate?: boolean } = $props();
  let canvas = $state<HTMLCanvasElement>();
  let shown = $state("");
  let previous = $state("");

  function show(next: string): void {
    if (next === shown) return;
    previous = shown;
    shown = next;
  }

  $effect(() => {
    if (mode !== "gradient" || !active) return;
    const cover = url;
    let cancelled = false;
    const update = () => {
      if (document.hidden) return;
      const sampled = cover ? artworkBands(cover) : Promise.resolve(null);
      void sampled.then((bands) => {
        if (cancelled) return;
        show(bands?.some(Boolean)
          ? bands.map((rgb) => rgb
            ? `color-mix(in srgb, var(--bg), rgb(${rgb.join(" ")}) var(--page-tint))`
            : "var(--bg)").join(", ")
          : "");
      });
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", update);
    };
  });

  $effect(() => {
    if (mode === "particles" && active && canvas) return drawParticleField(canvas, animate);
  });
</script>

{#if mode === "gradient"}
  <div class="page-effect gradient" aria-hidden="true">
    <div class="gradient-layer" style:--page-stops={previous || undefined}></div>
    {#key shown}
      <div class="gradient-layer incoming" style:--page-stops={shown || undefined}></div>
    {/key}
  </div>
{:else if mode === "particles" && active}
  <canvas class="page-effect particles" bind:this={canvas} aria-hidden="true"></canvas>
{:else if mode === "topographic" && active}
  <div class="page-effect topographic-page" aria-hidden="true"><Topographic active={active} animate={animate} /></div>
{/if}

<style>
  .page-effect { position: fixed; inset: 0; z-index: -2; pointer-events: none; }
  .gradient { --page-tint: 24%; }
  :global(:root[data-theme="light"]) .gradient { --page-tint: 13%; }
  :global(:root[data-theme="oled"]) .gradient { --page-tint: 17%; }
  .gradient-layer {
    position: absolute; inset: 0;
    background: linear-gradient(180deg, var(--page-stops, var(--bg), var(--bg), var(--bg)));
  }
  .incoming { animation: page-gradient-fade 440ms ease-out both; }
  :global(:root[data-document-hidden]) .incoming { animation-play-state: paused; }
  @keyframes page-gradient-fade { from { opacity: 0; } to { opacity: 1; } }
  .particles { width: 100%; height: 100%; }
  .topographic-page { opacity: .42; }
  :global(:root[data-theme="light"]) .particles { filter: invert(1); opacity: .8; }
  @media (prefers-reduced-motion: reduce) { .incoming { animation: none; } }
</style>
