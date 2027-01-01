<script lang="ts">
  /* SwiftUI Blocks Bouncy Letters Text, translated to CSS: each character rises, tilts and
   * settles left to right. Keyed on `trigger` so a new track replays the entrance. */
  interface Props {
    text: string;
    tag?: string;
    trigger?: unknown;
    class?: string;
  }

  let { text, tag = "span", trigger, class: className = "" }: Props = $props();
  const chars = $derived(Array.from(text));
  const rootClass = $derived(className ? `bouncy-text ${className}` : "bouncy-text");
</script>

<svelte:element this={tag} class={rootClass}>
  <span class="bouncy-sr">{text}</span>
  {#key trigger}
    <span class="bouncy-visible" aria-hidden="true">
      {#each chars as char, index}
        <span class="bouncy-char" style:--i={index}>{char}</span>
      {/each}
    </span>
  {/key}
</svelte:element>

<style>
  .bouncy-sr {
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
  .bouncy-visible {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: baseline;
    max-width: 100%;
    vertical-align: baseline;
  }
  .bouncy-char {
    display: inline-block;
    white-space: pre;
    transform-origin: 50% 85%;
    animation: bouncy-char-in 520ms cubic-bezier(.22, .8, .32, 1) both;
    animation-delay: calc(var(--i) * 24ms);
  }
  @keyframes bouncy-char-in {
    0% { opacity: 0; transform: translateY(.34em) scale(.82, .9) rotate(-3deg); }
    46% { opacity: 1; transform: translateY(-.14em) scale(1.03, 1.06) rotate(1.5deg); }
    72% { transform: translateY(.035em) scale(.99, .96) rotate(-.6deg); }
    100% { opacity: 1; transform: translateY(0) scale(1) rotate(0); }
  }
  @media (prefers-reduced-motion: reduce) {
    .bouncy-char { animation: none; opacity: 1; transform: none; }
  }
</style>
