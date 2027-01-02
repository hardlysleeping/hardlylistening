/* The engine seam.
 *
 * Two engines implement it: the browser's `<audio>`, and — on a phone — the platform's own player
 * behind Rust. The interface is what makes that a swap rather than a rewrite: the store owns the
 * queue and the decisions, the engine owns bytes and a playhead.
 *
 * One property is not symmetric and is the reason `ownsQueue` exists. A page can call
 * `advance()` when a track ends, because a page is running. On a locked phone it is not: iOS's
 * `AVQueuePlayer` and Android's Media3 session keep playing with the app suspended, and the next
 * track has to come from the player. So an engine that owns the queue is handed the playback
 * order once and reports back which item it moved to; an engine that does not is driven track by
 * track, and the store asks the server for each source as it goes.
 */

import { Equalizer, type EqualizerSettings } from "./equalizer";
import type { Song, StreamOptions } from "../subsonic";

export type Repeat = "off" | "all" | "one";

/** Load milestones a media element reports; each one re-publishes the now-playing tag. */
export type MediaMilestone = "loadedmetadata" | "canplay" | "playing" | "emptied";

export interface EngineEvents {
  /** Fired while playing, roughly four times a second. */
  time(positionSeconds: number, durationSeconds: number, seeking?: boolean): void;
  /** The current source finished. The *store* decides what plays next, unless it owns the queue. */
  ended(): void;
  playing(playing: boolean): void;
  loading(loading: boolean): void;
  error(message: string, source?: "equalizer"): void;
  /**
   * A queue-owning engine moved to another item in the order it was given, by itself or because
   * it was asked to. The store updates what it shows; it does not start anything.
   */
  track?(index: number): void;
  /** A load milestone on the active element, e.g. `emptied` dropping the lock-screen tag. */
  milestone?(kind: MediaMilestone): void;
}

export interface AudioEngine {
  readonly kind: "web" | "native";
  /** True when the engine advances through the queue itself and reports where it is. */
  readonly ownsQueue: boolean;

  /**
   * Extra stream parameters this engine needs from the server. An iPhone WebView rejects stored
   * `.m4a` files that carry attached cover video, so it asks for an MP3 transcode; a desktop or
   * browser engine wants the original bytes and leaves this unset.
   */
  streamOptions?: StreamOptions;

  setSource(url: string | null): void;
  play(): void;
  pause(): void;
  /** Jump to a fraction of the track, 0..1. */
  seekFraction(fraction: number): void;
  setVolume(volume: number): void;
  setMuted(muted: boolean): void;
  destroy(): void;
  setEqualizer?(settings: EqualizerSettings): void;

  /**
   * Fetch a source that is expected next, without playing it.
   *
   * A press must not be the first thing that asks for bytes: that made the gap between the tap
   * and the sound the whole of the network round trip plus the media pipeline's start-up. An
   * engine that can hold a second buffer warms it and is then asked to play an address it
   * already has. Optional, because a queue-owning player does this itself.
   */
  preload?(url: string | null): void;

  /**
   * The page or head unit came back. Resume only a play the platform interrupted, never a
   * pause the listener asked for. Optional because a queue-owning player handles its own
   * interruptions.
   */
  recover?(): void;

  /* The queue-owning half. A web engine has none of these, because the store does their job. */

  /** The playback order, as positions in `songs`, and what to do at the end. No URLs. */
  setQueue?(songs: readonly Song[], order: readonly number[], repeat: Repeat): void;
  /** Start the item at `index` in that order. */
  playAt?(index: number): void;
  /** Move one item forward or back. The player applies the "previous restarts after 3 s" rule. */
  skip?(direction: 1 | -1): void;
  /** Change the repeat mode without replacing the order. */
  setRepeat?(repeat: Repeat): void;
}

/** What `preload` leaves behind: enough buffered to start without asking the network again. */
const HAVE_CURRENT_DATA = 2;

/** The slice of the Web Audio Session API a phone WebView exposes (Safari 16.4+). */
interface PageAudioSession {
  type?: string;
  state?: string;
  addEventListener?(name: string, handler: () => void): void;
  removeEventListener?(name: string, handler: () => void): void;
}

