<script lang="ts">
  import type { PlayerStore } from "../../lib/player/store.svelte";
  import QueuePanel from "../QueuePanel.svelte";

  interface Props {
    player: PlayerStore;
    open: boolean;
    onclose: () => void;
    /** Element id that opened this sheet; QueuePanel returns focus there on close. */
    returnFocus?: string;
  }

  let { player, open, onclose, returnFocus = "#qgrip" }: Props = $props();
</script>

<!-- Reuse the site's queue surface and controls; only its anchor changes in compact mode. -->
<QueuePanel {player} {open} {onclose} {returnFocus} />
