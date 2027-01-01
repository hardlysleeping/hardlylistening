<script lang="ts">
  /* One album cover, resolved through the client's transport.
   *
   * The markup and the fallback are the host's: an image when the server has one, and the
   * tile's own gradient with initials when it does not — a cover that fails to load must read
   * as a release without artwork, not as a broken image.
   */
  import { untrack } from "svelte";
  import type { Library } from "../lib/library/store.svelte";
  import { ditherImageUrl } from "../lib/app/dither";
  import { ditherState } from "../lib/app/ditherSettings.svelte";

  interface Props {
    /** The server library's display cache; absent where there is no server. */
    library?: Library;
    coverArt: string | undefined;
    label: string;
    size?: number;
    /** Resolve artwork directly, for a source with no server library behind it. */
    resolve?: (id: string, size?: number) => Promise<string | null>;
  }

  let { library, coverArt, label, size = 300, resolve }: Props = $props();

  let url = $state<string | null>(null);
  let failed = $state(false);
  let visible = $state(false);
  const imageUrl = $derived((library && coverArt ? library.covers[coverArt] : null) ?? url);
  let dithered = $state<string | null>(null);
  let ditheredFor = "";
  $effect(() => {
    const source = imageUrl;
    if (!source || failed || !ditherState.enabled || !ditherState.allArt) {
      dithered = null;
      ditheredFor = "";
      return;
    }
    let alive = true;
    void ditherImageUrl(source, ditherState.type, ditherState.palette).then((next) => {
      if (!alive || !next) return;
      dithered = next;
      ditheredFor = source;
    });
    return () => { alive = false; };
  });
  const shownUrl = $derived(dithered && ditheredFor === imageUrl ? dithered : imageUrl);
  $effect(() => { void imageUrl; failed = false; });

  function hue(text: string): number {
    let h = 0;
    for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) % 360;
    return h;
  }

  function initials(text: string): string {
    return (
      String(text || "?")
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((word) => word[0] ?? "")
        .join("") || "?"
    ).toUpperCase();
  }

  const gradient = $derived(`linear-gradient(140deg,hsl(${hue(label)} 42% 26%),hsl(${(hue(label) + 48) % 360} 38% 16%))`);

  function observeCover(node: HTMLDivElement) {
    if (!("IntersectionObserver" in window)) {
      visible = true;
      return {};
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        visible = true;
        observer.disconnect();
      }
    }, { rootMargin: "300px" });
    observer.observe(node);
    return { destroy: () => observer.disconnect() };
  }

  $effect(() => {
    let alive = true;
    failed = false;
    const lookup = resolve
      ?? (library?.rememberCover ? (id: string, px?: number) => library!.rememberCover!(id, px) : null);
    if (!coverArt || !visible || !lookup) {
      url = null;
      return;
    }
    const id = coverArt;
    void untrack(() => lookup(id, size))
      .then((resolved) => {
        if (alive) url = resolved;
      })
      .catch(() => {
        if (alive) url = null;
      });
    return () => {
      alive = false;
    };
  });
</script>

<!-- The tile is decoration in every place it is drawn: the card, the album header and the bar
     each carry the release name beside it. Without this, the initials that stand in for a missing
     cover are *visible text* inside whatever control wraps the card, so the card's accessible
     name had to spell out "AS" to satisfy 2.5.3 — naming a picture after its own fallback. -->
<div class="acover" use:observeCover aria-hidden="true" style={imageUrl && !failed ? "" : `background:${gradient}`}>
  {#if imageUrl && !failed}
    <img
      class="cover"
      src={shownUrl ?? imageUrl}
      alt=""
      draggable="false"
      onerror={() => {
        failed = true;
      }}
      onload={(event) => {
        /* A server with no artwork can still answer 200 — this one answers a 70-byte 1×1 PNG
           placeholder — so `onerror` never fires and the tile goes blank instead of showing the
           host's gradient and initials. One pixel is not a cover. */
        const img = event.currentTarget as HTMLImageElement;
        if (img.naturalWidth <= 1 || img.naturalHeight <= 1) failed = true;
      }}
    />
  {:else}
    {initials(label)}
  {/if}
</div>

<style>
  /* The tile's own shape.
   *
   * The host styles a cover through its card — `.acard .acover` — because every cover it draws
   * sits inside one. This component is also used where there is no card (the album header, the
   * now-playing bar), and there the element had no box at all: no aspect ratio, no radius, no
   * centring, so the header showed a one-line strip with the initials in the corner. Same tile,
   * stated once, in the component that draws it.
   */
  .acover {
    aspect-ratio: 1 / 1;
    border-radius: var(--card-radius, 10px);
    overflow: hidden;
    display: grid;
    place-items: center;
    background: var(--panel2);
    color: #cfd3e1;
    font-weight: 700;
    font-size: 22px;
    letter-spacing: -0.02em;
  }

  .acover .cover {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
</style>