function pageAudioSession(): PageAudioSession | null {
  if (typeof navigator === "undefined") return null;
  const session = (navigator as Navigator & { audioSession?: unknown }).audioSession;
  if (!session || typeof session !== "object") return null;
  return session as PageAudioSession;
}

export class WebAudioEngine implements AudioEngine {
  readonly kind = "web" as const;
  readonly ownsQueue = false;

  get streamOptions(): StreamOptions | undefined {
    return this.#singleElementPlayback ? { format: "mp3" } : undefined;
  }

  /** The element the person is hearing. */
  #active: HTMLAudioElement;
  /** The second buffer. Its bytes were fetched ahead of the press; it is silent until it swaps. */
  #standby: HTMLAudioElement;
  #events: EngineEvents;
  #makeAudio: () => HTMLAudioElement;
  #audioSession: PageAudioSession | null;
  #sessionInterrupted = (): boolean => this.#audioSession?.state === "interrupted";
  /** A phone may interrupt this page's audio session (the car route, another app) and end it later. */
  #audioSessionChanged = (): void => {
    if (!this.#playIntent) return;
    if (this.#sessionInterrupted()) {
      if (this.#active.paused && !this.#active.ended) this.#interrupted = true;
      return;
    }
    if (!this.#interrupted) return;
    this.recover();
  };
  /** iOS WebKit is less reliable when sequential tracks move between media elements. */
  #singleElementPlayback: boolean;
  #lastDuration = 0;
  #retrySeek: { generation: number; position: number } | null = null;
  #sourceGeneration = 0;
  #equalizer: Equalizer | null = null;
  #equalizerSetup: Promise<void> | null = null;
  #pendingEqualizerSettings: EqualizerSettings | null = null;
  /** Latest user intent, including while a replacement element is loading metadata. */
  #playIntent = false;
  /** The platform paused or refused playback while the listener still wanted it playing. */
  #interrupted = false;
  /** Invalidates play promises when the user pauses or a media reload supersedes them. */
  #playRequestGeneration = 0;
  /** Position and source captured before WebAudio reloads an element and resets its playhead. */
  #equalizerRestore: {
    source: string;
    standbySource: string | null;
    position: number;
    generation: number;
  } | null = null;
  /** Ordinary-element restore still waiting for metadata, kept across a quick EQ re-enable. */
  #ordinaryRestore: {
    source: string;
    standbySource: string | null;
    position: number;
    generation: number;
  } | null = null;

  /** The factory is injectable so a test can drive two fake elements instead of a browser's. */
  constructor(
    events: EngineEvents,
    make: () => HTMLAudioElement = () => new Audio(),
    options: { singleElementPlayback?: boolean } = {},
  ) {
    this.#events = events;
    this.#makeAudio = make;
    this.#audioSession = pageAudioSession();
    if (this.#audioSession?.addEventListener) {
      try {
        this.#audioSession.addEventListener("statechange", this.#audioSessionChanged);
      } catch {
        /* A session without events still plays; recovery falls back to visibility/pageshow. */
      }
    }
    const agent = typeof navigator === "undefined" ? "" : navigator.userAgent;
    const platform = typeof navigator === "undefined" ? "" : navigator.platform;
    this.#singleElementPlayback = options.singleElementPlayback ??
      (/iPhone|iPad|iPod/i.test(agent) || (platform === "MacIntel" && navigator.maxTouchPoints > 1));
    this.#active = this.#element(this.#makeAudio);
    this.#standby = this.#element(this.#makeAudio);
  }

  /**
   * One element, wired to the shared events.
   *
   * Both elements are wired, and every handler asks whether its element is the active one: a
   * standby finishing its fetch (`canplay`) or being unloaded must not move the playhead, the
   * loading state or the play button.
   */
  #element(make: () => HTMLAudioElement): HTMLAudioElement {
    const audio = make();
    audio.preload = "metadata";
    const mine = () => audio === this.#active;

