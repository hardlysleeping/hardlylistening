<script lang="ts">
  import { onMount, type Snippet } from "svelte";

  let { opener, name, onclose, children, preview }: {
    opener: HTMLButtonElement;
    name: string;
    onclose: () => void;
    children: Snippet;
    preview?: Snippet;
  } = $props();

  let dialog: HTMLDialogElement;
  onMount(() => {
    const trigger = opener;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute("open", "");
    dialog.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });

    // The opening finger can lift over an option or the backdrop on iOS.
    // Only a new press or a keyboard action may select or dismiss.
    let fresh = true;
    function outside(event: PointerEvent) {
      fresh = false;
      if (event.target === dialog || !dialog.contains(event.target as Node)) onclose();
    }
    function keyboard(event: KeyboardEvent) {
      fresh = false;
      if (event.key === "Escape") onclose();
    }
    function release(event: MouseEvent) {
      if (!fresh || !event.detail) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", keyboard, true);
    window.addEventListener("click", release, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", keyboard, true);
      window.removeEventListener("click", release, true);
      dialog.close?.();
      trigger.focus({ preventScroll: true });
    };
  });
</script>

<dialog bind:this={dialog} aria-label={`Actions for ${name}`} oncancel={onclose}>
  {#if preview}<div class="menu-preview">{@render preview()}</div>{/if}
  <div class="options">{@render children()}</div>
</dialog>

<style>
  dialog {
    position: fixed; inset: 0; margin: auto; z-index: 100;
    width: min(270px, 90vw); height: fit-content; max-height: 80vh; padding: 0;
    background: color-mix(in srgb, var(--panel) 88%, transparent); color: var(--text);
    border: 1px solid color-mix(in srgb, #fff 16%, var(--line));
    border-radius: 20px; box-shadow: 0 22px 56px -14px #000d, inset 0 1px 0 color-mix(in srgb, #fff 18%, transparent);
    -webkit-backdrop-filter: blur(22px) saturate(1.3); backdrop-filter: blur(22px) saturate(1.3);
    overflow: auto;
  }
  .menu-preview {
    padding: 10px 10px 0;
  }
  .menu-preview :global(.preview-card) {
    display: grid; gap: 8px; padding: 8px 8px 10px; border-radius: 13px;
    background: linear-gradient(180deg, color-mix(in srgb, var(--panel2) 74%, transparent), color-mix(in srgb, var(--panel) 62%, transparent));
    border: 1px solid color-mix(in srgb, #fff 12%, var(--line));
  }
  .menu-preview :global(.preview-art) {
    height: 112px; border-radius: 9px; overflow: hidden; background: var(--panel2);
  }
  .menu-preview :global(.preview-art .acover) { width: 100%; height: 100%; aspect-ratio: auto; border-radius: 0; }
  .menu-preview :global(.preview-text) { display: grid; gap: 2px; min-width: 0; padding: 0 2px; }
  .menu-preview :global(.preview-text b),
  .menu-preview :global(.preview-text span) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .menu-preview :global(.preview-text b) { font-size: 13.5px; }
  .menu-preview :global(.preview-text span) { color: var(--dim); font-size: 11.5px; }
  dialog::backdrop { background: #0005; }
  .options { display: grid; padding: 6px; }
  .options :global(button) {
    display: flex; gap: 12px; align-items: center; justify-content: flex-start;
    width: 100%; min-height: 46px; padding: 8px 12px;
    border: none; border-radius: 10px; background: transparent;
    font: inherit; font-size: 15px; color: inherit;
  }
  .options :global(button:is(:active,:focus-visible)) { background: var(--panel); }
</style>
