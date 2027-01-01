<script lang="ts">
  /* SwiftUI Motion Library ScrambleText, translated to a short left-to-right reveal: random
   * glyphs replace unresolved characters, then resolve to the real string. Replays on `text`
   * or `trigger` changes; reduced motion shows the text straight away. */
  interface Props {
    text: string;
    trigger?: unknown;
    class?: string;
    durationMs?: number;
  }

  interface Cell {
    char: string;
    scramble: boolean;
  }

  const GLYPHS = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#%&*");
  const FRAME_MS = 30;
  const DEFAULT_DURATION_MS = 650;

  function prepare(source: string): Cell[] {
    return Array.from(source, (char) => ({ char, scramble: !/\s/.test(char) }));
  }

  function scramble(cells: Cell[], revealed: number): string {
    let output = "";
    for (let index = 0; index < cells.length; index += 1) {
      const cell = cells[index];
      if (!cell) continue;
      if (!cell.scramble || index < revealed) {
        output += cell.char;
      } else {
        const glyph = GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
        output += glyph ?? cell.char;
      }
    }
    return output;
  }

  let { text, trigger, class: className = "", durationMs = DEFAULT_DURATION_MS }: Props = $props();
  const rootClass = $derived(className ? `scramble-text ${className}` : "scramble-text");
  let shown = $state("");

  $effect(() => {
    const source = text;
    void trigger;
    const cells = prepare(source);
    const limit = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;

    if (typeof window === "undefined") {
      shown = source;
      return;
    }

    const motion = typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
    if ((motion?.matches ?? false) || cells.length === 0 || limit <= 0) {
      shown = source;
      return;
    }

    const startedAt = performance.now();
    let timer = 0;
    const onMotion = () => {
      if (!motion?.matches) return;
      window.clearInterval(timer);
      shown = source;
    };
    const step = () => {
      const elapsed = performance.now() - startedAt;
      if (elapsed >= limit) {
        window.clearInterval(timer);
        shown = source;
        return;
      }
      shown = scramble(cells, Math.floor(cells.length * (elapsed / limit)));
    };

    shown = scramble(cells, 0);
    timer = window.setInterval(step, FRAME_MS);
    motion?.addEventListener?.("change", onMotion);
    return () => {
      window.clearInterval(timer);
      motion?.removeEventListener?.("change", onMotion);
    };
  });
</script>

<span class={rootClass}>
  <span class="scramble-sr">{text}</span>
  <span class="scramble-visible" aria-hidden="true">{shown}</span>
</span>

<style>
  .scramble-text { display: inline; }
  .scramble-sr {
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
  .scramble-visible {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
