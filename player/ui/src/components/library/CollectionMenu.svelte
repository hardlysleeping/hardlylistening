<script lang="ts">
  import { onMount, type Snippet } from "svelte";

  let { opener, name, onclose, children }: {
    opener: HTMLButtonElement;
    name: string;
    onclose: () => void;
    children: Snippet;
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
  <div class="options">{@render children()}</div>
</dialog>

<style>
  dialog {
    position: fixed; inset: 0; margin: auto; z-index: 100;
    width: min(256px, 90vw); height: fit-content; max-height: 80vh; padding: 0;
    background: var(--panel2); color: var(--text); border: 1px solid var(--line);
    border-radius: 16px; box-shadow: 0 12px 36px #0008;
  }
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
