<script lang="ts">
  import type { Library } from "../lib/library/store.svelte";
  import type { SocialDiscussionKind, SocialMember } from "../lib/hardly/social";
  import { socialPreferences } from "../lib/app/socialPrefs.svelte";
  import SocialThread from "./SocialThread.svelte";

  interface Props {
    library: Library;
    kind: SocialDiscussionKind;
    target: string;
    title?: string;
    /** Trigger text; pass an icon glyph where the row is narrow. */
    label?: string;
    onmember?: (member: SocialMember) => void;
  }

  let { library, kind, target, title, label = "Discuss", onmember }: Props = $props();
  let open = $state(false);

  const supported = $derived(
    socialPreferences.enabled && library.socialSupport() === "available",
  );
</script>

{#if supported}
  <button
    type="button"
    class="social-control"
    aria-label={title ? `Votes and comments for ${title}` : "Votes and comments"}
    onclick={(event) => {
      event.stopPropagation();
      open = true;
    }}
  >{label}</button>
  {#if open}
    <SocialThread {library} {kind} {target} {title} {onmember} onclose={() => (open = false)} />
  {/if}
{/if}

<style>
  .social-control {
    border: 1px solid var(--line, #34343d);
    background: transparent;
    color: var(--dim, #b7b7c2);
    border-radius: 999px;
    min-height: 30px;
    padding: 3px 9px;
    font: inherit;
    font-size: 0.78rem;
    line-height: 1.2;
  }

  .social-control:hover {
    color: var(--text, #f2f2f4);
    border-color: var(--accent, #e67845);
  }
</style>
