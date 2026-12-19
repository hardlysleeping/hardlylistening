<script lang="ts">
  /* The compact bar: the host page's `#player`, ported mark for mark.
   *
   * The markup is deliberately identical to `web/index.html` — same ids, same order, same
   * attributes — because `web/styles/components/player.css` is the authority on how it looks,
   * and it is loaded as-is. Every number in that file (112 px tall, the 56 px artwork, the
   * 49 px scrub rectangle, the 14/16/20 px glyphs) is a measurement the visual baselines pin.
   * Changing the markup here is a visual change.
   *
   * What changed is underneath: no `paintPlayer()` writing `textContent` into five nodes, no
   * global `fetch`, no hidden host controls. State comes in from the store.
   */
  import { loadEnvelope } from "../../lib/player/envelope";
  import { SVG } from "../../lib/ui/icons";
  import { drawCompactWave, waveSurface, DEFAULT_WAVE_CONFIG } from "../../lib/player/wave";
  import type { PlayerStore } from "../../lib/player/store.svelte";
  import Subtitle from "../Subtitle.svelte";
  import { fitMarquee, MARQUEE_BAR } from "../../lib/ui/marquee";
  import { bindCompactDrag } from "../../lib/ui/compact-drag";
  import type { KeepStore } from "../../lib/keep/store.svelte";
  import KeepControl from "./KeepControl.svelte";

  interface Props {
    player: PlayerStore;
    onqueue: () => void;
    onopen: () => void;
    queueOpen?: boolean;
    /** Native phones use their hardware and OS volume controls. */
    hideVolume?: boolean;
    onlyrics: () => void;
    /**
     * The host's add-to-library slot. The shipped player fills it with the download control when
     * this device can keep songs (`keep.ready`); the prop also keeps the empty slot present for
     * the parity preview at `?save=1`, where it matches the baseline's slot geometry.
     */
    saveSlot?: boolean;
    /** Kept copies: fills the save slot with a download control when this device holds songs. */
    keep?: KeepStore;
    /** The artist · album line is two links on the host, and each opens a screen here too. */
    onartist?: (id: string, name: string) => void;
    onalbum?: (id: string, name: string) => void;
  }

  /* `onlyrics` is deliberately not taken out of the props while lyrics are off
     (`LYRICS_ENABLED` in the player store): the button is commented out below, and the prop
     stays declared so the shell's `onlyrics={…}` still typechecks. Destructure it again with
     the button when the reading returns. */
  let { player, onqueue, onopen, queueOpen = false, hideVolume = false, saveSlot = false, keep, onartist, onalbum }: Props = $props();

  let titleEl = $state<HTMLDivElement>();
  let bar = $state<HTMLDivElement>();
  let canvas: HTMLCanvasElement | undefined = $state();
  let volumeButton: HTMLButtonElement | undefined = $state();
  let volumeMenu: HTMLDivElement | undefined = $state();
  let volumeOpen = $state(false);
  let volumeLeft = $state(0);
  let volumeBottom = $state(0);

  /* A held finger owns the playhead: the audio element only reports a seek once it lands, so the
     drawing follows the control while it is down. Same rule as the host's `markScrub`. */
  let scrubbing = $state(false);
  let scrubAt = $state(0);

  const surface = $derived(canvas ? waveSurface(canvas) : undefined);

  function clock(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
    const total = Math.floor(seconds);
    const minutes = Math.floor(total / 60);
    const rest = total % 60;
    return `${minutes}:${String(rest).padStart(2, "0")}`;
  }

  const progress = $derived(player.progress);
  const seekValue = $derived(scrubbing ? Math.round(scrubAt * 1000) : Math.round(progress * 1000));
  /* The same reading as the fullscreen player's two controls: 0-1000 is the widget's integer
     scale, and "0:31 of 0:30" is the fact. */
  const valueText = $derived(
    `${clock((scrubbing ? scrubAt : progress) * player.duration)} of ${clock(player.duration)}`,
  );
  const title = $derived(player.track?.title ?? "—");
  const artist = $derived(player.track?.artist ?? "");
  const album = $derived(player.track?.album ?? "");

  $effect(() => {
    const source = player.waveSource;
    if (!source || player.duration > 1200 || !player.playing || document.body.classList.contains("fullplayer")) return;
    if (player.envelope) return;
    const controller = new AbortController();
    // Let the stream start first; the picture must not compete with the first audible bytes.
    const timer = setTimeout(() => {
      void loadEnvelope(source, controller.signal).then((envelope) => {
        if (!controller.signal.aborted && player.waveSource === source) player.envelope = envelope;
      });
    }, 800);
    return () => { clearTimeout(timer); controller.abort(); };
  });

  function draw(): void {
    if (!canvas || !surface) return;
    drawCompactWave(
      canvas,
      {
        progress,
        scrubbing,
        scrubAt,
        envelope: player.envelope,
      },
      DEFAULT_WAVE_CONFIG,
      surface,
    );
  }

  /* Redraw whenever the playhead, the scrub or the bar's width changes. */
  $effect(() => {
    void player.envelope;
    void progress;
    void scrubbing;
    void scrubAt;
    draw();
  });

  $effect(() => {
    if (!canvas) return;
    const observer = new ResizeObserver(() => draw());
    observer.observe(canvas);
    return () => observer.disconnect();
  });

  function placeVolume(): void {
    if (!volumeButton || !volumeMenu) return;
    const button = volumeButton.getBoundingClientRect();
    const size = volumeMenu.getBoundingClientRect();
    const pad = 8;
    volumeLeft = Math.round(
      Math.min(
        Math.max(button.left + button.width / 2 - size.width / 2, pad),
        Math.max(pad, window.innerWidth - pad - size.width),
      ),
    );
    volumeBottom = Math.round(window.innerHeight - button.top + 10);
  }

  function toggleVolume(event: MouseEvent): void {
    event.stopPropagation();
    const open = !volumeOpen;
    if (open) placeVolume();
    volumeOpen = open;
  }

  $effect(() => {
    if (!volumeOpen) return;
    const close = (event: Event) => {
      if (volumeMenu && event.target instanceof Node && !volumeMenu.contains(event.target)) {
        volumeOpen = false;
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") volumeOpen = false;
    };
    const onResize = () => {
      volumeOpen = false;
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  });

  /* The bar's title is the host's marquee line: it scrolls in place when the track name is wider
     than the box, and stays a plain one-line title when it is not. `fitMarquee` owns the text
     because the decision is a measurement, not a render. */
  $effect(() => {
    fitMarquee(titleEl, title, MARQUEE_BAR);
  });

  $effect(() => {
    if (bar) return bindCompactDrag(bar, onopen);
  });

  const repeatLabel = $derived(
    player.repeat === "one" ? "Repeat one" : player.repeat === "all" ? "Repeat queue" : "Repeat off",
  );
</script>

<div
  id="player"
  bind:this={bar}
  class:on={!!player.track}
  class:queue-shown={queueOpen}
  class:native-volume-hidden={hideVolume}
  class:has-art={!!player.cover}
  class:loading={player.loading}
>
  <button
    type="button"
    class="qgrip"
    id="qgrip"
    aria-label={queueOpen ? "Hide playback queue" : "Show playback queue"}
    aria-expanded={queueOpen}
    aria-controls="playback-panel"
    title={queueOpen ? "Hide playback queue" : "Show playback queue"}
    onclick={() => onqueue()}><span aria-hidden="true">▲</span></button>
  <button
    type="button"
    class="iconbtn small"
    id="pllike"
    title={player.liked ? "Unlike song" : "Like song"}
    aria-label={player.liked ? "Unlike song" : "Like song"}
    aria-pressed={player.liked}
    class:on={player.liked}
    onclick={() => void player.toggleLike()}>{player.liked ? "♥" : "♡"}</button>
  {#if saveSlot || (keep?.ready && player.track)}
    <span class="plsave" id="plsave">
      {#if keep?.ready && player.track}
        <KeepControl {keep} song={player.track} />
      {/if}
    </span>
  {/if}
  <button class="plartwrap" id="plartwrap" title="Open fullscreen player" aria-label="Open fullscreen player" onclick={() => onopen()}>
    <img id="plart" alt="" src={player.cover ?? ""} style:visibility={player.cover ? "visible" : "hidden"} />
  </button>
  <div class="pmeta" id="plmeta" title="Open fullscreen player">
    <!-- The meta block opens the fullscreen player, and the artist and release under the title
         are links. Those cannot both be true of one element: a `role="button"` here made its
         children presentational, so the two links — the only way a keyboard reaches the artist
         and the release from the bar — were inside a widget that owns them. The action is a
         real button stretched under the block instead, leaving the links beside it, above it,
         and untouched. Enter and Space are its own activation, so the guard that this block's
         keydown needed for the links is gone with the keydown. -->
    <button
      type="button"
      class="pmeta-open"
      aria-label="Open fullscreen player"
      onclick={() => onopen()}
    ></button>
    <div class="ptitle" id="pltitle" bind:this={titleEl}></div>
    <div class="psub" id="plsub"><Subtitle variant="bar" {artist} {album} artistId={player.track?.artistId} albumId={player.track?.albumId} {onartist} {onalbum} /></div>
  </div>
  <div class="pctrl">
    <div class="ptrans">
      <button class="iconbtn small" id="plrepeat" title={repeatLabel} aria-label="Repeat" class:on={player.repeat !== "off"} aria-pressed={player.repeat !== "off"} onclick={() => player.cycleRepeat()}>{@html player.repeat === "one" ? SVG.repeatOne(16) : SVG.repeat(16)}</button>
      <button class="iconbtn small" id="plshuffle" title="Shuffle" aria-label="Shuffle" aria-pressed={player.shuffle} class:on={player.shuffle} onclick={() => player.toggleShuffle()}>{@html SVG.shuffle(16)}</button>
      <button class="iconbtn" id="plprev" title="Previous" aria-label="Previous" onclick={() => void player.previous()}>{@html SVG.prev(20)}</button>
      <button class="iconbtn big" id="plplay" title={player.playing ? "Pause" : "Play"} aria-label={player.playing ? "Pause" : "Play"} onclick={() => void player.toggle()}>{@html player.playing ? SVG.pause(14) : SVG.play(14)}</button>
      <button class="iconbtn" id="plnext" title="Next" aria-label="Next" onclick={() => void player.next()}>{@html SVG.next(20)}</button>
      {#if !hideVolume}
        <button class="iconbtn small" id="plmute" title="Mute" aria-label="Mute" aria-pressed={player.muted} onclick={() => player.toggleMute()}>{@html player.muted ? SVG.mute(16) : SVG.volume(16)}</button>
        <button
          class="iconbtn small"
          id="plvolmore"
          bind:this={volumeButton}
          title="Volume"
          aria-label="Volume"
          aria-haspopup="dialog"
          aria-expanded={volumeOpen}
          aria-controls="plvolmenu"
          class:on={volumeOpen}
          onclick={toggleVolume}>{@html SVG.volumeUp(16)}</button>
      {/if}
    </div>
    <!-- Lyrics are switched off (2026-12-07) — see `LYRICS_ENABLED` in
         `lib/player/store.svelte.ts`. The button, its handler and the reading are all still
         here; uncomment this block and flip that switch to bring them back.
    <div class="pend">
      <button
        type="button"
        id="pllyrics"
        class:lyrics-ready={!!player.lyrics}
        title="Lyrics"
        disabled={!player.lyrics}
        aria-disabled={!player.lyrics}
        onclick={() => onlyrics()}>Lyrics</button>
    </div>
    -->
  </div>
  <span class="ptime" id="pltime">{clock(player.position)}</span>
  <canvas class="plwave-seek" aria-hidden="true" bind:this={canvas}></canvas>
  <input
    class="pseek"
    type="range"
    id="plseek"
    min="0"
    max="1000"
    value={seekValue}
    style:--seek-fill={`${(scrubbing ? scrubAt : progress) * 100}%`}
    aria-label="Seek"
    aria-valuetext={valueText}
    oninput={(event) => {
      scrubbing = true;
      scrubAt = Number(event.currentTarget.value) / 1000;
    }}
    onpointerdown={() => {
      scrubbing = true;
      scrubAt = progress;
    }}
    onchange={(event) => {
      // Same as the full player: the keyboard's arrow keys change a range input without any
      // pointer event, so only `change` can honour them.
      player.seekTo(Number(event.currentTarget.value) / 1000);
      scrubbing = false;
    }}
    onpointercancel={() => {
      scrubbing = false;
    }}
  />
  <span class="ptime" id="pldur">{clock(player.duration)}</span>
</div>

{#if !hideVolume}
<div
  class="plvol-menu"
  class:open={volumeOpen}
  id="plvolmenu"
  role="dialog"
  aria-label="Volume"
  bind:this={volumeMenu}
  style="left:{volumeLeft}px;bottom:{volumeBottom}px"
>
  <input
    type="range"
    id="plvolv"
    min="0"
    max="100"
    step="1"
    value={Math.round(player.volume * 100)}
    title="Volume"
    aria-label="Volume"
    aria-valuetext={`${Math.round(player.volume * 100)}%`}
    oninput={(event) => player.setVolume(Number(event.currentTarget.value) / 100)}
  />
</div>
{/if}

<style>
  /* #plmeta is positioned by the shared player sheet and already contains this
     button. An unlayered position:relative here overrides that absolute layout. */

  .pmeta .pmeta-open {
    position: absolute;
    inset: 0;
    padding: 0;
    border: 0;
    border-radius: inherit;
    background: none;
    color: inherit;
    font: inherit;
    cursor: inherit;
  }

  /* The two names are links when the server gave them ids; they stay clickable through the
     overlay. The rest of the line is plain text, so a press there falls to the button, which is
     what this block did before it became one element too many. */
  @media (max-width: 760px), (display-mode: standalone) and (pointer: coarse) {
    :global(body) #player.on.native-volume-hidden {
      height: 104px;
      left: 8px; right: 8px; bottom: calc(var(--nav-h, 0px) + var(--safe-b, 0px) + 4px);
      width: auto; transform: none;
      border: 1px solid var(--line);
      background: var(--panel);
      border-radius: 14px;
    }
    :global(body) #player.on.native-volume-hidden #plartwrap {
      width: 52px; height: 52px; left: 8px; top: 8px;
      border-radius: 9px;
    }
    :global(body) #player.on.native-volume-hidden #plmeta {
      left: 70px; right: 54px; top: 6px;
    }
    :global(body) #player.on.native-volume-hidden #pltitle { text-align: left; font-size: 14px; line-height: 20px; }
    :global(body) #player.on.native-volume-hidden #plsub { justify-content: flex-start; text-align: left; font-size: 12px; line-height: 16px; }
    :global(body) #player.on.native-volume-hidden #pllike { width: 42px; height: 42px; right: 4px; top: 2px; color: var(--text); }
    :global(body) #player.on.native-volume-hidden #pllike.on { color: var(--accent); }
    :global(body) #player.on.native-volume-hidden .plsave { right: 6px; bottom: 20px; width: 38px; height: 38px; }
    :global(body) #player.on.native-volume-hidden .pctrl { top: 39px; left: 68px; right: 46px; height: 42px; }
    :global(body) #player.on.native-volume-hidden .ptrans { width: 100%; justify-content: space-between; }
    :global(body) #player.on.native-volume-hidden .ptrans .iconbtn { width: 39px; height: 39px; min-width: 36px; min-height: 39px; opacity: .9; }
    :global(body) #player.on.native-volume-hidden #plplay { width: 40px; min-width: 40px; height: 40px; min-height: 40px; margin: 0 2px; opacity: 1; }
    :global(body) #player.on.native-volume-hidden .ptrans .iconbtn.on { color: var(--accent); }
    :global(body) #player.on.native-volume-hidden .qgrip {
      width: 44px; height: 16px; top: -13px; left: 50%; border-radius: 9px 9px 0 0;
    }
    :global(body) #player.on.native-volume-hidden .plwave-seek { bottom: 5px; left: 55px; width: calc(100% - 110px); height: 18px; }
    :global(body) #player.on.native-volume-hidden #plseek { bottom: 1px; left: 55px; right: 55px; height: 23px; }
    :global(body) #player.on.native-volume-hidden .ptime { bottom: 3px; }
    :global(body) #player.on.native-volume-hidden #pltime { left: 5px; }
    :global(body) #player.on.native-volume-hidden #pldur { right: 5px; }
    :global(body:has(#player.on.native-volume-hidden)) { padding-bottom: calc(124px + var(--nav-h, 0px) + var(--safe-b, 0px)); }
  }

  #plsub {
    position: relative;
    z-index: 2;
    pointer-events: none;
  }
  #plsub :global(a) {
    position: relative;
    pointer-events: auto;
    cursor: pointer;
  }
</style>
