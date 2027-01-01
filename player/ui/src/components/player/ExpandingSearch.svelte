<script lang="ts">
  /* Behavior modeled on SwiftUI Blocks' ExpandingSearchButton: a round magnifier opens into a
     glass search capsule, focuses the field, and closing clears the text and collapses back.
     Reduce Motion removes the expansion animation. */
  import { tick } from "svelte";

  interface Props {
    value?: string;
    open?: boolean;
    prompt?: string;
    onsubmit?: (event: SubmitEvent) => void;
  }

  let { value = $bindable(""), open = $bindable(false), prompt = "Search", onsubmit }: Props = $props();
  let inputEl = $state<HTMLInputElement>();

  async function openSearch(): Promise<void> {
    open = true;
    await tick();
    inputEl?.focus();
  }

  function closeSearch(): void {
    value = "";
    inputEl?.blur();
    open = false;
  }

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    onsubmit?.(event);
  }

  function onkeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      closeSearch();
    }
  }

  $effect(() => {
    if (!open) return;
    void tick().then(() => inputEl?.focus());
  });
</script>

<div class="hl-exp-search hl-glass-search" class:open>
  {#if !open}
    <button
      type="button"
      class="hl-exp-search__button"
      id="btn-search"
      aria-label="Search"
      title={prompt}
      aria-expanded="false"
      onclick={() => void openSearch()}
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.4 15.4 21 21"/>
      </svg>
    </button>
  {:else}
    <div class="hl-exp-search__form">
      <form onsubmit={submit} role="search">
        <input
          bind:this={inputEl}
          bind:value
          type="search"
          placeholder={prompt}
          aria-label={prompt}
          autocomplete="off"
          autocorrect="off"
          autocapitalize="off"
          spellcheck="false"
          enterkeyhint="search"
          onkeydown={onkeydown}
        />
        {#if value}
          <button type="button" aria-label="Clear search" title="Clear search" onclick={() => (value = "")}>×</button>
        {/if}
        <button type="button" aria-label="Close search" title="Close search" onclick={closeSearch}>
          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
            <path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm3.2 11.8a.75.75 0 0 1-1.06 1.06L12 13.06l-2.14 2.8a.75.75 0 0 1-1.06-1.06L10.94 12 8.8 10.26a.75.75 0 0 1 1.06-1.06L12 11.34l2.14-2.14a.75.75 0 0 1 1.06 1.06L13.06 12l2.14 2.8Z" opacity=".92"/>
          </svg>
        </button>
      </form>
    </div>
  {/if}
</div>