    const seekPosition = () => {
      if (mine()) this.#events.time(audio.currentTime || 0, this.duration, true);
    };
    audio.addEventListener("seeking", seekPosition);
    audio.addEventListener("seeked", seekPosition);
    audio.addEventListener("timeupdate", () => {
      if (!mine()) return;
      if (audio.seeking) seekPosition();
      else this.#events.time(audio.currentTime || 0, this.duration);
    });
    audio.addEventListener("durationchange", () => {
      if (!mine()) return;
      if (this.duration !== this.#lastDuration) {
        this.#lastDuration = this.duration;
        if (audio.seeking) seekPosition();
        else this.#events.time(audio.currentTime || 0, this.duration);
      }
    });
    audio.addEventListener("ended", () => {
      if (mine()) this.#events.ended();
    });
    audio.addEventListener("play", () => {
      if (mine()) this.#events.playing(true);
    });
    audio.addEventListener("pause", () => {
      if (!mine()) return;
      // Only a pause the platform reported as an audio-session interruption is resumable.
      // A route disappearing (Bluetooth, headphones) pauses the element with the session still
      // active; resuming that on the next signal would blast the song out of the phone speaker.
      if (this.#playIntent && !audio.ended) {
        if (this.#sessionInterrupted()) {
          this.#interrupted = true;
        } else if (audio.paused) {
          this.#playIntent = false;
          this.#interrupted = false;
        }
      }
      this.#events.playing(false);
    });
    audio.addEventListener("waiting", () => {
      if (mine()) this.#events.loading(true);
    });
    audio.addEventListener("playing", () => {
      if (!mine()) return;
      this.#events.loading(false);
      this.#events.milestone?.("playing");
    });
    audio.addEventListener("canplay", () => {
      if (!mine()) return;
      this.#events.loading(false);
      this.#events.milestone?.("canplay");
    });
    audio.addEventListener("loadedmetadata", () => {
      if (!mine()) return;
      const retry = this.#retrySeek;
      this.#retrySeek = null;
      if (retry && retry.generation === this.#sourceGeneration && !audio.error) {
        audio.currentTime = retry.position;
        this.#events.time(retry.position, this.duration, true);
      }
      this.#events.milestone?.("loadedmetadata");
    });
    // Assigning a new src or calling load() on the active element detaches its resource, and
    // WebKit drops the now-playing tag with it; re-tagging here puts it back.
    audio.addEventListener("emptied", () => {
      if (mine()) this.#events.milestone?.("emptied");
    });
    audio.addEventListener("error", () => {
      // A queued error from the previous source can arrive after a skip.
      if (!mine() || !audio.error) return;
      this.#playRequestGeneration++;
      this.#playIntent = false;
      this.#interrupted = false;
      this.#events.playing(false);
      this.#events.loading(false);
      this.#events.error(audio.error.code === 2
        ? "The stream stopped. Check your connection and tap Play to retry."
        : "This track could not be played");
    });
    return audio;
  }

  /** Silence an element and let its buffer go. Called only after it has stopped being active. */
  #drop(audio: HTMLAudioElement): void {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  }

  #level(audio: HTMLAudioElement, volume: number, muted: boolean): void {
    audio.volume = Math.max(0, Math.min(1, volume));
    audio.muted = muted;
  }

  /** Replace elements that have been connected to WebAudio with ordinary media elements. */
  #restoreOrdinaryElements(
    activeSource: string | null,
    standbySource: string | null,
    position = 0,
    wasPlaying = false,
  ): void {
    const oldActive = this.#active;
    const oldStandby = this.#standby;
    const volume = oldActive.volume;
    const muted = oldActive.muted;
    this.#equalizer?.destroy();
    this.#equalizer = null;

    const generation = ++this.#sourceGeneration;
    this.#playIntent = wasPlaying;
    this.#equalizerRestore = null;
    this.#ordinaryRestore = activeSource && (position > 0 || wasPlaying)
      ? { source: activeSource, standbySource, position, generation }
      : null;
    const active = this.#element(this.#makeAudio);
    const standby = this.#element(this.#makeAudio);
    this.#active = active;
    this.#standby = standby;
    this.#level(active, volume, muted);
    this.#level(standby, volume, muted);

    if (standbySource && standbySource !== activeSource) {
      standby.preload = "auto";
      standby.src = standbySource;
      standby.load();
    }
    if (activeSource) {
      if (position > 0 || wasPlaying) {
        active.addEventListener("loadedmetadata", () => {
          if (generation !== this.#sourceGeneration || this.#active !== active) return;
          this.#ordinaryRestore = null;
          active.currentTime = position;
          if (this.#playIntent) void active.play().catch(() => {});
        }, { once: true });
      }
      active.src = activeSource;
      active.load();
    }
    // The element listeners check whether they are still active, so dropping these after the
    // replacement cannot report a stale pause or error to the store.
    this.#drop(oldActive);
    this.#drop(oldStandby);
  }

  /** The element itself, for a caller that needs the platform's own hooks. */
  get element(): HTMLAudioElement {
    return this.#active;
  }

  get duration(): number {
    const value = this.#active.duration;
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  get position(): number {
    return this.#active.currentTime || 0;
  }

  setSource(url: string | null): void {
    if (url === null) {
      if (this.#equalizer) {
        this.#restoreOrdinaryElements(null, null);
        return;
      }
      this.#sourceGeneration += 1;
      this.#ordinaryRestore = null;
      this.#drop(this.#active);
      this.#drop(this.#standby);
      return;
    }
    if (this.#active.src === url) return;
    if (this.#equalizer) {
      const standbySource = this.#standby.currentSrc || this.#standby.src;
      this.#restoreOrdinaryElements(url, standbySource);
      return;
    }
    // The warmed copy: swap rather than load. The element the press lands on has already got
    // its bytes, so `play()` starts from the buffer instead of from a request.
    if (!this.#singleElementPlayback && this.#standby.src === url && !this.#standby.error && this.#standby.readyState >= HAVE_CURRENT_DATA) {
      this.#sourceGeneration += 1;
      this.#ordinaryRestore = null;
      const spent = this.#active;
      this.#active = this.#standby;
      this.#standby = spent;
      // Dropped while it is no longer active, so its own `pause` cannot reach the store and
      // flicker the button between the two tracks.
      this.#drop(spent);
      return;
    }
    this.#sourceGeneration += 1;
    this.#ordinaryRestore = null;
    this.#events.loading(true);
    this.#active.src = url;
    // Assigning `src` already starts the media load algorithm. Calling load() again on iOS
    // aborts that fetch, which can drop the car/Bluetooth audio session at a track handoff.
    if (!this.#singleElementPlayback) this.#active.load();
  }

  preload(url: string | null): void {
    // Keep iOS WebKit on one media element from the first tap through automatic track changes.
    // Moving to a second <audio> at `ended` can lose the car/Bluetooth audio session and leave
    // the queue silent. The store still resolves the next stream URL in advance, so the handoff
    // does not wait on JavaScript after the current track stops.
    if (this.#singleElementPlayback) return;
    if (url === null) {
      this.#drop(this.#standby);
      return;
    }
    if (this.#standby.src === url || this.#active.src === url) return;
    // `auto` here and nowhere else: this element exists to fetch ahead, and its bytes are ones
    // the queue would have asked for at the next press anyway.
    this.#standby.preload = "auto";
    this.#standby.src = url;
    this.#standby.load();
  }

  /**
   * Declare music playback before asking the element to start.
   *
   * iOS chooses the web audio session category when audio starts and defaults to ambient while
   * nothing is audible. An ambient session mixes with whatever already holds the car route
   * (Apple Music) instead of interrupting it; an explicit playback session takes over the route.
   */
  #claimPlaybackSession(): void {
    const session = this.#audioSession;
    if (!session) return;
    try {
      if (session.type !== "playback") session.type = "playback";
    } catch {
      /* Older WebKit without the Audio Session API keeps its element-driven category. */
    }
  }

  play(): void {
    this.#playIntent = true;
    this.#interrupted = false;
    this.#claimPlaybackSession();
    this.#equalizer?.resume();
    const requestGeneration = ++this.#playRequestGeneration;
    const sourceGeneration = this.#sourceGeneration;
    const active = this.#active;
    // A failed resource stays in the media element until load() resets it.
    // Keep play() in the tap handler for iOS and seek once metadata returns.
    if (active.error && active.src) {
      const position = this.#retrySeek?.generation === sourceGeneration
        ? this.#retrySeek.position : active.currentTime;
      this.#retrySeek = Number.isFinite(position) && position > 0
        ? { generation: sourceGeneration, position } : null;
      this.#events.loading(true);
      active.load();
    }
    // An ended element is still holding the last song; pressing play at the end of the queue
    // must start it from the beginning rather than sit on the final frame.
    if (active.ended) active.currentTime = 0;
    /* A rejected `play()` is the autoplay policy, not a broken track: the store keeps the
       queue and the button stays a play button, which is the honest state. What is not honest
       is silence about *which* refusal it was — that reads as a track that ended for no
       reason. In a WebKit WebView the names are specific (`NotAllowedError` is the media
       policy, `NotSupportedError` an undecodable file), so the refusal reaches the surface. */
    void active.play().catch((error: unknown) => {
      if (requestGeneration !== this.#playRequestGeneration || sourceGeneration !== this.#sourceGeneration || active !== this.#active) return;
      const name = error instanceof Error ? error.name : "";
      // A load or a newer play superseded this request; the newer one reports its own outcome.
      if (name === "AbortError") return;
      // A media-policy refusal while a car session deactivates is temporary: keep the intent
      // and mark it interrupted so `recover()` can ask again on the next signal. Anything else
      // is a real failure and should not retry itself forever.
      if (name === "NotAllowedError") {
        this.#interrupted = true;
      } else {
        this.#playIntent = false;
        this.#interrupted = false;
      }
      this.#events.playing(false);
      this.#events.loading(false);
      this.#events.error(
        name === "NotAllowedError"
          ? "The app was not allowed to start the sound"
          : name === "NotSupportedError"
            ? "This file cannot be played in this app"
            : "The sound did not start",
      );
    });
  }

  recover(): void {
    if (!this.#playIntent || !this.#interrupted) return;
    if (!this.#active.paused || this.#active.ended) return;
    this.play();
  }

  pause(): void {
    this.#playIntent = false;
    this.#interrupted = false;
    this.#playRequestGeneration += 1;
    this.#active.pause();
    // A replacement element may already be paused while waiting for metadata, in which case
    // HTMLMediaElement.pause() emits no event. Publish the user's intent explicitly so the
    // store cannot remain stuck in the previous element's playing state.
    this.#events.playing(false);
  }

  seekFraction(fraction: number): void {
    const duration = this.duration;
    if (!duration) return;
    const target = Math.max(0, Math.min(1, fraction)) * duration;
    this.#active.currentTime = target;
    this.#events.time(target, duration, true);
  }

  setVolume(volume: number): void {
    // Both, because a swap must not land at the default level.
    this.#level(this.#active, volume, this.#active.muted);
    this.#level(this.#standby, volume, this.#standby.muted);
  }

  setMuted(muted: boolean): void {
    this.#active.muted = muted;
    this.#standby.muted = muted;
  }

  setEqualizer(settings: EqualizerSettings): void {
    this.#pendingEqualizerSettings = settings;
    // Loudness is a stage of its own, so it engages the graph even with the bands bypassed.
    const engaged = settings.enabled || settings.loudness;
    if (this.#equalizer) {
      if (!engaged) {
        const source = this.#active.currentSrc || this.#active.src;
        const pending = this.#equalizerRestore;
        const sameRestore = pending && pending.generation === this.#sourceGeneration && pending.source === source;
        const standbySource = sameRestore ? pending.standbySource : this.#standby.currentSrc || this.#standby.src;
        const position = sameRestore ? pending.position : this.#active.currentTime;
        this.#restoreOrdinaryElements(source || null, standbySource || null, position, this.#playIntent);
        return;
      }
      this.#equalizer.apply(settings);
      return;
    }
    if (!engaged && !this.#equalizerSetup) return;
    // Slider, Flat and Bypass changes can all arrive while the CORS probe is in flight.
    // Keep one probe and let its continuation read the newest settings.
    if (this.#equalizerSetup) return;
    // A WebAudio source silences cross-origin media unless the server grants CORS. Probe
    // before changing the playing element: servers without CORS keep their ordinary media
    // path and remain audible, with an explicit message that EQ is unavailable.
    const url = this.#active.currentSrc || this.#active.src;
    if (!url) { this.#events.error("Start a track before enabling the equalizer", "equalizer"); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    this.#equalizerSetup = (async () => {
      try {
        const response = await fetch(url, { mode: "cors", headers: { Range: "bytes=0-0" }, signal: controller.signal });
        if (!response.ok && response.status !== 206) throw new Error("CORS unavailable");
        await response.body?.cancel();
        const latest = this.#pendingEqualizerSettings;
        if (!latest?.enabled && !latest?.loudness) return;
        const active = this.#active, standby = this.#standby;
        const source = active.currentSrc || active.src;
        // A track may change during the probe. Do not enable WebAudio on an unprobed URL;
        // the finally block will start one fresh probe for the current source.
        if (source !== url) return;
        const ordinaryPending = this.#ordinaryRestore;
        const sameOrdinaryRestore = ordinaryPending && ordinaryPending.generation === this.#sourceGeneration && ordinaryPending.source === source;
        const standbySource = sameOrdinaryRestore ? ordinaryPending.standbySource : standby.currentSrc || standby.src;
        const position = sameOrdinaryRestore ? ordinaryPending.position : active.currentTime;
        const wasPlaying = this.#playIntent || !active.paused;
        // The load below intentionally supersedes any unresolved play() promise on this
        // element. Advance both generations before it can reject with AbortError.
        const sourceGeneration = ++this.#sourceGeneration;
        this.#playRequestGeneration += 1;
        this.#playIntent = wasPlaying;
        this.#ordinaryRestore = null;
        this.#equalizerRestore = { source, standbySource: standbySource || null, position, generation: sourceGeneration };
        active.crossOrigin = "anonymous";
        standby.crossOrigin = "anonymous";
        this.#equalizer = new Equalizer([active, standby]);
        this.#equalizer.apply(latest);
        // Reload through the now-authorized WebAudio path and resume at the same playhead.
        active.addEventListener("loadedmetadata", () => {
          if (sourceGeneration !== this.#sourceGeneration || this.#active !== active) return;
          active.currentTime = position;
          this.#equalizerRestore = null;
          if (this.#playIntent) {
            this.#equalizer?.resume();
            void active.play().catch(() => {});
          }
        }, { once: true });
        active.src = source;
        active.load();
        if (standbySource) { standby.src = standbySource; standby.load(); }
      }
      catch {
        if ((this.#pendingEqualizerSettings?.enabled || this.#pendingEqualizerSettings?.loudness) && (this.#active.currentSrc || this.#active.src) === url) {
          this.#events.error("This server does not allow equalizer access; playback continues without EQ", "equalizer");
        }
      } finally {
        clearTimeout(timer);
        this.#equalizerSetup = null;
        const latest = this.#pendingEqualizerSettings;
        const currentSource = this.#active.currentSrc || this.#active.src;
        if ((latest?.enabled || latest?.loudness) && !this.#equalizer && currentSource && currentSource !== url) {
          this.setEqualizer(latest);
        }
      }
    })();
  }

  destroy(): void {
    this.#sourceGeneration += 1;
    this.#playRequestGeneration += 1;
    if (this.#audioSession?.removeEventListener) {
      try {
        this.#audioSession.removeEventListener("statechange", this.#audioSessionChanged);
      } catch {
        /* nothing to release */
      }
    }
    this.#equalizer?.destroy();
    this.#drop(this.#active);
    this.#drop(this.#standby);
  }
}
