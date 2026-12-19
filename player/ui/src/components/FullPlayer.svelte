<script lang="ts">
  /* The fullscreen player: the host's `#player-full`, with the controls this product has.
   *
   * The record, the stage sizing, the pull-to-dismiss geometry, the foot row's three groups, the
   * centred volume row and the lyrics line under it are the host's, unchanged — `player.css` is
   * imported as it is, so the numbers in it (a stage of
   * `min(86vw,520px,54vh,calc(100vh - 360px))`, the 55 px foot glyphs, the 44 px heart box) are
   * the record's numbers.
   *
   * What is not here is what the host puts there and this client does not own: cue pads and AutoDJ.
   * The host's "add to my library" chip is not here either — its slot beside the heart carries the
   * download control instead (`KeepControl`), the same offline copy a song row's download button
   * keeps. The Lyrics reading stays because a Subsonic server can answer it.
   */
  import { EQ_LABELS } from "../lib/player/equalizer";
  import { tick } from "svelte";
  import { SVG } from "../lib/ui/icons";
  import type { PlayerStore } from "../lib/player/store.svelte";
  import QueuePanel from "./QueuePanel.svelte";
  import Subtitle from "./Subtitle.svelte";
  import LyricsOverlay from "./LyricsOverlay.svelte";
  import { fitMarquee, MARQUEE_FULL } from "../lib/ui/marquee";
  import { clearPlayerFrame, paintPlayerFrame, settlePlayer } from "../lib/ui/player-transition";
  import { bindSwipe } from "../lib/ui/swipe";
  import type { KeepStore } from "../lib/keep/store.svelte";
  import KeepControl from "./player/KeepControl.svelte";

  interface Props {
    player: PlayerStore;
    open: boolean;
    onclose: () => void;
    queueOpen: boolean;
    onqueue: () => void;
    /** Native phones use their hardware and OS volume controls. */
    hideVolume?: boolean;
    /** Kept copies: fills the save slot beside the heart when this device holds songs. */
    keep?: KeepStore;
    /**
     * Opens or closes the reading. It comes from the page rather than the store because the
     * queue and the words share one square: the queue slot is drawn over the disc and the
     * overlay inside it, so whichever opens must close the other.
     */
    onlyrics: () => void;
    /** The subtitle's two links open a screen; the host leaves this surface first. */
    onartist?: (id: string, name: string) => void;
    onalbum?: (id: string, name: string) => void;
  }

  /* `onlyrics` is deliberately not taken out of the props while lyrics are off
     (`LYRICS_ENABLED` in the player store): the button is commented out below, and the prop
     stays declared so the shell's `onlyrics={…}` still typechecks. Destructure it again with
     the button when the reading returns. */
  let { player, open, onclose, queueOpen, onqueue, hideVolume = false, keep, onartist, onalbum }: Props = $props();

  let eqOpen = $state(false);
  $effect(() => { if (!open || queueOpen) eqOpen = false; });
  function eqBand(index: number, value: number): void {
    const gains = [...player.equalizer.gains]; gains[index] = value;
    player.setEqualizer({ ...player.equalizer, enabled: true, gains });
  }
  let seeking = $state(false);
  let seekAt = $state(0);

  const title = $derived(player.track?.title ?? "—");
  const artist = $derived(player.track?.artist ?? "");
  const album = $derived(player.track?.album ?? "");

  function clock(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
    const total = Math.floor(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  }

  const shownPosition = $derived(seeking ? seekAt * player.duration : player.position);
  /* What the value *is*, for both position controls. The scale under them is 0-1000 because a
     range input wants integers and a fraction of a song has more decimal places than a slider
     needs; that scale is the widget's business, not the listener's. Announced raw, the seek bar
     said "76" and the disc "76" with a min and max of 0 and 1000 — a number in units nobody
     chose, on a control whose whole job is to say where in the song you are. */
  const valueText = $derived(`${clock(shownPosition)} of ${clock(player.duration)}`);
  const seekValue = $derived(
    seeking ? Math.round(seekAt * 1000) : Math.round(player.progress * 1000),
  );

  const repeatLabel = $derived(
    player.repeat === "one" ? "Repeat one" : player.repeat === "all" ? "Repeat queue" : "Repeat off",
  );

  let settling = false;
  async function close(progress = 1): Promise<void> {
    if (settling || !full) return;
    settling = true;
    const surface = full;
    await settlePlayer(surface, progress, 0);
    onclose();
    await tick();
    clearPlayerFrame(surface);
    settling = false;
  }

  /* ---- the queue in the column ---------------------------------------------------------
   *
   * The host's `showFullQueue()` does three things, and all three are geometry rather than
   * looks: the sheet is placed from the header's own rectangle (`placeSheet`), the
   * `queue-open` class is added a frame later so the slide has a start value, and the list is
   * capped to the space under the now-playing line. The numbers below are the host's numbers,
   * including the 1/64 px snap — a `.5` tie resolved two ways is a panel that sits a pixel
   * differently from one open to the next, which the baselines would then report forever.
   */

  let full = $state<HTMLDivElement>();
  let slot = $state<HTMLDivElement>();
  let textBlock = $state<HTMLDivElement>();
  /** The class that actually moves the column. Set one frame after the measurement. */
  let landed = $state(false);
  let slotTop = $state<string | null>(null);
  let slotBottom = $state<string | null>(null);
  let titleEl = $state<HTMLDivElement>();
  let headTravel = $state(0);

  /* A surface that declares `aria-modal` has to behave like a modal. Nothing moved focus onto it
   * when it opened, so the keyboard stayed on the docked bar behind an opaque screen and Tab had
   * to walk the bar's thirteen controls before the close button came into reach; closing dropped
   * focus to the document body, losing the reader's place entirely. The page marks the rest of the
   * app `inert` while this is open, so Tab cannot leave; this puts the focus in and gives it back.
   * `preventScroll` keeps the sheet's own placement from jumping on the focus call. */
  let returnTo: HTMLElement | null = null;

  $effect(() => {
    if (!open) return;
    returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    full?.focus({ preventScroll: true });
    return () => {
      /* Handing focus back has to wait for the `inert` to come off the shell, or the browser
       * refuses it and the reader lands on the body — the state this replaced. */
      const target = returnTo;
      returnTo = null;
      void tick().then(() => {
        if (target?.isConnected) target.focus({ preventScroll: true });
      });
    };
  });

  /** The record's own keys, as the host binds them: a second a press, ten with Shift, and the
   * two ends. Here it is a `role="slider"` with a focus ring, so a control that announced itself
   * as a slider and then ignored every key was the worst of both. */
  function discKeys(event: KeyboardEvent): void {
    const duration = player.duration;
    if (!duration) return;
    const step = event.shiftKey ? 10 : 1;
    let seconds: number | null = null;
    if (event.key === "ArrowRight") seconds = player.position + step;
    else if (event.key === "ArrowLeft") seconds = player.position - step;
    else if (event.key === "Home") seconds = 0;
    else if (event.key === "End") seconds = duration;
    else return;
    event.preventDefault();
    player.seekTo(Math.max(0, Math.min(duration, seconds)) / duration);
  }

  /* ---- the record, dragged -------------------------------------------------------------
   *
   * The host's gesture on `#pf-disc`, with the host's numbers: read the angle under the
   * pointer, and turn distance around the record into time at twelve seconds a turn. Nothing
   * is committed until the hand lets go; the seeks during the drag are throttled to one per
   * 60 ms, because a seek storm makes playback stutter and the browser starts ignoring most
   * of them. Playback pauses on the first real movement rather than on a tap, so the seek is
   * audible immediately instead of fighting the bytes still being played, and only resumes on
   * release if it was playing.
   *
   * Not ported: the host's scratch sounds. They need a decoded copy of the file and an
   * AudioContext voice reading it backwards; this player has neither, so a drag is silent
   * until the release. The picture does not claim otherwise — the record simply turns.
   */
  const DISC_TURN_SECONDS = 12;
  const DISC_SEEK_MS = 60;
  const DISC_SPIN_SECONDS = 1.8;

  let discDrag = $state<{
    pointer: number;
    last: number;
    angle: number;
    startAngle: number;
    base: number;
    target: number;
    moved: boolean;
    wasPlaying: boolean;
  } | null>(null);
  /** The angle the hand has the record at, or `null` when the animation owns it. */
  let discAngle = $state<number | null>(null);
  /** Where the spin restarts, so a release does not snap the record back to zero. */
  let discDelay = $state(0);
  let discSeekAt = -Infinity;

  function discPointerAngle(event: PointerEvent): number {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    return Math.atan2(
      event.clientY - (rect.top + rect.height / 2),
      event.clientX - (rect.left + rect.width / 2),
    );
  }

  /** A hand crossing the twelve-o'clock mark must not jump the song 345°. */
  function wrapAngle(delta: number): number {
    let wrapped = delta;
    while (wrapped > Math.PI) wrapped -= 2 * Math.PI;
    while (wrapped < -Math.PI) wrapped += 2 * Math.PI;
    return wrapped;
  }

  function discDown(event: PointerEvent): void {
    const duration = player.duration;
    if (event.button > 0 || !Number.isFinite(duration) || duration <= 0) return;
    const phase = discAngle ?? 0;
    discDrag = {
      pointer: event.pointerId,
      last: discPointerAngle(event),
      angle: phase,
      startAngle: phase,
      base: player.position,
      target: player.position,
      moved: false,
      wasPlaying: player.playing,
    };
    discAngle = phase;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    event.preventDefault();
  }

  function discMove(event: PointerEvent): void {
    const drag = discDrag;
    if (!drag || drag.pointer !== event.pointerId) return;
    const duration = player.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    const angle = discPointerAngle(event);
    const delta = wrapAngle(angle - drag.last);
    if (!drag.moved && Math.abs(delta) > 0.0005) {
      drag.moved = true;
      drag.wasPlaying = player.playing;
      if (drag.wasPlaying) void player.toggle();
    }
    drag.last = angle;
    drag.angle += delta;
    discAngle = drag.angle;
    const turned = ((drag.angle - drag.startAngle) * DISC_TURN_SECONDS) / (2 * Math.PI);
    const target = Math.max(0, Math.min(duration, drag.base + turned));
    drag.target = target;
    if (!drag.moved) return;
    /* The clock and the seek line read the drag, not the audio, so a scrub shows where it is
       going before anything is committed — `shownPosition` and the filled track both come
       from `seekAt`. */
    seeking = true;
    seekAt = target / duration;
    const stamp = performance.now();
    if (stamp - discSeekAt >= DISC_SEEK_MS) {
      discSeekAt = stamp;
      player.seekTo(seekAt);
    }
    event.preventDefault();
  }

  function discUp(event: PointerEvent): void {
    const drag = discDrag;
    if (!drag || drag.pointer !== event.pointerId) return;
    discDrag = null;
    discSeekAt = -Infinity;
    const figure = event.currentTarget as HTMLElement;
    if (figure.hasPointerCapture?.(event.pointerId)) figure.releasePointerCapture(event.pointerId);
    const duration = player.duration;
    if (drag.moved && Number.isFinite(duration) && duration > 0) {
      player.seekTo(Math.max(0, Math.min(duration, drag.target)) / duration);
    }
    seeking = false;
    /* The record resumes from where the sound actually is, not from the angle the hand
       stopped at: a turn is a fixed number of seconds, so the angle belonging to the
       committed time is known, and the spin picks up there. */
    discDelay = Number.isFinite(duration) && duration > 0 ? player.position % DISC_SPIN_SECONDS : 0;
    discAngle = null;
    if (drag.moved && drag.wasPlaying && !player.playing) void player.toggle();
  }

  /* The title is measured only while the surface is up: a shut player is `display:none`, and a
     title set through it has no width to compare against. Opening re-runs this, which is the
     moment the box first has a size. */
  $effect(() => {
    if (!open) return;
    fitMarquee(titleEl, title, MARQUEE_FULL);
  });

  /* The host's gestures on this surface: down closes, left goes to the next song, right to the
     previous. Each one calls the exact function its button calls — `player.next()` and
     `player.previous()` are what `#pfnext` and `#pfprev` already run — so a swipe and a press
     cannot disagree. The gesture starts on the surface, never on a control: the record, the seek
     bar, the volume slider and every button in the column are ignored, so a drag on a control
     stays that control's. */
  $effect(() => {
    if (!open || !full) return;
    const surface = full;
    const progressAt = (distance: number) => 1 - Math.max(0, Math.min(1, distance / Math.max(1, innerHeight - 150)));
    return bindSwipe(surface, (direction) => {
      if (direction === "left") void player.next();
      else if (direction === "right") void player.previous();
    }, {
      threshold: .16,
      onVerticalMove: (distance) => {
        if (!settling && !queueOpen && !player.lyricsOpen && !eqOpen) paintPlayerFrame(surface, progressAt(distance));
      },
      onVerticalEnd: (distance, committed) => {
        if (settling || queueOpen || player.lyricsOpen || eqOpen) return;
        const progress = progressAt(distance);
        if (committed) void close(progress);
        else {
          settling = true;
          void settlePlayer(surface, progress, 1).finally(() => { clearPlayerFrame(surface); settling = false; });
        }
      },
    });
  });

  const snap = (value: number) => Math.round(value * 64) / 64;

  function placeSheet(): void {
    if (!slot) return;
    const body = full?.querySelector(".pf-body");
    if (!body) return;

    const chevron = document.getElementById("pfclose");
    const seek = document.getElementById("pfseek");
    const targetTop = snap(chevron ? chevron.getBoundingClientRect().bottom : body.getBoundingClientRect().top) + 6;
    const text = textBlock?.getBoundingClientRect();
    const travel = text ? Math.max(0, Math.round(snap(text.top) - targetTop)) : 40;
    headTravel = travel;

    const base = text ? snap(text.bottom) - snap(body.getBoundingClientRect().top) : 100;
    slotTop = `${Math.round(base - travel + 2)}px`;
    slotBottom = seek
      ? `${Math.round(snap(body.getBoundingClientRect().bottom) - snap(seek.getBoundingClientRect().top) + 8)}px`
      : "0px";
  }

  function capList(): void {
    const details = document.getElementById("playback-details");
    const items = document.getElementById("playback-items");
    const now = document.getElementById("playback-now");
    if (!details || !items) return;
    const used = (now ? snap(now.getBoundingClientRect().height) : 0) + 56;
    items.style.maxHeight = `${Math.max(120, Math.round(snap(details.getBoundingClientRect().height) - used))}px`;
  }

  $effect(() => {
    if (!open || (!queueOpen && !eqOpen)) {
      landed = false;
      headTravel = 0;
      slotTop = null;
      slotBottom = null;
      const items = document.getElementById("playback-items");
      if (items) items.style.maxHeight = "";
      return;
    }

    let cancelled = false;
    void tick().then(() => {
      if (cancelled) return;
      // Measured in the closed column, exactly as the host measures it.
      placeSheet();
      requestAnimationFrame(() => {
        if (cancelled) return;
        landed = true;
        requestAnimationFrame(() => {
          if (!cancelled && queueOpen) capList();
        });
      });
    });

    return () => {
      cancelled = true;
    };
  });
</script>

<div
  id="player-full"
  class:on={open}
  class:queue-open={landed}
  class:eq-open={eqOpen}
  role="dialog"
  aria-modal="true"
  aria-label="Now playing"
  tabindex="-1"
  bind:this={full}
>
  <button class="pf-tab" id="pfclose" type="button" aria-label="Close fullscreen player" title="Close" onclick={() => void close()}>⌄</button>
  <div class="pf-body">
    <div class="pf-top" id="pf-top">
      <div class="pf-stage">
        <div class="pf-disc-shell">
          <div
            id="pf-disc"
            class="pf-disc"
            class:spinning={player.playing}
            class:dragging={discDrag !== null}
            role="slider"
            tabindex="0"
            aria-label="Scrub playback position"
            style:transform={discAngle === null ? undefined : `rotate(${discAngle}rad)`}
            style:animation-delay={discDelay ? `-${discDelay.toFixed(3)}s` : undefined}
            onpointerdown={discDown}
            onpointermove={discMove}
            onpointerup={discUp}
            onpointercancel={discUp}
            onkeydown={discKeys}
            aria-valuemin="0"
            aria-valuemax="1000"
            aria-valuenow={seekValue}
            aria-valuetext={valueText}
          >
            <span class="pf-grooves" aria-hidden="true"></span>
            <!-- The label is the big artwork; an empty one is hidden rather than left to paint
                 its alt text across the record, which is what the host does in
                 `paintFullPlayer()` (`visibility` on the same test). -->
            <img
              id="pfart"
              alt="Album art on the record label"
              src={player.cover ?? ""}
              style:visibility={player.cover ? "visible" : "hidden"}
            />
            <span class="pf-spindle" aria-hidden="true"></span>
          </div>
        </div>
        <LyricsOverlay
          lyrics={player.lyrics}
          open={player.lyricsOpen}
          current={player.lyricsLine}
          onclose={() => player.closeLyrics()}
        />
      </div>
      <div class="pf-text" bind:this={textBlock} style={headTravel ? `transform:translateY(-${headTravel}px)` : ""}>
        <div class="pf-title" id="pftitle" bind:this={titleEl}></div>
        <div class="pf-sub" id="pfsub"><Subtitle
          variant="full"
          active={open}
          {artist}
          {album}
          artistId={player.track?.artistId}
          albumId={player.track?.albumId}
          onartist={(id, name) => {
            /* The host's `openArtistFromPlayer` closes the fullscreen player first; navigating
               underneath it looked like a tap that did nothing. */
            onclose();
            onartist?.(id, name);
          }}
          onalbum={(id, name) => {
            onclose();
            onalbum?.(id, name);
          }}
        /></div>
        <!-- A stream that fails used to fail silently: the engine reported it, the store kept
             it, and nothing drew it, so the only sign was a play button that did nothing. -->
        {#if player.error}
          <p class="pf-error" id="pferror" role="status">{player.error}</p>
        {/if}
      </div>
    </div>

    <div
      class="pf-queue-slot"
      id="pf-queue-slot"
      bind:this={slot}
      style={queueOpen
        ? `display:flex;${slotTop ? `--pf-slot-top:${slotTop};` : ""}${slotBottom ? `bottom:${slotBottom}` : ""}`
        : ""}
    >
      {#if open}
        <QueuePanel player={player} open={queueOpen} onclose={() => onqueue()} />
      {/if}
    </div>

    <div
      class="pf-eq"
      id="pf-eq"
      hidden={!eqOpen}
      style={eqOpen ? `--pf-slot-top:${slotTop ?? "120px"};${slotBottom ? `bottom:${slotBottom};` : ""}` : ""}
    >
      <div class="pf-eq-head"><b>Equalizer</b>
        <button type="button" id="pf-eq-bypass" aria-pressed={!player.equalizer.enabled} onclick={() => player.setEqualizer({...player.equalizer, enabled: !player.equalizer.enabled})}>Bypass</button>
        <button type="button" id="pf-eq-flat" onclick={() => player.setEqualizer({...player.equalizer, gains: [0,0,0,0,0,0], enabled: false, loudness: false})}>Flat</button>
        <button type="button" id="pf-eq-close" onclick={() => (eqOpen = false)}>Close</button>
      </div>
      <div class="pf-eq-bands" id="pf-eq-bands">
        {#each EQ_LABELS as label, index (label)}
          <label class="pf-eq-band"><span>{label}</span><input type="range" min="-12" max="12" step="1" value={player.equalizer.gains[index]} aria-label={`${label} gain`} oninput={(event) => eqBand(index, Number(event.currentTarget.value))} /><output>{player.equalizer.gains[index]} dB</output></label>
        {/each}
      </div>
      <label class="pf-eq-loud"><input type="checkbox" checked={player.equalizer.loudness} onchange={(event) => player.setEqualizer({...player.equalizer, enabled: true, loudness: event.currentTarget.checked})} /><span><b>Loudness</b> — bass lift and softer highs.</span></label>
      <p class="pf-eq-note">On iPhone, bypass the equalizer for playback with the screen locked.</p>
    </div>

    <input
      class="pf-seek"
      type="range"
      id="pfseek"
      min="0"
      max="1000"
      value={seekValue}
      style:--pf-played={`${seekValue / 10}%`}
      aria-label="Seek"
      aria-valuetext={valueText}
      oninput={(event) => {
        seeking = true;
        seekAt = Number(event.currentTarget.value) / 1000;
      }}
      onchange={(event) => {
        // `change`, not `pointerup`: a range input changed from the keyboard (arrows, Home,
        // End, Page Up) commits through `change` and never sees a pointer event at all.
        player.seekTo(Number(event.currentTarget.value) / 1000);
        seeking = false;
      }}
    />
    <div class="pf-times">
      <span id="pftime">{clock(shownPosition)}</span>
      <span id="pfdur">{clock(player.duration)}</span>
    </div>
    <div class="pf-ctrl">
      <button class="iconbtn small" id="pfshuffle" type="button" title="Shuffle" aria-label="Shuffle" aria-pressed={player.shuffle} class:on={player.shuffle} onclick={() => player.toggleShuffle()}>{@html SVG.shuffle(16)}</button>
      <button class="iconbtn" id="pfprev" type="button" title="Previous" aria-label="Previous" onclick={() => void player.previous()}>{@html SVG.prev(20)}</button>
      <button class="iconbtn big" id="pfplay" type="button" style:--pf-progress={String(seekValue / 1000)} title={player.playing ? "Pause" : "Play"} aria-label={player.playing ? "Pause" : "Play"} onclick={() => void player.toggle()}>{@html player.playing ? SVG.pause(26) : SVG.play(26)}</button>
      <button class="iconbtn" id="pfnext" type="button" title="Next" aria-label="Next" onclick={() => void player.next()}>{@html SVG.next(20)}</button>
      <button class="iconbtn small" id="pfrepeat" type="button" title={repeatLabel} aria-label="Repeat" class:on={player.repeat !== "off"} aria-pressed={player.repeat !== "off"} onclick={() => player.cycleRepeat()}>{@html player.repeat === "one" ? SVG.repeatOne(16) : SVG.repeat(16)}</button>
    </div>
    <div class="pf-foot">
      <div class="pf-side pf-start"><button type="button" class="iconbtn" id="pfeq" aria-label="Equalizer" title="Equalizer" aria-expanded={eqOpen} aria-controls="pf-eq" class:on={eqOpen} onclick={() => { if (queueOpen) onqueue(); eqOpen = !eqOpen; }}><svg viewBox="0 0 24 24" width="27" height="27" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 4v6.2m0 4.4V20M12 4v2.6m0 4.4V20M18 4v10.4m0 4.4V20"/><circle cx="6" cy="12.4" r="2.2"/><circle cx="12" cy="8.8" r="2.2"/><circle cx="18" cy="16.6" r="2.2"/></svg></button></div>
      <button
        type="button"
        class="iconbtn"
        id="pfqueue"
        title="Playback queue"
        aria-label="Playback queue"
        aria-expanded={queueOpen}
        class:on={queueOpen}
        onclick={() => onqueue()}>☰</button>
      <div class="pf-side pf-end">
        {#if keep?.ready && player.track}
          <span class="pfsave" id="pfsave"><KeepControl {keep} song={player.track} /></span>
        {/if}
        <button type="button" class="iconbtn" id="pflike" title={player.liked ? "Unlike song" : "Like song"} aria-label={player.liked ? "Unlike song" : "Like song"} aria-pressed={player.liked} class:on={player.liked} onclick={() => void player.toggleLike()}>{player.liked ? "♥" : "♡"}</button>
      </div>
    </div>
    <!-- The filled part of the track is the `--vol` stop the stylesheet reads; the host paints
         it from the audio element itself (`paintVolume()`), and mute counts as zero without
         losing the level. -->
    {#if !hideVolume}
      <div class="pf-vol">
      <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 9v6h3.5L13 19V5L7.5 9H4Z"/><path d="M16 8.5a5 5 0 0 1 0 7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
      <input
        type="range"
        id="pfvol"
        min="0"
        max="100"
        step="1"
        value={Math.round(player.volume * 100)}
        style={`--vol:${Math.round((player.muted ? 0 : player.volume) * 100)}%`}
        title="Volume"
        aria-label="Volume"
        oninput={(event) => player.setVolume(Number(event.currentTarget.value) / 100)}
      />
      </div>
    {/if}
    <!-- The reading's own line, under the volume, as in the host: a secondary action, not a
         fifth control in the foot. Switched off (2026-12-07) with the site's copy — see
         `LYRICS_ENABLED` in `lib/player/store.svelte.ts`; uncomment and flip that switch.
    <div class="pf-lyrics">
      <button
        type="button"
        id="pflyrics"
        class:lyrics-ready={!!player.lyrics}
        disabled={!player.lyrics}
        aria-disabled={!player.lyrics}
        title="Lyrics"
        onclick={() => onlyrics()}>Lyrics</button>
    </div>
    -->
  </div>
</div>

<style>
  #player-full .pf-tab, #player-full .pf-top, #player-full .pf-text { touch-action: none; }
  :global(html[data-native-phone="on"]) #player-full .pf-tab { width: 64px; height: 44px; min-height: 44px; padding: 0; }

  /* The record's own `grab`/`grabbing` cursor is `player.css`'s, and it used to be overridden
     here because this client carried no angular drag — the cursor promised a control the pointer
     could not move. The drag is ported now (`discDown`/`discMove`/`discUp`), so the override is
     gone and the record reads as the thing it is: a keyboard slider that also answers a finger. */

  /* Under the title, and only when there is something to say: the visual baselines are captured
     without one, so this adds no pixel to the surfaces they pin. */
  .pf-error {
    margin: 6px 0 0;
    font-size: 12.5px;
    line-height: 1.4;
    color: var(--danger, #ff7a7a);
  }
</style>
