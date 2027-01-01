<script lang="ts">
  /* A dithered quantised colour field behind the CSS player backgrounds (gradient / aurora /
     orbs / waves / topographic). The plasma shader quantises itself; this covers the rest. */
  import { paintDitheredField } from "../../lib/app/dither";
  import { ditherState } from "../../lib/app/ditherSettings.svelte";

  let { trigger = "", className = "" }: { trigger?: string; className?: string } = $props();
  let canvas = $state<HTMLCanvasElement>();

  $effect(() => {
    if (!ditherState.enabled) return;
    const el = canvas;
    if (!el) return;
    void trigger;
    const draw = () => {
      const style = getComputedStyle(document.documentElement);
      const accent = style.getPropertyValue("--accent").trim() || "#58d3a8";
      const first = style.getPropertyValue("--glow-1").trim() || accent;
      const second = style.getPropertyValue("--glow-2").trim() || accent;
      const third = style.getPropertyValue("--glow-3").trim() || accent;
      paintDitheredField(el, [first, second, third], ditherState.type, ditherState.palette);
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(el);
    return () => observer.disconnect();
  });
</script>

{#if ditherState.enabled}
  <canvas bind:this={canvas} class={className ? `dither-backdrop ${className}` : "dither-backdrop"} aria-hidden="true"></canvas>
{/if}
