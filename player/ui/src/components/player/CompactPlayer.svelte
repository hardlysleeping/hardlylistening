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
  import { SVG } from "../../lib/ui/icons";
  import { drawCompactWave, waveSurface, DEFAULT_WAVE_CONFIG } from "../../lib/player/wave";
  import type { PlayerStore } from "../../lib/player/store.svelte";
  import Subtitle from "../Subtitle.svelte";
  import { fitMarquee, MARQUEE_BAR } from "../../lib/ui/marquee";
  import { bindCompactDrag } from "../../lib/ui/compact-drag";
  import type { KeepStore } from "../../lib/keep/store.svelte";
  import KeepControl from "./KeepControl.svelte";
  import NeuralNoise from "./NeuralNoise.svelte";
  import PlayerBackgroundEffect from "./PlayerBackground.svelte";
  import GlitchArt from "./GlitchArt.svelte";
  import ArtTransition from "./ArtTransition.svelte";
  import DitherImage from "./DitherImage.svelte";
  import DitherBackdrop from "./DitherBackdrop.svelte";
  import { ditherState } from "../../lib/app/ditherSettings.svelte";
  import type { PlayerBackground } from "../../lib/app/appearance.svelte";

  interface Props {
    player: PlayerStore;
    onqueue: () => void;
    onopen: (fromDrag?: boolean) => void;
    background?: PlayerBackground;
    backgroundActive?: boolean;
    glitch?: boolean;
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
  let { player, onqueue, onopen, background = "plasma", backgroundActive = true, glitch = true, queueOpen = false, hideVolume = false, saveSlot = false, keep, onartist, onalbum }: Props = $props();

  let titleEl = $state<HTMLButtonElement>();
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
    const above = button.top - size.height - 10;
    const y = above >= pad ? above : button.bottom + 10;
    volumeBottom = Math.max(pad, Math.round(window.innerHeight - y - size.height));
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
    fitMarquee(titleEl, title, MARQUEE_BAR, { key: `${player.track?.id ?? ""}:${title}`, durationMs: 560 });
  });

  $effect(() => {
    if (bar) return bindCompactDrag(bar, onopen);
  });

  let coverImg = $state<HTMLImageElement>();
  const coverUrl = $derived(player.cover);

  function coverFailed(event: Event) {
    const img = event.currentTarget as HTMLImageElement;
    if (img === coverImg) void player.recoverCover(img.getAttribute("src"));
  }
  function coverLoaded(event: Event) {
    /* A server with no artwork can answer a 1×1 placeholder with status 200; one pixel is
       not a cover, so hide it exactly like a failed request rather than painting an empty
       square or letting Safari draw its broken-image glyph. */
    const img = event.currentTarget as HTMLImageElement;
    if (img.naturalWidth <= 1 || img.naturalHeight <= 1) coverFailed(event);
  }

  const repeatLabel = $derived(
    player.repeat === "one" ? "Repeat one" : player.repeat === "all" ? "Repeat queue" : "Repeat off",
  );
</script>

<!-- The pre-compact-v2 bar layout is the shipped one; add `compact-v2` to swap back. -->
<div
  id="player"
  bind:this={bar}
  class:on={!!player.track}
  class:queue-shown={queueOpen}
  class:native-volume-hidden={hideVolume}
  class:has-art={!!coverUrl}
  class:loading={player.loading}
  data-background={background}
>
  <span class="pl-edge-progress" aria-hidden="true" style:--pl-progress={progress}></span>
  <!-- The compact controller also publishes the shared artwork palette. An alternate choice
       keeps its sampler but never starts its hidden WebGL renderer. -->
  <NeuralNoise className="pl-noise" url={coverUrl} title={player.track?.title ?? ""} active={!!player.track && backgroundActive && background === "plasma"} animate={player.playing} image={coverImg ?? null} />
  {#if background !== "plasma"}
    <PlayerBackgroundEffect kind={background} active={!!player.track && backgroundActive && player.playing} />
    {#if ditherState.enabled}<DitherBackdrop trigger={coverUrl ?? ""} />{/if}
  {:else if coverUrl}
    <div class="pl-artwash" aria-hidden="true"></div>
  {/if}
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
    onclick={() => void player.toggleLike()}>{@html SVG.heart(22)}</button>
  {#if saveSlot || (keep?.ready && player.track)}
    <span class="plsave" id="plsave">
      {#if keep?.ready && player.track}
        <KeepControl {keep} song={player.track} />
      {/if}
    </span>
  {/if}
  <button class="plartwrap" id="plartwrap" title="Open album" aria-label="Open album" onclick={() => player.track?.albumId && onalbum ? onalbum(player.track.albumId, album) : onopen()}>
    {#key coverUrl}
      {#if coverUrl}
        <img id="plart" bind:this={coverImg} alt="" src={coverUrl} onerror={coverFailed} onload={coverLoaded} />
        <DitherImage src={coverUrl} />
        <GlitchArt src={coverUrl} analysis={player.analysis} playing={player.playing} position={player.position} duration={player.duration} enabled={glitch} />
        <ArtTransition src={coverUrl} natural={player.lastNaturalChange} enabled={true} />
      {:else}
        <span aria-hidden="true">♫</span>
      {/if}
    {/key}
  </button>
  <div class="pmeta" id="plmeta" title="Open fullscreen player">
    <button type="button" class="ptitle" id="pltitle" aria-label="Open fullscreen player" onclick={() => onopen()} bind:this={titleEl}></button>
    <div class="psub" id="plsub"><Subtitle variant="bar" {artist} {album} artistId={player.track?.artistId} albumId={player.track?.albumId} {onartist} {onalbum} /></div>
  </div>
  <div class="pctrl">
    <div class="ptrans">
      <button class="iconbtn small" id="plshuffle" title="Shuffle" aria-label="Shuffle" aria-pressed={player.shuffle} class:on={player.shuffle} onclick={() => player.toggleShuffle()}>{@html SVG.shuffle(16)}</button>
      <button class="iconbtn" id="plprev" title="Previous" aria-label="Previous" onclick={() => void player.previous()}>{@html SVG.prev(20)}</button>
      <button class="iconbtn big" id="plplay" title={player.playing ? "Pause" : "Play"} aria-label={player.playing ? "Pause" : "Play"} onclick={() => void player.toggle()}>{@html player.playing ? SVG.pause(14) : SVG.play(14)}</button>
      <button class="iconbtn" id="plnext" title="Next" aria-label="Next" onclick={() => void player.next()}>{@html SVG.next(20)}</button>
      <button class="iconbtn small" id="plrepeat" title={repeatLabel} aria-label="Repeat" class:on={player.repeat !== "off"} aria-pressed={player.repeat !== "off"} onclick={() => player.cycleRepeat()}>{@html player.repeat === "one" ? SVG.repeatOne(16) : SVG.repeat(16)}</button>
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
