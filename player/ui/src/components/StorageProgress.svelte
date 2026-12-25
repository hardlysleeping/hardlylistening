<script lang="ts">
  /* Visible feedback while the folder picker is open and kept songs move into the chosen
   * folder. Rust reports each copied item on `hl:keep-storage`; before the first report this
   * shows the choosing phase with an indeterminate bar. */
  import { storageMoveLabel, type KeepStore } from "../lib/keep/store.svelte";

  interface Props {
    keep: KeepStore;
  }

  let { keep }: Props = $props();
</script>

{#if keep.storageBusy}
  <div class="storage-progress" role="status" aria-live="polite">
    <p>{storageMoveLabel(keep.storageMove, keep.storageMovingFrom)}</p>
    {#if keep.storageMove && keep.storageMove.total > 0}
      <progress
        max={keep.storageMove.total}
        value={keep.storageMove.done}
        aria-label="Moving kept songs"
      ></progress>
    {:else}
      <div class="storage-indeterminate" aria-hidden="true"><span></span></div>
    {/if}
  </div>
{/if}

<style>
  .storage-progress {
    display: grid;
    gap: 6px;
    min-width: 0;
  }

  .storage-progress p {
    margin: 0;
    color: var(--dim);
    font-size: 12.5px;
    line-height: 1.4;
  }

  .storage-progress progress {
    width: 100%;
    height: 6px;
    border: 0;
    border-radius: 999px;
    overflow: hidden;
    background: var(--panel2);
    -webkit-appearance: none;
    appearance: none;
  }

  .storage-progress progress::-webkit-progress-bar {
    background: var(--panel2);
    border-radius: 999px;
  }

  .storage-progress progress::-webkit-progress-value {
    background: var(--accent);
    border-radius: 999px;
  }

  .storage-progress progress::-moz-progress-bar {
    background: var(--accent);
    border-radius: 999px;
  }

  .storage-indeterminate {
    height: 6px;
    border-radius: 999px;
    overflow: hidden;
    background: var(--panel2);
  }

  .storage-indeterminate span {
    display: block;
    width: 40%;
    height: 100%;
    border-radius: 999px;
    background: var(--accent);
    animation: storage-slide 1.1s ease-in-out infinite;
  }

  @keyframes storage-slide {
    from { transform: translateX(-100%); }
    to { transform: translateX(250%); }
  }

  @media (prefers-reduced-motion: reduce) {
    .storage-indeterminate span {
      width: 100%;
      transform: none;
      animation: none;
      opacity: 0.55;
    }
  }
</style>
