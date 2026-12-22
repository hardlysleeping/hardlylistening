<script lang="ts">
  import { INCOGNITO_REASONS, type IncognitoState } from "../lib/hardly/incognito";
  import { incognitoIcon } from "../lib/ui/icons";

  interface Props {
    state: IncognitoState;
    ontoggle: () => void | Promise<unknown>;
  }
  let { state, ontoggle }: Props = $props();

  const shown = $derived(state.support !== "plain");
  const disabled = $derived(state.busy || !state.available);
  const message = $derived(
    state.busy
      ? "Saving…"
      : state.error
        ? state.error
        : state.support === "outdated"
          ? INCOGNITO_REASONS.outdated
          : state.enabled
            ? "On — only you see your plays."
            : "Off — your plays appear in Activity.",
  );
</script>

{#if shown}
  <div class="incognito-toggle">
    <!-- The server and website both expose the switch as aria-checked plus the legacy aria-pressed. -->
    <!-- svelte-ignore a11y_role_supports_aria_props -->
    <button
      type="button"
      id="incognito-toggle"
      role="switch"
      aria-checked={state.enabled}
      aria-pressed={state.enabled}
      aria-describedby="incognito-state"
      class:on={state.enabled}
      disabled={disabled}
      onclick={() => void ontoggle()}
    >
      <span aria-hidden="true">{@html incognitoIcon()}</span>
      <span>Incognito</span>
    </button>
    <small id="incognito-state" role={state.error ? "alert" : "status"}>{message}</small>
  </div>
{/if}
