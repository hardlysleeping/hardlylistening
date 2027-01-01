<script lang="ts">
  /* The fullscreen player: the host's `#player-full`, with the controls this product has.
   *
   * The record, the stage sizing, the pull-to-dismiss geometry, the foot row's three groups, the
   * centred volume row and the lyrics line under it are the host's, unchanged — `player.css` is
   * imported as it is, so the numbers in it (a stage of
   * `min(86vw,520px,54vh,calc(100vh - 360px))`, the 55 px foot glyphs, the 44 px heart box) are
   * the record's numbers.
   *
   * The DJ record and cue pads use the same gestures and layout as the site. The control beside
   * the heart keeps the current song on this device.
   */
  import { EQ_LABELS } from "../lib/player/equalizer";
  import { tick, untrack } from "svelte";
  import { WebAudioEngine } from "../lib/player/engine";
  import { DiscScratch, DISC_TURN_SECONDS } from "../lib/player/disc-scratch";
  import { CUE_KEYS, CUE_HOLD_MS, readCues, withBookmark, writeCues, type CueSlots } from "../lib/player/cues";
  import { isLocalId } from "../lib/local/types";
  import { SVG } from "../lib/ui/icons";
  import type { PlayerStore } from "../lib/player/store.svelte";
  import QueuePanel from "./QueuePanel.svelte";
  import Subtitle from "./Subtitle.svelte";
  import LyricsOverlay from "./LyricsOverlay.svelte";
  import { fitMarquee, MARQUEE_FULL } from "../lib/ui/marquee";
  import { beginPlayerMotion, cancelPlayerMotion, elasticPlayerProgress } from "../lib/ui/player-transition";
  import { bindSwipe } from "../lib/ui/swipe";
  import type { KeepStore } from "../lib/keep/store.svelte";
  import KeepControl from "./player/KeepControl.svelte";
  import NeuralNoise from "./player/NeuralNoise.svelte";
  import PlayerBackgroundEffect from "./player/PlayerBackground.svelte";
  import GlitchArt from "./player/GlitchArt.svelte";
  import ArtTransition from "./player/ArtTransition.svelte";
  import DitherImage from "./player/DitherImage.svelte";
  import DitherBackdrop from "./player/DitherBackdrop.svelte";
  import { ditherState } from "../lib/app/ditherSettings.svelte";
  import type { PlayerBackground } from "../lib/app/appearance.svelte";

  interface Props {
    player: PlayerStore;
    open: boolean;
    background?: PlayerBackground;
    backgroundActive?: boolean;
    glitch?: boolean;
    onclose: () => void;
    queueOpen: boolean;
    onqueue: () => void;
    /** Native phones use their hardware and OS volume controls. */
    hideVolume?: boolean;
    /** Kept copies: fills the save slot beside the heart when this device holds songs. */
    keep?: KeepStore;
    /** Account identity for the cue points kept on this device. */
    cueScope?: string;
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
  let { player, open, background = "plasma", backgroundActive = true, glitch = true, onclose, queueOpen, onqueue, hideVolume = false, keep, cueScope = "preview", onartist, onalbum }: Props = $props();

  let eqOpen = $state(false);
  let eqShown = $state(false);
  let eqLanded = $state(false);
  function eqBand(index: number, value: number): void {
    const gains = [...player.equalizer.gains]; gains[index] = value;
    // A band moved off zero is the listener asking for the EQ; moving it back to zero
    // does not switch the curve off behind their back.
    const enabled = value !== 0 ? true : player.equalizer.enabled;
    player.setEqualizer({ ...player.equalizer, enabled, gains });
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
  let pull: ReturnType<typeof beginPlayerMotion> | undefined;
  async function close(pulled?: ReturnType<typeof beginPlayerMotion>): Promise<void> {
    if (settling || !full) return;
    settling = true;
    try {
      const motion = pulled ?? pull;
      if (motion) {
        if (await motion.settle(0)) {
          onclose();
          await tick();
        }
        motion.clear();
        if (pull === motion) pull = undefined;
        return;
      }
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
        const animation = full.animate([
          { opacity: 1, transform: "translateY(0)" },
          { opacity: 0, transform: "translateY(28px)" },
        ], { duration: 200, easing: "cubic-bezier(.4,0,1,1)", fill: "forwards" });
        await animation.finished.catch(() => {});
        onclose();
        await tick();
        animation.cancel();
      } else {
        onclose();
        await tick();
      }
    } finally {
      settling = false;
    }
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
  let slotShown = $state(false);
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

  const DISC_SEEK_MS = 60;
  const DISC_SPIN_SECONDS = 1.8;
  const scratch = new DiscScratch();

  let discDrag = $state<{
    pointer: number;
    trackId: string;
    last: number;
    angle: number;
    startAngle: number;
    base: number;
    target: number;
    moved: boolean;
    wasPlaying: boolean;
    omega: number;
    lastStamp: number;
  } | null>(null);
  let discAngle = $state<number | null>(null);
  let discDelay = $state(0);
  let discSeekAt = -Infinity;
  let disc = $state<HTMLDivElement>();
  let artEl = $state<HTMLImageElement>();
  let artFailedSrc = $state<string | null>(null);
  const artUrl = $derived(player.cover && player.cover !== artFailedSrc ? player.cover : null);
  function artError() {
    if (player.cover) artFailedSrc = player.cover;
  }
  function artLoaded(event: Event) {
    /* The server can answer a 1×1 placeholder with status 200; show the no-artwork surface
       instead of a blank square or WebKit's broken-image glyph. */
    const img = event.currentTarget as HTMLImageElement;
    if (img.naturalWidth <= 1 || img.naturalHeight <= 1) artFailedSrc = player.cover ?? "";
  }
  let artmode = $state(false);
  let coverDown: { pointer: number; x: number; y: number; at: number } | null = null;
  // Each open starts on the record, as on the site.
  $effect(() => { if (!open) artmode = false; });

  function setCoverArt(on: boolean): void {
    artmode = on;
  }

  // Svelte's ARIA typing lags the attribute the site uses; write it on the bound node so the
  // disc announces what a tap will do in both modes.
  $effect(() => {
    disc?.setAttribute(
      "aria-description",
      artmode ? "Album art. Tap to show the record again." : "Record. Tap the label to show the album art.",
    );
  });

  function positionNow(): number {
    return player.waveSource && player.engine instanceof WebAudioEngine
      ? player.engine.position : player.position;
  }

  function phaseAt(position: number): number {
    return (position % DISC_SPIN_SECONDS) / DISC_SPIN_SECONDS * 2 * Math.PI;
  }

  function discPhase(element: HTMLElement): number {
    const matrix = getComputedStyle(element).transform;
    try {
      const transform = new DOMMatrixReadOnly(matrix === "none" ? undefined : matrix);
      return Math.atan2(transform.b, transform.a);
    } catch { return discAngle ?? phaseAt(positionNow()); }
  }

  $effect.pre(() => {
    const playing = player.playing && open;
    void player.track?.id;
    untrack(() => {
      if (discDrag) return;
      const position = positionNow();
      discDelay = position % DISC_SPIN_SECONDS;
      discAngle = playing ? null : phaseAt(position);
    });
  });

  $effect(() => {
    const source = player.waveSource;
    if (!open || !source || player.duration <= 0 || player.duration > 600) return;
    void scratch.prepare(source);
    return () => scratch.release();
  });

  $effect(() => {
    const track = player.track?.id;
    if (open && track) return () => untrack(() => {
      // A gesture lost to a track switch or closing the surface must not leave audio paused.
      if (discDrag?.trackId === player.track?.id) finishDiscDrag();
      else cancelDiscDrag();
    });
  });

  function discPointerAngle(event: PointerEvent, previous?: number): number {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const x = event.clientX - (rect.left + rect.width / 2);
    const y = event.clientY - (rect.top + rect.height / 2);
    // At the spindle the angle is undefined; holding the centre must not jump the time.
    return Math.hypot(x, y) < 8 && previous !== undefined ? previous : Math.atan2(y, x);
  }

  function wrapAngle(delta: number): number {
    if (delta > Math.PI) return delta - 2 * Math.PI;
    if (delta < -Math.PI) return delta + 2 * Math.PI;
    return delta;
  }

  function discDown(event: PointerEvent): void {
    const duration = player.duration;
    if (event.button !== 0 || discDrag || !player.track || !Number.isFinite(duration) || duration <= 0) return;
    const element = event.currentTarget as HTMLElement;
    const phase = discPhase(element);
    const position = positionNow();
    discDrag = {
      pointer: event.pointerId,
      trackId: player.track.id,
      last: discPointerAngle(event),
      angle: phase,
      startAngle: phase,
      base: position,
      target: position,
      moved: false,
      wasPlaying: false,
      omega: 0,
      lastStamp: performance.now(),
    };
    discAngle = phase;
    // Prevent a second finger or the fullscreen swipe handler from stealing the gesture.
    element.setPointerCapture?.(event.pointerId);
    event.preventDefault();
    coverDown = { pointer: event.pointerId, x: event.clientX, y: event.clientY, at: performance.now() };
    if (player.engine.kind === "web") scratch.unlock();
    // The popup may have opened before the track had a duration. A hand on the record is a
    // good moment to retry a decode that failed or had not started yet.
    if (player.waveSource && !scratch.ready) void scratch.prepare(player.waveSource);
  }

  function discMove(event: PointerEvent): void {
    const drag = discDrag;
    if (!drag || drag.pointer !== event.pointerId || drag.trackId !== player.track?.id) return;
    const duration = player.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    const angle = discPointerAngle(event, drag.last);
    const delta = wrapAngle(angle - drag.last);
    if (!drag.moved && Math.abs(delta) > 0.0005) {
      drag.moved = true;
      drag.base = positionNow();
      drag.wasPlaying = player.playing;
      if (drag.wasPlaying) player.engine.pause();
    }
    const stamp = performance.now();
    const elapsed = stamp - drag.lastStamp;
    if (elapsed > 0) drag.omega = drag.omega * .55 + delta / (elapsed / 1000) * .45;
    drag.lastStamp = stamp;
    drag.last = angle;
    drag.angle += delta;
    discAngle = drag.angle;
    const turned = ((drag.angle - drag.startAngle) * DISC_TURN_SECONDS) / (2 * Math.PI);
    drag.target = Math.max(0, Math.min(duration, drag.base + turned));
    if (!drag.moved) return;
    seeking = true;
    seekAt = drag.target / duration;
    if (stamp - discSeekAt >= DISC_SEEK_MS) {
      discSeekAt = stamp;
      player.seekTo(seekAt);
    }
    scratch.move(drag.target, drag.omega, player.muted ? 0 : player.volume);
    event.preventDefault();
  }

  function cancelDiscDrag(): void {
    const drag = discDrag;
    discDrag = null;
    if (drag && disc?.hasPointerCapture?.(drag.pointer)) disc.releasePointerCapture(drag.pointer);
    scratch.end();
    discSeekAt = -Infinity;
    seeking = false;
  }

  function finishDiscDrag(): void {
    const drag = discDrag;
    if (!drag) return;
    cancelDiscDrag();
    const duration = player.duration;
    if (drag.trackId !== player.track?.id || duration <= 0) return;
    if (drag.moved) player.seekTo(Math.max(0, Math.min(duration, drag.target)) / duration);
    const position = drag.moved ? drag.target : positionNow();
    discDelay = position % DISC_SPIN_SECONDS;
    discAngle = phaseAt(position);
    if (drag.moved && drag.wasPlaying) {
      // The engine's pause event can be delivered after the pointer is released. Resume the
      // earlier play intent directly rather than toggling from that possibly stale event.
      player.engine.play();
    }
    if (drag.wasPlaying || player.playing) discAngle = null;
  }

  function discUp(event: PointerEvent): void {
    const down = coverDown;
    coverDown = null;
    if (!discDrag || discDrag.pointer !== event.pointerId) return;
    // One tap swaps the record for the sleeve and the sleeve for the record. The hit test is
    // the cover's own box: 44% of the disc in record mode, the whole disc in art mode, so the
    // same rule reads as "tap the label" and then "tap anywhere on the sleeve". A drag has
    // travelled and a hold has lasted, so neither counts as a tap.
    if (down && down.pointer === event.pointerId && event.type === "pointerup"
        && Math.hypot(event.clientX - down.x, event.clientY - down.y) <= 10
        && performance.now() - down.at <= 500) {
      const box = artEl?.getBoundingClientRect();
      if (box && box.width && event.clientX >= box.left && event.clientX <= box.right
          && event.clientY >= box.top && event.clientY <= box.bottom) {
        setCoverArt(!artmode);
      }
    }
    finishDiscDrag();
  }

  /* Four hot cues per track and account. Pad A is the member's Subsonic bookmark, so it is
     read and written there and travels across devices; B–D stay local to this device. */
  let cuesOn = $state(readCuesToggle());
  let cueSlots = $state<CueSlots>([null, null, null, null]);
  const cueStorageKey = $derived(`hl.player.cues.v1:${encodeURIComponent(cueScope)}:${encodeURIComponent(player.track?.id ?? "")}`);
  let cueHold: ReturnType<typeof setTimeout> | undefined;
  let cuePress: { pointer: number; slot: number; key: string; held: boolean } | null = null;
  let pendingCue: AbortController | null = null;
  let bookmarkSeq = 0;

  function readCuesToggle(): boolean {
    try { return localStorage.getItem("hl.cues.on") === "1"; } catch { return false; }
  }

  function toggleCues(): void {
    cuesOn = !cuesOn;
    try { localStorage.setItem("hl.cues.on", cuesOn ? "1" : "0"); } catch { /* session only */ }
  }

  $effect(() => {
    const key = cueStorageKey;
    const trackId = player.track?.id;
    cueSlots = readCues(key);
    if (trackId) void syncBookmark(trackId, key);
    return () => {
      cancelCuePress();
      pendingCue?.abort();
    };
  });

  async function syncBookmark(trackId: string, key: string): Promise<void> {
    if (isLocalId(trackId)) return;
    const seq = ++bookmarkSeq;
    const found = await player.bookmarks();
    if (found === null || seq !== bookmarkSeq || cueStorageKey !== key || player.track?.id !== trackId) return;
    const bookmark = found.find((item) => item.song.id === trackId);
    cueSlots = withBookmark(cueSlots, bookmark?.position ?? null);
    writeCues(key, cueSlots);
  }

  function setCue(slot: number, position: number | null): void {
    if (!player.track) return;
    const trackId = player.track.id;
    cueSlots[slot] = position;
    writeCues(cueStorageKey, cueSlots);
    if (slot === 0) {
      bookmarkSeq += 1;
      if (position == null) void player.clearBookmark(trackId);
      else void player.setBookmark(trackId, position);
    }
  }

  async function jumpToCue(position: number): Promise<void> {
    const trackId = player.track?.id;
    if (!trackId || player.duration <= 0) return;
    pendingCue?.abort();
    const attempt = new AbortController();
    pendingCue = attempt;
    const engine = player.engine;
    const seek = () => {
      if (attempt.signal.aborted || player.track?.id !== trackId || player.duration <= 0) return;
      player.seekTo(Math.min(position, player.duration) / player.duration);
    };
    // A restored song may have a duration in its catalogue record before the media is loaded.
    // Start it first in that case, then move its real playhead as soon as metadata arrives.
    if (engine instanceof WebAudioEngine && !engine.duration) {
      if (!player.playing) await player.toggle();
      if (attempt.signal.aborted || player.track?.id !== trackId) return;
      if (engine.duration) seek();
      else engine.element.addEventListener("loadedmetadata", seek, { once: true, signal: attempt.signal });
    } else {
      seek();
      if (!player.playing) await player.toggle();
    }
  }

  function activateCue(slot: number): void {
    const at = cueSlots[slot];
    if (at != null) void jumpToCue(at);
    else if (player.duration > 0) setCue(slot, Math.max(0, Math.min(player.duration, positionNow())));
  }

  function cancelCuePress(): void {
    if (cueHold !== undefined) clearTimeout(cueHold);
    cueHold = undefined;
    cuePress = null;
  }

  function cueDown(event: PointerEvent, slot: number): void {
    if (event.button !== 0 || cuePress) return;
    const press = { pointer: event.pointerId, slot, key: cueStorageKey, held: false };
    cuePress = press;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    if (cueSlots[slot] != null) cueHold = setTimeout(() => {
      if (press !== cuePress || cueStorageKey !== press.key) return;
      press.held = true;
      setCue(slot, null);
      navigator.vibrate?.(10);
    }, CUE_HOLD_MS);
  }

  function cueUp(event: PointerEvent): void {
    const press = cuePress;
    if (!press || press.pointer !== event.pointerId) return;
    cancelCuePress();
    if (!press.held && press.key === cueStorageKey) activateCue(press.slot);
  }

  /* The title is measured only while the surface is up: a shut player is `display:none`, and a
     title set through it has no width to compare against. Opening re-runs this, which is the
     moment the box first has a size. */
  $effect(() => {
    if (!open) return;
    const key = `${player.track?.id ?? ""}:${title}`;
    fitMarquee(titleEl, title, MARQUEE_FULL, { key, durationMs: 640 });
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
    const travel = Math.max(120, innerHeight - 150);
    const progressAt = (distance: number) => 1 - Math.max(0, elasticPlayerProgress(distance, travel));
    const unbind = bindSwipe(surface, (direction) => {
      if (direction === "left") void player.next();
      else if (direction === "right") void player.previous();
    }, {
      threshold: .16,
      onVerticalMove: (distance) => {
        if (settling || queueOpen || player.lyricsOpen || eqOpen || (!pull && surface.classList.contains("drag-preview"))) return;
        if (!pull && distance <= 0) return;
        pull ??= beginPlayerMotion(surface, 1);
        pull.paint(progressAt(distance));
      },
      onVerticalEnd: (distance, committed) => {
        const motion = pull;
        if (settling || !motion) return;
        motion.paint(progressAt(distance));
        if (committed && !queueOpen && !player.lyricsOpen && !eqOpen) void close(motion);
        else {
          settling = true;
          void motion.settle(1).finally(() => {
            motion.clear();
            if (pull === motion) pull = undefined;
            settling = false;
          });
        }
      },
    });
    return () => {
      unbind();
      cancelPlayerMotion(surface);
      pull = undefined;
    };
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
    if (!details || !items) return;
    const used = 56;
    items.style.maxHeight = `${Math.max(120, Math.round(snap(details.getBoundingClientRect().height) - used))}px`;
  }

  function clearSheetGeometry(): void {
    headTravel = 0;
    slotTop = null;
    slotBottom = null;
    const items = document.getElementById("playback-items");
    if (items) items.style.maxHeight = "";
  }

  let queueVisible = false;
  let eqVisible = false;
  let queueTimer: ReturnType<typeof setTimeout> | undefined;
  let eqTimer: ReturnType<typeof setTimeout> | undefined;

  function finishQueue(): void {
    if (queueTimer !== undefined) { clearTimeout(queueTimer); queueTimer = undefined; }
    slotShown = false;
    if (!eqShown) clearSheetGeometry();
  }

  function slotTransitionEnd(event: TransitionEvent): void {
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.id !== "playback-panel") return;
    if (event.propertyName !== "transform") return;
    if (queueOpen || !slotShown) return;
    finishQueue();
  }

  // A fullscreen player that is closed leaves no overlay behind: every sheet resets at once.
  $effect(() => {
    if (open) return;
    eqOpen = false;
    seeking = false;
    queueVisible = false;
    eqVisible = false;
    if (queueTimer !== undefined) { clearTimeout(queueTimer); queueTimer = undefined; }
    if (eqTimer !== undefined) { clearTimeout(eqTimer); eqTimer = undefined; }
    slotShown = false;
    landed = false;
    eqShown = false;
    eqLanded = false;
    clearSheetGeometry();
  });

  // The queue: show the slot, measure the column while closed, then add the class one frame
  // later so the slide has a start value. Closing removes the class at once and keeps the
  // geometry until the transform has landed (transitionend, or a 700 ms guard).
  $effect(() => {
    if (!open) return;
    if (queueOpen) {
      untrack(() => { if (eqOpen) eqOpen = false; });
      queueVisible = true;
      if (queueTimer !== undefined) { clearTimeout(queueTimer); queueTimer = undefined; }
      landed = false;
      slotShown = true;
      let cancelled = false;
      void tick().then(() => {
        if (cancelled) return;
        placeSheet();
        requestAnimationFrame(() => {
          if (cancelled) return;
          landed = true;
          requestAnimationFrame(() => {
            if (!cancelled && queueOpen) capList();
          });
        });
      });
      return () => { cancelled = true; };
    }
    landed = false;
    if (queueVisible) {
      queueVisible = false;
      if (queueTimer !== undefined) clearTimeout(queueTimer);
      queueTimer = setTimeout(finishQueue, 700);
    }
  });

  // The equalizer is the queue's twin: the same band of the column, entered and left with
  // the same move, one open at a time, and hidden only after its 460 ms exit finishes.
  $effect(() => {
    if (!open) return;
    if (queueOpen || !eqOpen) {
      eqLanded = false;
      if (eqVisible) {
        eqVisible = false;
        if (eqTimer !== undefined) clearTimeout(eqTimer);
        eqTimer = setTimeout(() => {
          eqTimer = undefined;
          eqShown = false;
          if (!slotShown) clearSheetGeometry();
        }, 460);
      } else if (!eqOpen) {
        eqShown = false;
      }
      return;
    }
    eqVisible = true;
    if (eqTimer !== undefined) { clearTimeout(eqTimer); eqTimer = undefined; }
    eqShown = true;
    eqLanded = false;
    let cancelled = false;
    void tick().then(() => {
      if (cancelled) return;
      placeSheet();
      requestAnimationFrame(() => {
        if (cancelled) return;
        eqLanded = true;
      });
    });
    return () => { cancelled = true; };
  });
</script>

<div
  id="player-full"
  class:on={open}
  class:has-art={!!artUrl}
  class:artmode={artmode}
  class:queue-open={landed && queueOpen}
  class:eq-open={eqLanded && eqOpen}
  data-background={background}
  role="dialog"
  aria-modal="true"
  aria-label="Now playing"
  inert={!open}
  tabindex="-1"
  bind:this={full}
>
  <div class="pf-panel">
  {#if background === "plasma"}
    <NeuralNoise className="pf-noise" url={artUrl} title={player.track?.title ?? ""} active={open && backgroundActive} animate={player.playing && open} image={artEl ?? null} />
  {:else}
    <PlayerBackgroundEffect kind={background} active={open && backgroundActive && player.playing} />
  {/if}
  {#if ditherState.enabled && background !== "plasma"}<DitherBackdrop trigger={artUrl ?? ""} />{/if}
  <div class="pf-artwash" aria-hidden="true"></div>
  <button class="pf-tab" id="pfclose" type="button" aria-label="Close fullscreen player" title="Close" onclick={() => void close()}>⌄</button>
  <div class="pf-body">
    <div class="pf-top" id="pf-top">
      <div class="pf-stage">
        <div class="pf-disc-shell">
          <div
            id="pf-disc"
            class="pf-disc"
            bind:this={disc}
            class:spinning={player.playing && discDrag === null}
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
            onlostpointercapture={discUp}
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
              bind:this={artEl}
              alt="Album art on the record label"
              src={artUrl ?? ""}
              style:visibility={artUrl ? "visible" : "hidden"}
              onerror={artError}
              onload={artLoaded}
            />
            <DitherImage src={artUrl ?? ""} />
            <GlitchArt src={artUrl ?? ""} analysis={player.analysis} playing={player.playing} position={player.position} duration={player.duration} enabled={glitch} />
            <ArtTransition src={artUrl ?? ""} natural={player.lastNaturalChange} enabled={true} />
            <span class="pf-spindle" aria-hidden="true"></span>
          </div>
        </div>
        <LyricsOverlay
          lyrics={player.lyrics}
          open={player.lyricsOpen}
          current={player.lyricsLine}
          onclose={() => player.closeLyrics()}
        />
        <div class="pf-cues" id="pf-cues" class:on={cuesOn} role="group" aria-label="Cue points" inert={queueOpen || eqOpen || player.lyricsOpen}>
          {#each CUE_KEYS as key, slot (key)}
            {@const at = cueSlots[slot]}
            <button class="pf-cue" class:set={at != null} type="button" data-cue={slot}
              aria-label={at != null ? `Cue ${key} at ${clock(at)}. Tap to jump, hold to clear.` : `Cue ${key} empty. Tap to set at the playhead.`}
              title={at != null ? `Cue ${key} · ${clock(at)} — hold to clear` : `Set cue ${key} at the playhead`}
              onpointerdown={(event) => cueDown(event, slot)} onpointerup={cueUp}
              onpointercancel={cancelCuePress} onlostpointercapture={cancelCuePress}
              oncontextmenu={(event) => { event.preventDefault(); if (cuePress) cuePress.held = true; setCue(slot, null); }}
              onclick={(event) => { if (event.detail === 0) activateCue(slot); }}
              onkeydown={(event) => { if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); setCue(slot, null); } }}>
              <span class="pf-cue-key">{key}</span><span class="pf-cue-time">{at != null ? clock(at) : "—"}</span>
              {#if slot === 0}<span class="pf-cue-mark" aria-hidden="true">{@html SVG.bookmark(8)}</span>{/if}
            </button>
          {/each}
        </div>
      </div>
      <div class="pf-text" bind:this={textBlock} style={headTravel && (queueOpen || eqOpen) ? `transform:translateY(-${headTravel}px)` : ""}>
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
      style={slotShown
        ? `display:flex;${slotTop ? `--pf-slot-top:${slotTop};` : ""}${slotBottom ? `bottom:${slotBottom}` : ""}`
        : ""}
      ontransitionend={slotTransitionEnd}
    >
      {#if open}
        <QueuePanel player={player} open={queueOpen} onclose={() => onqueue()} />
      {/if}
    </div>

    <div
      class="pf-eq"
      id="pf-eq"
      hidden={!eqShown}
      style={eqShown ? `--pf-slot-top:${slotTop ?? "120px"};${slotBottom ? `bottom:${slotBottom};` : ""}` : ""}
    >
      <div class="pf-eq-head"><b>Equalizer</b>
        <button type="button" id="pf-eq-bypass" class:on={!player.equalizer.enabled} aria-pressed={!player.equalizer.enabled} onclick={() => player.setEqualizer({...player.equalizer, enabled: !player.equalizer.enabled})}>Bypass</button>
        <button type="button" id="pf-eq-flat" onclick={() => player.setEqualizer({...player.equalizer, gains: [0,0,0,0,0,0], enabled: false, loudness: player.equalizer.loudness})}>Flat</button>
        <button type="button" id="pf-eq-close" aria-label="Close the equalizer" onclick={() => (eqOpen = false)}>Close</button>
      </div>
      <div class="pf-eq-bands" id="pf-eq-bands">
        {#each EQ_LABELS as label, index (label)}
          {@const gain = player.equalizer.gains[index] ?? 0}
          <label class="pf-eq-band"><span>{label}</span><input type="range" min="-12" max="12" step="1" value={gain} aria-label={`${label} gain`} oninput={(event) => eqBand(index, Number(event.currentTarget.value))} /><output>{gain > 0 ? "+" : ""}{gain}</output></label>
        {/each}
      </div>
      <label class="pf-eq-loud"><input type="checkbox" checked={player.equalizer.loudness} onchange={(event) => player.setEqualizer({...player.equalizer, loudness: event.currentTarget.checked})} /><span><b>Loudness</b> — bass lift and softer highs, with a limiter so it cannot clip.</span></label>
      <p class="pf-eq-note">Boosting bands above 0 dB can push the mix into clipping. On iPhone an active equalizer keeps audio inside the page, so leaving it bypassed keeps playback alive when the screen locks.</p>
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
      <div class="pf-side pf-start">
        <button type="button" class="iconbtn" id="pfcues" aria-pressed={cuesOn} aria-controls="pf-cues" class:on={cuesOn} title="Cue points" aria-label="Cue points" onclick={toggleCues}>Cue</button>
        <button type="button" class="iconbtn" id="pfeq" aria-label="Equalizer" title="Equalizer" aria-expanded={eqOpen} aria-controls="pf-eq" class:on={player.equalizer.enabled || player.equalizer.loudness} onclick={() => { if (queueOpen) onqueue(); eqOpen = !eqOpen; }}><svg viewBox="0 0 24 24" width="27" height="27" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 4v6.2m0 4.4V20M12 4v2.6m0 4.4V20M18 4v10.4m0 4.4V20"/><circle cx="6" cy="12.4" r="2.2"/><circle cx="12" cy="8.8" r="2.2"/><circle cx="18" cy="16.6" r="2.2"/></svg></button></div>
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
        <button type="button" class="iconbtn" id="pflike" title={player.liked ? "Unlike song" : "Like song"} aria-label={player.liked ? "Unlike song" : "Like song"} aria-pressed={player.liked} class:on={player.liked} onclick={() => void player.toggleLike()}>{@html SVG.heart(22)}</button>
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
</div>

<style>
  #player-full .pf-tab, #player-full .pf-top, #player-full .pf-text { touch-action: none; }
  :global(html[data-native-phone="on"]) #player-full .pf-tab { width: 64px; height: 44px; min-height: 44px; padding: 0; }

  /* The record's own `grab`/`grabbing` cursor is `player.css`'s, and it used to be overridden
     here because this client carried no angular drag — the cursor promised a control the pointer
     could not move. The drag is ported now (`discDown`/`discMove`/`discUp`), so the override is
     gone and the record reads as the thing it is: a keyboard slider that also answers a finger. */

  /* Reserve the phone insets outside the panel once. Use the remaining
     height to size the record so the controls always have their own space. */
  @media (orientation: portrait) and (max-width: 760px), (max-height: 640px) {
    #player-full {
      --phone-top: var(--safe-t, env(safe-area-inset-top, 0px));
      --phone-bottom: var(--safe-b, env(safe-area-inset-bottom, 0px));
      --pf-panel-h: calc(100dvh - var(--phone-top) - var(--phone-bottom) - clamp(24px, 6dvh, 52px));
      box-sizing: border-box;
      padding-block: var(--phone-top) var(--phone-bottom);
    }
    #player-full .pf-panel { padding-block: 4px 12px; }
    /* Keep the art layers, but mask the library beneath them even when
       WebKit skips the backdrop blur on a composited panel. */
    :global(html #app) #player-full .pf-panel { background-color: var(--bg); }
    #player-full .pf-tab { margin-top: 0; flex: none; }
    #player-full .pf-body { justify-content: center; gap: clamp(6px, 1.4dvh, 14px); padding-top: 0; }
    #player-full .pf-stage { width: min(100%, 520px, calc(var(--pf-panel-h) - 350px)); }
  }
  @media (max-height: 640px) {
    #player-full .pf-stage { width: min(75vw, calc(var(--pf-panel-h) - 260px)); min-width: 0; }
    #player-full .pf-body { gap: 4px; }
  }

  .pf-error {
    margin: 6px 0 0;
    font-size: 12.5px;
    line-height: 1.4;
    color: var(--danger, #ff7a7a);
  }
</style>
