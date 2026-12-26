/* What the operating system is told about the song that is playing, and what it may do about it.
 *
 * The player's own surfaces are not the only place a person presses play. A locked phone, a
 * notification, a Bluetooth head unit and a car dash all draw from the platform's media session:
 * a tag (artwork, title, artist, album), a transport (play, pause, next, previous, seek) and a
 * timeline. None of that exists unless the page claims it, and until this file existed the
 * player claimed none of it — the assembled web app had a media session (`web/js/playback.js`)
 * and the player, which shares its styles but not its scripts, silently had no lock screen.
 *
 * Two rules are taken from that implementation because they were learned the hard way.
 *
 * The first is that `seekbackward` and `seekforward` are *cleared*, not claimed. Registering
 * either replaces the platform's skip pair with a ±10 s pair, which is the one thing that loses
 * next/previous on a car dash.
 *
 * The second is that a timeline never moves backwards without a real seek. `timeupdate` fires
 * about four times a second and the reported position wobbles; a published clock that follows
 * that wobble makes a head unit's elapsed time jump back a second at a time. The published value
 * keeps a high-water mark, and only a jump larger than `POSITION_JITTER` is read as the listener
 * having moved the playhead.
 *
 * What this cannot do: keep the audio alive. Background playback belongs to the shell's audio
 * session and the media element, not to a script — a suspended page runs no callbacks. This file
 * never schedules a timer for the same reason: every decision is taken when the store says
 * something changed, so a frozen and resumed page reports the truth rather than replaying a
 * queue of stale decisions.
 *
 * The platform is injected (`session`, `metadata`) rather than reached for, so the rules above
 * are testable outside a browser — the same seam `web/js/playback.js` uses.
 */

import type { Song } from "../subsonic";

/** How often the timeline may be pushed. A car draws seconds; `timeupdate` fires at ~4 Hz. */
export const POSITION_INTERVAL_MS = 1000;

/** Inside this window a smaller value is jitter, not a seek. */
export const POSITION_JITTER_SECONDS = 0.5;

/** Offered to the platform, in this order. */
export const TRANSPORT_ACTIONS = ["play", "pause", "previoustrack", "nexttrack", "seekto"] as const;

/** Offered nowhere: claiming either turns the skip pair into ±10 s. */
export const REFUSED_ACTIONS = ["seekbackward", "seekforward"] as const;

/** The part of the page's state the session is a picture of. */
export interface MediaSnapshot {
  track: Song | null;
  playing: boolean;
  position: number;
  duration: number;
  /** The resolved cover address for `track`, when the server has answered one. */
  artwork: string | null;
}

/** What a transport press does. Every method is the store's own, never a second player. */
export interface MediaTarget {
  play(): void;
  pause(): void;
  next(): void;
  previous(): void;
  /** Jump to a fraction of the track, 0..1 — the player's only seek. */
  seekTo(fraction: number): void;
}

/** The slice of `navigator.mediaSession` this file uses. Absent on a platform without one. */
export interface MediaSessionLike {
  metadata: unknown;
  playbackState: "none" | "paused" | "playing";
  setActionHandler(action: string, handler: ((details: MediaSessionActionDetails) => void) | null): void;
  setPositionState?(state?: { duration: number; playbackRate: number; position: number }): void;
}

/** `MediaMetadata`, when the platform has it. */
export type MetadataConstructor = new (init: {
  title?: string;
  artist?: string;
  album?: string;
  artwork?: Array<{ src: string; sizes?: string; type?: string }>;
}) => unknown;

export interface NowPlayingOptions {
  /** Where the truth is read from, on every publish. */
  source(): MediaSnapshot;
  target: MediaTarget;
  /** Defaults to `navigator.mediaSession`; `null` is a platform without one. */
  session?: MediaSessionLike | null;
  /** Defaults to `MediaMetadata`; `null` keeps the plain tag object. */
  metadata?: MetadataConstructor | null;
  /** A clock, for the throttle. `performance.now` by default. */
  now?: () => number;
}

/* WebKit draws no artwork entry without a declared type, so the type is read from the address the
   cover route actually served; anything unrecognised is the JPEG a Subsonic cover route returns. */
export function artworkType(url: string): string {
  const inline = /^data:(image\/(?:png|jpeg|gif|webp));/i.exec(url);
  if (inline) return inline[1]!.toLowerCase();
  const clean = url.split("#")[0]!.split("?")[0]!;
  const found = clean.match(/\.([a-z0-9]{2,4})$/i);
  const extension = found ? found[1]!.toLowerCase() : "";
  if (extension === "png") return "image/png";
  if (extension === "webp") return "image/webp";
  if (extension === "gif") return "image/gif";
  return "image/jpeg";
}

