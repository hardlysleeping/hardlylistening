<script lang="ts">
  import type { PlayerBackground } from "../../lib/app/appearance.svelte";
  import Topographic from "./Topographic.svelte";

  let { kind, active }: { kind: Exclude<PlayerBackground, "plasma">; active: boolean } = $props();
</script>

<div class="player-effect" class:paused={!active} data-effect={kind} aria-hidden="true">
  {#if kind === "topographic"}
    <Topographic {active} animate={active} />
  {:else if kind === "waves"}
    <svg class="wave" viewBox="0 0 240 100" preserveAspectRatio="none">
      <path d="M0 45 Q30 5 60 45 T120 45 T180 45 T240 45 V100 H0Z"/>
    </svg>
    <svg class="wave wave-front" viewBox="0 0 240 100" preserveAspectRatio="none">
      <path d="M0 65 Q30 94 60 65 T120 65 T180 65 T240 65 V100 H0Z"/>
    </svg>
  {:else}
    <div class="field"></div>
    {#if kind === "aurora" || kind === "orbs"}<div class="field second"></div>{/if}
    {#if kind === "orbs"}<div class="field third"></div>{/if}
  {/if}
</div>

<style>
  .field, .wave { position: absolute; pointer-events: none; }
  .field { inset: -32%; }
  [data-effect="gradient"] .field {
    background: linear-gradient(125deg, var(--glow-3) 11%, var(--glow-2) 46%, var(--glow-1) 82%);
    animation: ambient-turn 32s ease-in-out infinite alternate;
  }
  [data-effect="aurora"] { background: var(--glow-3); }
  [data-effect="aurora"] .field {
    background:
      radial-gradient(ellipse 58% 23% at 49% 53%, var(--glow-1), transparent 98%),
      radial-gradient(ellipse 54% 38% at 38% 36%, var(--glow-2), transparent 95%);
    animation: aurora-sway 18s ease-in-out infinite alternate;
  }
  [data-effect="aurora"] .second {
    background: radial-gradient(ellipse 46% 22% at 69% 62%, var(--glow-2), transparent 98%);
    animation: aurora-sway 23s -12s ease-in-out infinite alternate-reverse;
  }
  [data-effect="orbs"] .field {
    inset: 0;
    background: radial-gradient(ellipse 30% 40% at 25% 28%, var(--glow-1), transparent);
    animation: orb-float 17s ease-in-out infinite alternate;
  }
  [data-effect="orbs"] .second {
    background: radial-gradient(ellipse 40% 36% at 75% 63%, var(--glow-2), transparent);
    animation: orb-float 23s -10s ease-in-out infinite alternate-reverse;
  }
  [data-effect="orbs"] .third {
    background: radial-gradient(ellipse 41% 42% at 43% 82%, var(--glow-3), transparent);
    animation: orb-float 29s -8s ease-in-out infinite alternate;
  }
  [data-effect="waves"] {
    background: linear-gradient(155deg, var(--glow-3), color-mix(in srgb, var(--glow-2) 25%, var(--glow-3)));
  }
  [data-effect="topographic"] {
    background: radial-gradient(ellipse at 50% 45%, color-mix(in srgb, var(--glow-3) 26%, transparent), transparent 72%);
  }
  [data-effect="topographic"] :global(.topographic) { position: absolute; inset: 0; }
  .wave {
    inset: 0; width: 200%; height: 100%;
    fill: var(--glow-2); opacity: .76;
    animation: wave-drift 16s linear infinite;
  }
  .wave-front { fill: var(--glow-1); opacity: .52; animation: wave-drift 22s linear infinite reverse; }
  .paused :is(.field, .wave),
  :global(:root[data-document-hidden]) :is(.field, .wave) { animation-play-state: paused; }
  @keyframes ambient-turn {
    from { transform: translate3d(-8%, -5%, 0) rotate(-10deg) scale(1.22); }
    to { transform: translate3d(8%, 5%, 0) rotate(14deg) scale(1.22); }
  }
  @keyframes aurora-sway {
    from { transform: translate3d(-6%, 3%, 0) rotate(-12deg); }
    to { transform: translate3d(10%, -6%, 0) rotate(18deg) scaleY(1.3); }
  }
  @keyframes orb-float {
    from { transform: translate3d(-9%, 4%, 0); }
    to { transform: translate3d(18%, -14%, 0) scale(1.15); }
  }
  @keyframes wave-drift { to { transform: translate3d(-50%, 0, 0); } }
  @media (prefers-reduced-motion: reduce) {
    .player-effect :is(.field, .wave) { animation: none; }
  }
</style>
