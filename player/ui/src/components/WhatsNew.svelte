<script lang="ts">
  /* The What's New sheet: shown once for every newer version, rows enter with a short
     stagger, and the seen version is recorded only when the sheet is closed. */
  import { releaseFor } from "../lib/app/whatsNew";

  let { open, version, onclose }: { open: boolean; version: string; onclose: () => void } = $props();
  const release = $derived(releaseFor(version));
  let continueButton = $state<HTMLButtonElement>();

  $effect(() => {
    if (!open) return;
    void Promise.resolve().then(() => continueButton?.focus({ preventScroll: true }));
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); onclose(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
</script>

{#if open}
  <button type="button" class="whatsnew-scrim" aria-label="Close what's new" tabindex="-1" onclick={onclose}></button>
  <div class="whatsnew-sheet" role="dialog" aria-modal="true" aria-labelledby="whatsnew-title">
    <header class="whatsnew-head">
      <div>
        <h2 id="whatsnew-title">{release.title}</h2>
        <span class="whatsnew-version">v{release.version}</span>
      </div>
      <button type="button" class="whatsnew-close" aria-label="Close what's new" onclick={onclose}>×</button>
    </header>
    <ul class="whatsnew-list">
      {#each release.items as item, index (item)}
        <li style:--i={index}>
          <span class="whatsnew-dot" aria-hidden="true"></span>
          <span>{item}</span>
        </li>
      {/each}
    </ul>
    <footer class="whatsnew-foot">
      <button type="button" class="whatsnew-continue" bind:this={continueButton} onclick={onclose}>Continue</button>
    </footer>
  </div>
{/if}

<style>
  .whatsnew-scrim {
    position: fixed; inset: 0; z-index: 300; width: 100%; height: 100%;
    padding: 0; border: 0;
    background: rgba(4, 4, 8, .58);
    -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px);
  }
  .whatsnew-sheet {
    position: fixed; z-index: 301; left: 0; right: 0; bottom: 0; margin: 0 auto;
    width: min(100%, 520px); max-height: min(86dvh, 720px); overflow: auto;
    display: flex; flex-direction: column; gap: 18px;
    box-sizing: border-box; padding: 26px 24px calc(18px + var(--safe-b, 0px));
    border-radius: 28px 28px 0 0;
    border: 1px solid color-mix(in srgb, #fff 16%, var(--line));
    border-bottom: 0;
    background: linear-gradient(180deg, color-mix(in srgb, var(--panel2) 86%, transparent), color-mix(in srgb, var(--panel) 94%, transparent));
    -webkit-backdrop-filter: blur(26px) saturate(1.35); backdrop-filter: blur(26px) saturate(1.35);
    box-shadow: 0 -18px 60px -20px #000d, inset 0 1px 0 color-mix(in srgb, #fff 18%, transparent);
    animation: whatsnew-up .34s cubic-bezier(.2,.85,.25,1);
  }
  @media (min-width: 761px) {
    .whatsnew-sheet {
      top: 50%; bottom: auto; transform: translateY(-50%);
      border-radius: 24px; border-bottom: 1px solid color-mix(in srgb, #fff 16%, var(--line));
      animation: whatsnew-center .32s cubic-bezier(.2,.85,.25,1);
    }
  }
  .whatsnew-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
  .whatsnew-head h2 { margin: 0; font-size: 25px; line-height: 1.15; letter-spacing: -.02em; }
  .whatsnew-version { display: inline-block; margin-top: 4px; color: var(--dim); font-size: 12px; font-weight: 600; }
  .whatsnew-close {
    width: 34px; height: 34px; min-width: 34px; min-height: 34px; padding: 0;
    border-radius: 50%; border: 1px solid var(--line); background: var(--panel);
    color: var(--text); font-size: 20px; line-height: 1;
  }
  .whatsnew-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 15px; }
  .whatsnew-list li {
    display: grid; grid-template-columns: 14px minmax(0, 1fr); gap: 12px;
    align-items: start; font-size: 14px; line-height: 1.42; color: var(--text);
    opacity: 0; transform: translateY(18px);
    animation: whatsnew-row .5s cubic-bezier(.2,.9,.25,1.08) forwards;
    animation-delay: min(calc(var(--i, 0) * 0.12s), 0.6s);
  }
  .whatsnew-dot {
    width: 8px; height: 8px; margin-top: 6px; border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 10px color-mix(in srgb, var(--accent) 65%, transparent);
  }
  .whatsnew-foot { display: flex; justify-content: flex-end; padding-top: 4px; }
  .whatsnew-continue {
    min-height: 44px; padding: 0 24px; border: 0; border-radius: 999px;
    background: var(--accent); color: var(--accent-ink, #08110d);
    font: inherit; font-size: 14px; font-weight: 700;
  }
  @keyframes whatsnew-up { from { transform: translateY(100%); } to { transform: translateY(0); } }
  @keyframes whatsnew-center { from { opacity: 0; transform: translateY(-46%) scale(.96); } to { opacity: 1; transform: translateY(-50%) scale(1); } }
  @keyframes whatsnew-row { to { opacity: 1; transform: none; } }
  @media (prefers-reduced-motion: reduce) {
    .whatsnew-sheet { animation: none; }
    .whatsnew-list li { opacity: 1; transform: none; animation: none; }
  }
</style>
