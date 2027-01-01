<script lang="ts">
  /* The SwiftUI Blocks Now Playing Bars mark: 3–5 thin bars bounce out of step while playing and
   * settle to short still bars when paused. CSS only, so a paused row costs nothing. */
  interface Props {
    playing?: boolean;
    count?: number;
    label?: string;
  }
  let { playing = false, count = 4, label }: Props = $props();
  const bars = $derived(Array.from({ length: Math.min(5, Math.max(3, Math.round(count))) }, (_, index) => index));
</script>

<span
  class="now-playing-bars"
  class:playing
  role={label ? "img" : undefined}
  aria-label={label}
  aria-hidden={label ? undefined : "true"}
>
  {#each bars as index (index)}<i style:--bar={index}></i>{/each}
</span>

<style>
  .now-playing-bars {
    display: inline-flex;
    align-items: flex-end;
    justify-content: center;
    gap: 2px;
    width: 18px;
    height: 15px;
    color: var(--accent);
    vertical-align: -2px;
  }
  .now-playing-bars i {
    display: block;
    width: 2.5px;
    height: 100%;
    border-radius: 999px;
    background: currentColor;
    transform-origin: bottom;
    transform: scaleY(0.35);
  }
  .now-playing-bars.playing i {
    animation: now-bars-bounce calc(1.15s + var(--bar) * 0.21s) linear infinite;
    animation-delay: calc(var(--bar) * -0.37s);
  }
  .now-playing-bars.playing i:nth-child(2) { animation-duration: 1.37s; }
  .now-playing-bars.playing i:nth-child(3) { animation-duration: 1.62s; }
  .now-playing-bars.playing i:nth-child(4) { animation-duration: 1.23s; }
  .now-playing-bars.playing i:nth-child(5) { animation-duration: 1.48s; }
  @keyframes now-bars-bounce {
    0% { transform: scaleY(0.35); }
    22% { transform: scaleY(0.86); }
    45% { transform: scaleY(0.46); }
    68% { transform: scaleY(1); }
    100% { transform: scaleY(0.35); }
  }
  @media (prefers-reduced-motion: reduce) {
    .now-playing-bars.playing i { animation: none; }
    .now-playing-bars.playing i:nth-child(1) { transform: scaleY(0.55); }
    .now-playing-bars.playing i:nth-child(2) { transform: scaleY(0.9); }
    .now-playing-bars.playing i:nth-child(3) { transform: scaleY(0.4); }
    .now-playing-bars.playing i:nth-child(4) { transform: scaleY(0.75); }
    .now-playing-bars.playing i:nth-child(5) { transform: scaleY(0.6); }
  }
</style>