/**
 * The address to publish for lock-screen artwork. iOS fetches the artwork outside the page's
 * session, so a credentialed `/rest/getCoverArt` URI or an inline data URI can be refused or
 * dropped. When the server has extracted a cover, publish its anonymous, immutable `/api/art/`
 * URL; otherwise use whatever cover the store already resolved.
 */
export function artworkUri(origin: string, artHash: string | undefined, fallback: string | null): string | null {
  const base = origin.replace(/\/+$/, "");
  if (/^https?:\/\//i.test(base) && artHash && /^[a-f0-9]{32}$/i.test(artHash)) {
    return `${base}/api/art/${artHash}`;
  }
  return fallback || null;
}

function clampPosition(at: number, duration: number): number {
  const safe = Number.isFinite(at) && at > 0 ? at : 0;
  return Number.isFinite(duration) && duration > 0 ? Math.min(safe, duration) : safe;
}

function text(value: unknown): string {
  return value == null ? "" : String(value);
}

/**
 * One media session, kept in step with the store.
 *
 * `publish()` is idempotent and cheap: it diffs the snapshot against what the platform was last
 * told, so a caller may run it on every `timeupdate` without re-tagging the lock screen four
 * times a second.
 */
export class NowPlaying {
  #source: () => MediaSnapshot;
  #target: MediaTarget;
  #session: MediaSessionLike | null;
  #metadata: MetadataConstructor | null;
  #now: () => number;

  /** The last tag published, so an unchanged song is not re-published. */
  #tag: { id: string; artwork: string; title: string; artist: string; album: string } | null = null;
  #state: "none" | "paused" | "playing" | null = null;
  #publishedAt = -POSITION_INTERVAL_MS;
  #publishedValue = 0;
  #claimed = false;
  /** True once a queue-owning native player has taken over the platform's media session. */
  #handedOff = false;

  constructor(options: NowPlayingOptions) {
    this.#source = options.source;
    this.#target = options.target;
    this.#session = options.session === undefined ? defaultSession() : options.session;
    this.#metadata = options.metadata === undefined ? defaultMetadata() : options.metadata;
    this.#now = options.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
  }

  /** Whether this build has a platform session to talk to. */
  get available(): boolean {
    return this.#session !== null;
  }

