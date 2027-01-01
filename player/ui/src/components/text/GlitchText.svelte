<script lang="ts">
  /* SwiftUI Blocks Glitch Text, translated to CSS: red and cyan copies slice and jitter across
   * the text for a short entrance, then fade out and leave the legible base. */
  interface Props {
    text: string;
    trigger?: unknown;
    class?: string;
  }

  let { text, trigger, class: className = "" }: Props = $props();
  const rootClass = $derived(className ? `glitch-text ${className}` : "glitch-text");
</script>

<span class={rootClass}>
  <span class="glitch-sr">{text}</span>
  {#key trigger}
    <span class="glitch-stage" aria-hidden="true">
      <span class="glitch-layer glitch-layer-red">{text}</span>
      <span class="glitch-layer glitch-layer-cyan">{text}</span>
      <span class="glitch-layer glitch-layer-base">{text}</span>
    </span>
  {/key}
</span>

<style>
  .glitch-text { display: inline; }
  .glitch-sr {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }
  .glitch-stage {
    display: inline-grid;
    max-width: 100%;
    vertical-align: baseline;
    pointer-events: none;
  }
  .glitch-layer {
    grid-area: 1 / 1;
    display: block;
    min-width: 0;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  .glitch-layer-base {
    color: inherit;
    animation: glitch-base 360ms cubic-bezier(.2, .7, .25, 1) both;
  }
  .glitch-layer-red {
    color: #ff3d6e;
    animation: glitch-red 360ms steps(1, end) both;
  }
  .glitch-layer-cyan {
    color: #2de2ff;
    animation: glitch-cyan 360ms steps(1, end) both;
  }
  @keyframes glitch-base {
    0% { transform: translateX(-.055em); text-shadow: -.09em 0 rgba(255, 61, 110, .7), .09em 0 rgba(45, 226, 255, .7); }
    18% { transform: translateX(.06em) translateY(-.015em); text-shadow: -.12em 0 rgba(255, 61, 110, .75), .12em 0 rgba(45, 226, 255, .75); }
    36% { transform: translateX(-.035em) translateY(.008em); text-shadow: -.075em 0 rgba(255, 61, 110, .6), .075em 0 rgba(45, 226, 255, .6); }
    58% { transform: translateX(.018em); text-shadow: -.03em 0 rgba(255, 61, 110, .4), .03em 0 rgba(45, 226, 255, .4); }
    78% { transform: translateX(-.008em); text-shadow: -.012em 0 rgba(255, 61, 110, .2), .012em 0 rgba(45, 226, 255, .2); }
    100% { transform: none; text-shadow: 0 0 transparent; }
  }
  @keyframes glitch-red {
    0% { opacity: .85; transform: translate(-.12em, 0); clip-path: inset(0 0 58% 0); }
    14% { opacity: .8; transform: translate(.16em, -.02em); clip-path: inset(38% 0 24% 0); }
    28% { opacity: .65; transform: translate(-.11em, .015em); clip-path: inset(8% 0 70% 0); }
    43% { opacity: .55; transform: translate(.09em, 0); clip-path: inset(62% 0 4% 0); }
    58% { opacity: .4; transform: translate(-.055em, -.008em); clip-path: inset(22% 0 56% 0); }
    74% { opacity: .22; transform: translate(.03em, 0); clip-path: inset(70% 0 12% 0); }
    100% { opacity: 0; transform: translate(.015em, 0); clip-path: inset(50% 0 50% 0); }
  }
  @keyframes glitch-cyan {
    0% { opacity: .85; transform: translate(.12em, 0); clip-path: inset(46% 0 0 0); }
    14% { opacity: .8; transform: translate(-.14em, .02em); clip-path: inset(12% 0 62% 0); }
    28% { opacity: .65; transform: translate(.1em, -.015em); clip-path: inset(64% 0 6% 0); }
    43% { opacity: .55; transform: translate(-.08em, 0); clip-path: inset(20% 0 58% 0); }
    58% { opacity: .4; transform: translate(.05em, .008em); clip-path: inset(0 0 74% 0); }
    74% { opacity: .22; transform: translate(-.025em, 0); clip-path: inset(34% 0 44% 0); }
    100% { opacity: 0; transform: translate(-.015em, 0); clip-path: inset(50% 0 50% 0); }
  }
  @media (prefers-reduced-motion: reduce) {
    .glitch-layer-base { animation: none; transform: none; text-shadow: none; }
    .glitch-layer-red, .glitch-layer-cyan { display: none; animation: none; }
  }
</style>