  /**
   * Claim the transport. Called once, and again after a track change, because WebKit drops the
   * handlers when a session goes inactive (a pause, a background, a PWA resume) and the lock
   * screen then falls back to the platform's own layout.
   */
  claim(): void {
    if (this.#handedOff) return;
    const session = this.#session;
    if (!session || typeof session.setActionHandler !== "function") return;
    for (const action of REFUSED_ACTIONS) set(session, action, null);
    const handlers: Record<(typeof TRANSPORT_ACTIONS)[number], (details: MediaSessionActionDetails) => void> = {
      play: () => this.#target.play(),
      pause: () => this.#target.pause(),
      previoustrack: () => this.#target.previous(),
      nexttrack: () => this.#target.next(),
      seekto: (details) => {
        const at = Number(details?.seekTime);
        const { duration } = this.#source();
        if (!Number.isFinite(at) || at < 0 || !Number.isFinite(duration) || duration <= 0) return;
        this.#target.seekTo(Math.max(0, Math.min(1, at / duration)));
      },
    };
    for (const action of TRANSPORT_ACTIONS) set(session, action, handlers[action]);
    this.#claimed = true;
  }

  /** Publish whatever has changed. Safe to call on every store update. */
  publish(): void {
    if (this.#handedOff) return;
    const session = this.#session;
    if (!session) return;
    if (!this.#claimed) this.claim();

    const state = this.#source();
    this.#publishTag(state);
    this.#publishState(state);
    this.#publishPosition(state);
  }

  /**
   * Re-publish the tag after a media-element milestone (`loadedmetadata`, `canplay`, `playing`,
   * `emptied`). WebKit drops the now-playing metadata when an element detaches its resource, and
   * a head unit that latched the tag never asks again, so the tag is rebuilt even when the song
   * and its cover have not changed. The transport is re-claimed with it; on the same song the
   * published timeline keeps its high-water mark rather than restarting from zero.
   */
  retag(): void {
    if (this.#handedOff) return;
    const session = this.#session;
    if (!session) return;
    const state = this.#source();
    if (!state.track) {
      this.#publishTag(state);
      this.#publishState(state);
      return;
    }
    this.#publishTag(state, true);
    this.#publishState(state);
  }

  /** Nothing is playing here any more: no tag, no timeline, no transport. */
  clear(): void {
    const session = this.#session;
    this.#tag = null;
    this.#state = null;
    this.#publishedAt = -POSITION_INTERVAL_MS;
    this.#publishedValue = 0;
    this.#claimed = false;
    if (!session || this.#handedOff) return;
    try {
      session.metadata = null;
      session.playbackState = "none";
    } catch {
      /* A platform that refuses the clear keeps its last tag rather than throwing. */
    }
    if (typeof session.setActionHandler === "function") {
      for (const action of TRANSPORT_ACTIONS) set(session, action, null);
      for (const action of REFUSED_ACTIONS) set(session, action, null);
    }
  }

  /**
   * The page came back, or the car session reactivated. Re-claim the transport and re-tag the
   * current song: WebKit drops both when a media session goes inactive. A track the listener
   * paused stays paused; only an unfinished, interrupted play is resumed by the engine.
   */
  resume(): void {
    if (!this.#session || this.#handedOff) return;
    if (!this.#source().track) {
      this.clear();
      return;
    }
    this.#claimed = false;
    this.#tag = null;
    this.#state = null;
    this.#publishedAt = -POSITION_INTERVAL_MS;
    this.publish();
  }

  /**
   * Hand the platform session to the native player. A queue-owning app must let one owner
   * publish `MPNowPlayingInfoCenter` / `MediaSession`; once handed off, this object never sets
   * metadata, state or handlers again for the rest of the run.
   */
  handOff(): void {
    if (this.#handedOff) return;
    this.clear();
    this.#handedOff = true;
  }

  #publishTag(state: MediaSnapshot, force = false): void {
    const song = state.track;
    if (!song) {
      if (this.#tag !== null) {
        this.#tag = null;
        try {
          this.#session!.metadata = null;
        } catch {
          /* keep the previous tag */
        }
      }
      return;
    }
    const artwork = text(state.artwork);
    const title = text(song.title) || "Untitled";
    const artist = text(song.artist);
    const album = text(song.album);
    const changedTrack = !this.#tag || this.#tag.id !== song.id;
    if (!force && !changedTrack && this.#tag!.artwork === artwork &&
        this.#tag!.title === title && this.#tag!.artist === artist && this.#tag!.album === album) return;

    // Re-claim the transport on a track change or when WebKit reloads its media element.
    if (changedTrack) {
      this.#publishedAt = -POSITION_INTERVAL_MS;
      this.#publishedValue = 0;
    }
    if (force || changedTrack) this.claim();

    const tag = {
      title,
      artist,
      album,
      artwork: artwork ? [{ src: artwork, type: artworkType(artwork) }] : [],
    };
    const publish = (value: typeof tag) => {
      this.#session!.metadata = this.#metadata ? new this.#metadata(value) : value;
    };
    try {
      publish(tag);
    } catch {
      // An unsupported artwork URI must not also suppress the song's title, artist or album.
      // Milestone re-tags can attempt the artwork again after the media element is ready.
      try {
        publish({ ...tag, artwork: [] });
      } catch {
        this.#tag = null;
        return;
      }
    }
    this.#tag = { id: song.id, artwork, title, artist, album };
  }

  #publishState(state: MediaSnapshot): void {
    const wanted = state.track ? (state.playing ? "playing" : "paused") : "none";
    if (wanted === this.#state) return;
    this.#state = wanted;
    // A platform pause deactivates the session and drops the transport handlers; claim them
    // again immediately so the head unit's play button still reaches this app.
    if (wanted === "paused") this.claim();
    try {
      this.#session!.playbackState = wanted;
    } catch {
      /* the tag still carries the song */
    }
  }

  #publishPosition(state: MediaSnapshot): void {
    const session = this.#session;
    if (!session || typeof session.setPositionState !== "function") return;
    const duration = Number(state.duration);
    if (!state.track || !Number.isFinite(duration) || duration <= 0) return;

    const now = this.#now();
    if (now - this.#publishedAt < POSITION_INTERVAL_MS) return;

    let value = clampPosition(Number(state.position), duration);
    // A backwards jump bigger than the jitter window is the listener moving the playhead; a
    // smaller one is the element's own rounding and keeps the high-water mark.
    const seeked = value < this.#publishedValue - POSITION_JITTER_SECONDS;
    if (!seeked && value < this.#publishedValue) value = this.#publishedValue;
    value = clampPosition(value, duration);

    try {
      session.setPositionState({ duration, playbackRate: 1, position: value });
    } catch {
      return;
    }
    this.#publishedAt = now;
    this.#publishedValue = value;
  }
}

function set(session: MediaSessionLike, action: string, handler: ((details: MediaSessionActionDetails) => void) | null): void {
  try {
    session.setActionHandler(action, handler);
  } catch {
    /* An action the platform does not offer is not an error. */
  }
}

function defaultSession(): MediaSessionLike | null {
  if (typeof navigator === "undefined") return null;
  const session = (navigator as Navigator & { mediaSession?: MediaSessionLike }).mediaSession;
  return session ?? null;
}

function defaultMetadata(): MetadataConstructor | null {
  const ctor = (globalThis as { MediaMetadata?: MetadataConstructor }).MediaMetadata;
  return ctor ?? null;
}