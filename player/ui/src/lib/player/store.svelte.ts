/* The player: one queue, one playhead, and the decisions about what plays next.
 *
 * What lives here and what does not is deliberate. This store owns the queue, the current
 * song, shuffle and repeat, and the rule for "the track ended". The engine owns bytes. The
 * client owns requests. A view paints what this says and calls these methods; no view holds a
 * copy of the playing song, because two copies of the truth is how the old page ended up
 * painting the same button from three places.
 *
 * Two things are not the store's to decide once the engine is native.
 *
 * The first is the bytes. A queue-owning engine is handed ids and an order; Rust resolves each
 * id to a stream address when it builds the platform queue, so `source()` is never called on
 * that path and no credential-in-a-URL reaches the page.
 *
 * The second is the advance. A page can call `advance()` when a track ends because a page is
 * running; with the screen off it is not, so the platform player moves through the order itself
 * and reports where it got to. The store follows (`track`) rather than leads. `advance()` still
 * owns the browser's rule, where a page is always running when a track ends.
 */

import { equalizerSettings, type EqualizerSettings } from "./equalizer";
import type { Bookmark, Lyrics, MusicServer, Song } from "../subsonic";
import { isLocalId } from "../local/types";
import { WebAudioEngine, type AudioEngine, type EngineEvents, type MediaMilestone } from "./engine";

export type RepeatMode = "off" | "all" | "one";

const VOLUME_KEY = "hl.player.volume";

/**
 * Lyrics are switched off (2026-12-07), on the site and in the player.
 *
 * The button took a slot in a bar and a line under the volume, and on a phone that space is
 * worth more than words almost nothing in the library carries. Nothing was deleted: the
 * reading, the overlay, the timing maths and both buttons are still here, and this one switch
 * is what stops the server being asked. Set it to `true` and restore the two commented-out
 * buttons (`CompactPlayer`'s `.pend`, `FullPlayer`'s `.pf-lyrics`) to bring them back.
 */
export const LYRICS_ENABLED = false;

/* The queue, as it was left. Scoped to the server that issued the ids, because a song id is only
 * a name on the server that gave it out; the record is cleared on sign-out for the same reason. */
const QUEUE_KEY = "hl.player.queue.v1";
/** The saved queue a standalone session owns: no server issued these ids. */
const STANDALONE_ORIGIN = "local";

/* Shuffle and repeat, as states rather than as actions. The host's page persists both and hands
 * them in at boot for exactly this reason: adopting `shuffle = true` must not re-shuffle the
 * queue that was restored, which is what calling `toggleShuffle()` would do. */
const MODES_KEY = "hl.player.modes.v1";

/** Length a play must reach before it counts: a third of the song, or four minutes if unknown. */
const PLAY_THRESHOLD_FALLBACK = 240;

function playThreshold(duration: number): number {
  return Number.isFinite(duration) && duration > 0 ? duration / 3 : PLAY_THRESHOLD_FALLBACK;
}

/** The fields painting needs, and nothing the server would have to be asked for. */
function songRecord(song: Song): Song {
  return {
    id: song.id,
    title: song.title,
    album: song.album,
    albumId: song.albumId,
    artist: song.artist,
    artistId: song.artistId,
    coverArt: song.coverArt,
    duration: song.duration,
  };
}

/** A saved entry is a song if it has the two fields a row cannot be drawn without. */
function asSong(value: unknown): Song | null {
  if (!value || typeof value !== "object") return null;
  const song = value as Record<string, unknown>;
  if (typeof song.id !== "string" || !song.id) return null;
  if (typeof song.title !== "string") return null;
  return song as unknown as Song;
}

function shuffled(count: number, first: number): number[] {
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  // The song that is already playing stays first: pressing shuffle is not a track change.
  if (first >= 0) {
    const at = order.indexOf(first);
    if (at > 0) [order[0], order[at]] = [order[at]!, order[0]!];
  }
  return order;
}

export class PlayerStore {
  track = $state<Song | null>(null);
  queue = $state<Song[]>([]);
  /** Position in `#order`, not in `queue`. */
  index = $state(-1);
  playing = $state(false);
  loading = $state(false);
  position = $state(0);
  duration = $state(0);
  shuffle = $state(false);
  repeat = $state<RepeatMode>("off");
  liked = $state(false);
  equalizer = $state<EqualizerSettings>(equalizerSettings(null));
  volume = $state(0.85);
  muted = $state(false);
  cover = $state<string | null>(null);
  waveSource = $state<string | null>(null);
  envelope = $state<Float32Array | null>(null);
  /** Loudness / bass / treble envelopes for the music-reactive visualizer. */
  analysis = $state<import("./envelope").TrackAnalysis | null>(null);
  /** The current song's lyrics, once the server has answered. `null` means none, as usual. */
  lyrics = $state<Lyrics | null>(null);
  /** Whether the overlay is showing. It lives here because both surfaces can open it. */
  lyricsOpen = $state(false);
  /** True when the last track change came from the song ending (not a manual skip). */
  lastNaturalChange = $state(false);
  error = $state<string | null>(null);

  #engine: AudioEngine;
  #events: EngineEvents;
  #playbackError: string | null = null;
  #server: MusicServer | null = null;
  #likeHandler: ((songId: string) => Promise<boolean>) | null = null;
  #milestoneHandler: ((kind: MediaMilestone) => void) | null = null;
  #scrobbleHandler: ((songId: string) => void) | null = null;
  /** A kept copy's address, when this device holds the song. Asked before the server. */
  #local: ((id: string) => Promise<string | null>) | null = null;
  #coverSource: ((id: string | undefined, size?: number) => Promise<string | null>) | null = null;
  #presentationSeq = 0;
  #startedPresentation = -1;
  #reportedPresentation = -1;
  #handledPresentation = -1;
  #reportingPresentation = -1;
  #reportRetryAt = 0;
  #listened = 0;
  /** The address of the server the queue came from; the saved copy is filed under it. */
  #origin = "";
  /** Whether the playing song's bytes were ever asked for. A restored queue has none yet. */
  #loaded = false;
  /**
   * The address the standby element is already holding, and the song it belongs to.
   *
   * Kept so the end of a track can hand over without asking the server anything. The latency is
   * the small half of it: between one song ending and the next starting there is no audio
   * playing, and a WebView that is not playing audio can be suspended in the middle of an
   * `await` — which is how a queue stops dead at the end of a song with the screen off.
   */
  #warm: { id: string; url: string } | null = null;
  /** The generation of the newest `#preloadNext`, so a look-up for the old next song is dropped. */
  #preloadSeq = 0;
  /* Reactive, because it is state: `upNext` and `upcoming` are readings of this list, and every
     edit used to change it *alongside* the queue, so a view was re-drawn by the queue's change
     rather than by the order's. The first edit that touches only the order — moving a row — was
     therefore applied and never drawn: the same list on screen, the new order playing. */
  #order = $state<number[]>([]);

  constructor(engine?: AudioEngine) {
    // One event object, made here, so every engine reports into the same place: the default web
    // engine is handed it, and a natively built engine is given `player.engineEvents`.
    this.#events = {
      time: (position, duration, seeking = false) => {
        const delta = Math.max(0, position - this.position);
        this.position = position;
        this.duration = duration;
        if (this.playing && !seeking) this.#maybeReportPlay(delta, duration, false);
      },
      ended: () => {
        // WebKit may deliver pause before ended and omit the last time update.
        this.#maybeReportPlay(Math.max(0, this.duration - this.position), this.duration, true);
        void this.advance();
      },
      playing: (playing) => {
        this.playing = playing;
      },
      loading: (loading) => {
        this.loading = loading;
      },
      error: (message, source) => {
        this.#playbackError = source === "equalizer" ? null : message;
        this.error = message;
      },
      track: (index) => this.#follow(index),
      milestone: (kind) => {
        if (kind === "playing") {
          if (this.error === this.#playbackError) this.error = null;
          this.#playbackError = null;
        }
        this.#milestoneHandler?.(kind);
      },
    };

    this.#engine = engine ?? new WebAudioEngine(this.#events);
    const stored = Number(localStorage.getItem(VOLUME_KEY) ?? "0.85");
    this.volume = Number.isFinite(stored) ? Math.max(0, Math.min(1, stored)) : 0.85;
    this.#engine.setVolume(this.volume);
    try { this.equalizer = equalizerSettings(JSON.parse(localStorage.getItem("hl.player.eq") || "null")); } catch { /* defaults */ }
    // Restore the settings now; open the output graph only from a user gesture.

    /* The modes come back as state only. The order that plays is the order that was saved, so a
       restored queue is not shuffled a second time on the way in. */
    try {
      const raw = localStorage.getItem(MODES_KEY);
      const modes = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
      if (modes) {
        if (typeof modes.shuffle === "boolean") this.shuffle = modes.shuffle;
        if (modes.repeat === "off" || modes.repeat === "all" || modes.repeat === "one") {
          this.repeat = modes.repeat;
          this.#engine.setRepeat?.(this.repeat);
        }
      }
    } catch {
      /* Corrupt or unavailable storage leaves the defaults; it never blocks the app. */
    }
  }

  /** File the two modes, the way the volume and the queue are filed. */
  #persistModes(): void {
    try {
      localStorage.setItem(MODES_KEY, JSON.stringify({ shuffle: this.shuffle, repeat: this.repeat }));
    } catch {
      /* A private window refuses storage; the modes still work for this session. */
    }
  }

  /** The events a natively built engine reports into. One seam, whoever builds the engine. */
  get engineEvents(): EngineEvents {
    return this.#events;
  }

  /** The server origin this session is bound to, or `local` for a standalone queue. */
  get origin(): string {
    return this.#origin;
  }

  get engine(): AudioEngine {
    return this.#engine;
  }

  /** The engine a native build passes in, once it has one. */
  useEngine(engine: AudioEngine): void {
    this.#engine.destroy();
    this.#engine = engine;
    this.#engine.setVolume(this.volume);
    this.#engine.setMuted(this.muted);
    // A queue that exists is handed over rather than dropped: an engine swapped in after something
    // started would otherwise play the current song and then stop.
    if (this.queue.length) {
      this.#pushQueue();
      if (this.#engine.ownsQueue && this.index >= 0) this.#engine.playAt?.(this.index);
    }
  }

  /** Native phones route output through the OS volume controls. Ignore an old app-level
   * volume/mute value so an upgrade cannot leave the hidden WebView output permanently silent. */
  useSystemVolume(): void {
    this.volume = 1;
    this.muted = false;
    this.#engine.setVolume(1);
    this.#engine.setMuted(false);
  }

  attach(server: MusicServer, origin = ""): void {
    this.#server = server;
    this.#origin = origin;
    this.restoreQueue();
  }

  /** Start a queue that belongs to this device alone, with no server account. */
  attachStandalone(): void {
    this.#server = null;
    this.#origin = STANDALONE_ORIGIN;
    this.restoreQueue();
  }

  /**
   * Say where a kept copy can be played from. The player asks this first, before it asks the
   * server: a song held on this device is the one case where a bad connection cannot stop the
   * music. Returns `null` for a song that is not held, and the player falls back to the stream.
   */
  useCoverSource(loader: ((id: string | undefined, size?: number) => Promise<string | null>) | null): void {
    this.#coverSource = loader;
  }

  useLocalSource(resolver: ((id: string) => Promise<string | null>) | null): void {
    this.#local = resolver;
  }

  /**
   * Put back the queue the last session left, if it belongs to this server.
   *
   * Nothing about this starts audio: no source is resolved, the engine is not told to play, and
   * `playing` stays false. What it does restore is the playhead, which is a deliberate difference
   * from the host page's restore: the host has a queue drawer that stands on its own, so it can
   * bring back a list with no current song. This client's queue lives inside the fullscreen
   * player, which only exists once there is a track — a restored list with no playhead would be a
   * queue nobody could reach. So the track comes back too, paused, and pressing play starts it.
   *
   * A saved order that does not describe the saved queue exactly is dropped rather than repaired:
   * a permutation with a hole in it is a queue that plays the wrong song.
   */
  restoreQueue(): void {
    if (!this.#origin || this.queue.length) return;
    let saved: Record<string, unknown> | null = null;
    try {
      const raw = localStorage.getItem(QUEUE_KEY);
      saved = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    } catch {
      return;
    }
    if (!saved || saved.server !== this.#origin) return;
    if (!Array.isArray(saved.queue)) return;
    const songs = saved.queue.map(asSong);
    if (songs.length === 0 || songs.some((song) => song === null)) return;
    const queue = songs as Song[];
    const order = Array.isArray(saved.order) ? saved.order : [];
    if (order.length !== queue.length) return;
    if (order.some((at) => typeof at !== "number" || !Number.isInteger(at) || at < 0 || at >= queue.length)) return;
    const seen = new Set(order as number[]);
    if (seen.size !== queue.length) return;
    const index = typeof saved.index === "number" && Number.isInteger(saved.index) ? saved.index : -1;
    if (index < -1 || index >= queue.length) return;

    this.queue = queue;
    this.#order = order as number[];
    this.index = index;
    this.#loaded = false;
    this.#warm = null;
    this.playing = false;
    const song = index >= 0 ? queue[this.#order[index]!] : undefined;
    if (song) {
      this.#present(song);
      /* The bar draws a clock from these, and a restored track never asked the server for its
         length — the metadata it was queued with already says it. */
      this.duration = song.duration ?? 0;
      this.position = 0;
    }
    this.#pushQueue();
  }

  /**
   * The account is gone: nothing queued, nothing playing, nothing to explain.
   *
   * A queue belongs to the server it came from — a song id only means something to the server that
   * gave it out — so carrying one across a sign-out would leave the next connection holding ids it
   * has never heard of. The error line belongs to that account for the same reason: after signing
   * out of one server and in to another, "This track could not be played" read as a verdict on the
   * new one, over a library that had just loaded perfectly.
   *
   * The engine is stopped as well as emptied, because a signed-out server's audio must not keep
   * sounding and a native queue must not keep its ids.
   */
  detach(): void {
    ++this.#presentationSeq;
    ++this.#preloadSeq;
    this.#engine.pause();
    this.#engine.setSource(null);
    this.#server = null;
    this.#loaded = false;
    this.#warm = null;
    this.#order = [];
    this.queue = [];
    this.index = -1;
    this.track = null;
    this.playing = false;
    this.loading = false;
    this.position = 0;
    this.duration = 0;
    this.cover = null;
    this.analysis = null;
    this.lyrics = null;
    this.lyricsOpen = false;
    this.liked = false;
    this.error = null;
    this.#playbackError = null;
    this.#pushQueue();
  }

  /** The song that plays next, for Up Next and for prefetch. */
  get upcoming(): Song[] {
    if (this.index < 0) return this.queue.slice(0, 5);
    return this.#order
      .slice(this.index + 1, this.index + 6)
      .map((at) => this.queue[at])
      .filter((song): song is Song => song !== undefined);
  }

  get progress(): number {
    return this.duration > 0 ? Math.max(0, Math.min(1, this.position / this.duration)) : 0;
  }

  /** Replace the queue and start at `startIndex`. */
  async playQueue(songs: readonly Song[], startIndex = 0): Promise<void> {
    const list = songs.slice();
    if (!list.length) return;
    this.queue = list;
    this.#order = this.shuffle ? shuffled(list.length, startIndex) : list.map((_, i) => i);
    const index = this.shuffle ? 0 : Math.max(0, Math.min(startIndex, list.length - 1));
    this.#pushQueue();
    await this.#start(index);
  }

  async playNow(song: Song): Promise<void> {
    this.queue = [song];
    this.#order = [0];
    this.#pushQueue();
    await this.#start(0);
  }

  /**
   * Play one song without rebuilding the queue.
   *
   * What the host's `playFromLibrary()` does with a row tap, and what this store had wrong:
   * "Tapping one song plays that song and leaves the queue exactly as it was: a song played from
   * the library sits on top of it, it does not replace it. Only play this album/playlist
   * (`playQueue`) builds a queue."
   *
   * A song already in the order plays where it sits, so the songs after it stay up next. One
   * that is not queued slides in at the current spot: the history before it is untouched, the
   * song that was playing becomes the next one, and everything still waiting stays in order.
   */
  async playSong(song: Song): Promise<void> {
    const at = this.#order.findIndex((position) => this.queue[position]?.id === song.id);
    if (at >= 0) {
      await this.#start(at);
      return;
    }
    const base = this.queue.length;
    this.queue.push(song);
    const spot = this.index < 0 ? 0 : Math.min(this.index, this.#order.length);
    this.#order.splice(spot, 0, base);
    this.#pushQueue();
    await this.#start(spot);
  }

  /** Add to the end without disturbing what is playing. */
  enqueue(songs: readonly Song[], options: { next?: boolean } = {}): void {
    if (!songs.length) return;
    if (!this.track) {
      void this.playQueue(songs, 0);
      return;
    }
    if (options.next) {
      const insertAt = this.index < 0 ? this.queue.length : this.#order[this.index]! + 1;
      this.queue.splice(insertAt, 0, ...songs);
      /* Shift by *position*, not by membership. Every entry at or after the insertion point moves
       * up, including one that happens to land on a number the new songs also take — asking
       * `added.includes(at)` cannot tell a new entry from an old one at the same number, so the
       * entry that was going to play next kept its old index, played the inserted song a second
       * time, and disappeared from the queue. */
      const shifted = this.#order.map((at) => (at >= insertAt ? at + songs.length : at));
      const added = songs.map((_, i) => insertAt + i);
      shifted.splice(this.index < 0 ? 0 : this.index + 1, 0, ...added);
      this.#order = shifted;
    } else {
      const base = this.queue.length;
      this.queue.push(...songs);
      this.#order.push(...songs.map((_, i) => base + i));
    }
    // A queue-owning player keeps its own copy of the order; an edit it is not told about is an
    // edit it will not play.
    this.#pushQueue();
  }

  /** The songs before the current one, in order; skipped entries count as passed. */
  get queuePast(): Song[] {
    if (this.index < 0) return [];
    return this.#order
      .slice(0, this.index)
      .map((at) => this.queue[at])
      .filter((song): song is Song => song !== undefined);
  }

  /** The songs after the current one, with their position in the up-next list. */
  get upNext(): Song[] {
    if (this.index < 0) return this.queue.slice();
    return this.#order
      .slice(this.index + 1)
      .map((at) => this.queue[at])
      .filter((song): song is Song => song !== undefined);
  }

  /* ---- editing the queue ---------------------------------------------------------------- */

  /** Play the absolute order position, forward or backward, without rebuilding the queue. */
  async playQueueAt(orderIndex: number): Promise<void> {
    if (!Number.isInteger(orderIndex)) return;
    if (orderIndex < 0 || orderIndex >= this.#order.length) return;
    if (this.#order[orderIndex] === undefined) return;
    // One path for both engines: `#start` is where "the order is the player's" is decided.
    await this.#start(orderIndex);
  }

  async playUpNext(position: number): Promise<void> {
    await this.playQueueAt(this.index + 1 + position);
  }

  /**
   * Move an up-next song to another position in the up-next list, 0 being the song after the
   * playhead.
   *
   * Only `#order` changes: the queue keeps every song, and the playhead is a position in the
   * order that is never crossed, so nothing needs renumbering and the current audio cannot be
   * touched by a reorder. That is what makes this safe to do mid-playback on a queue-owning
   * player too — `#pushQueue` hands over the new order, and its contract keeps the item that is
   * playing when that item is still in the order.
   */
  moveUpNext(from: number, to: number): void {
    const start = Math.max(0, this.index + 1);
    const count = this.#order.length - start;
    if (from === to) return;
    if (from < 0 || to < 0 || from >= count || to >= count) return;
    const [moved] = this.#order.splice(start + from, 1);
    if (moved === undefined) return;
    this.#order.splice(start + to, 0, moved);
    this.#pushQueue();
  }

  removeUpNext(position: number): void {
    const orderAt = this.index + 1 + position;
    if (orderAt <= this.index || orderAt >= this.#order.length) return;
    const queueAt = this.#order[orderAt]!;
    this.#order.splice(orderAt, 1);
    this.queue.splice(queueAt, 1);
    // Every index past the removed song shifts down by one, in both lists.
    this.#order = this.#order.map((at) => (at > queueAt ? at - 1 : at));
    this.#pushQueue();
  }

  clearUpcoming(): void {
    const kept = this.index >= 0 ? this.#order.slice(0, this.index + 1) : [];
    const songs = kept.map((at) => this.queue[at]).filter((song): song is Song => song !== undefined);
    this.queue = songs;
    this.#order = songs.map((_, i) => i);
    this.index = songs.length ? Math.min(this.index, songs.length - 1) : -1;
    this.#pushQueue();
  }

  async toggle(): Promise<void> {
    if (!this.track) return;
    if (this.playing) {
      this.#engine.pause();
      return;
    }
    // A restored queue brings a track back with no source: the first press is the one that asks
    // the server for the bytes, not a `play()` on an engine that has never been given any.
    if (!this.#loaded) {
      await this.#start(this.index);
      return;
    }
    this.#engine.play();
  }

  async next(): Promise<void> {
    if (this.#engine.ownsQueue) {
      // The player holds the order and knows where it is; asking it to skip is the whole job.
      // The index moves when it reports `track`, so the button cannot disagree with the sound.
      this.#engine.skip?.(1);
      return;
    }
    const nextAt = this.index + 1;
    if (nextAt < this.#order.length) {
      await this.#start(nextAt);
      return;
    }
    if (this.repeat === "all" && this.#order.length) {
      await this.#start(0);
      return;
    }
    this.#engine.pause();
  }

  async previous(): Promise<void> {
    if (this.#engine.ownsQueue) {
      // The three-second rule lives with the playhead it is a rule about.
      this.#engine.skip?.(-1);
      return;
    }
    // A press after three seconds restarts the song, which is what every player does and what a
    // press meant by accident should not undo.
    if (this.position > 3) {
      this.seekTo(0);
      return;
    }
    const previousAt = this.index - 1;
    if (previousAt >= 0) {
      await this.#start(previousAt);
    } else {
      this.seekTo(0);
    }
  }

  /**
   * What happens when a track ends.
   *
   * A queue-owning player has already moved on by the time it says `ended` — that word means the
   * order ran out. There is nothing to start, and starting something would make the page and the
   * player disagree about what is playing.
   */
  async advance(): Promise<void> {
    if (this.#engine.ownsQueue) {
      this.playing = false;
      return;
    }
    if (this.repeat === "one") {
      this.#reportedPresentation = -1;
      this.#listened = 0;
      this.seekTo(0);
      this.#engine.setEqualizer?.(this.equalizer);
      this.#engine.play();
      return;
    }
    await this.next();
  }

  seekTo(fraction: number): void {
    if (!Number.isFinite(fraction)) return;
    const target = Math.max(0, Math.min(1, fraction));
    this.position = target * this.duration;
    this.#engine.seekFraction(target);
  }

  setEqualizer(settings: EqualizerSettings): void {
    this.equalizer = equalizerSettings(settings);
    this.#engine.setEqualizer?.(this.equalizer);
    try { localStorage.setItem("hl.player.eq", JSON.stringify(this.equalizer)); } catch { /* session only */ }
  }

  setVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, volume));
    this.volume = clamped;
    this.muted = clamped === 0;
    this.#engine.setVolume(clamped);
    this.#engine.setMuted(this.muted);
    try {
      localStorage.setItem(VOLUME_KEY, String(clamped));
    } catch {
      /* A private window refuses storage; the fader still works for this session. */
    }
  }

  toggleMute(): void {
    this.muted = !this.muted;
    this.#engine.setMuted(this.muted);
  }

  cycleRepeat(): void {
    this.repeat = this.repeat === "off" ? "all" : this.repeat === "all" ? "one" : "off";
    // Told, not re-pushed: replacing the order to change a mode would restart the track.
    this.#engine.setRepeat?.(this.repeat);
    this.#persistModes();
  }

  toggleShuffle(): void {
    this.shuffle = !this.shuffle;
    const currentQueueSpot = this.index >= 0 ? this.#order[this.index]! : 0;
    this.#order = this.shuffle
      ? shuffled(this.queue.length, currentQueueSpot)
      : this.queue.map((_, i) => i);
    this.index = this.shuffle ? 0 : currentQueueSpot;
    // A queue-owning player has its own copy of the order, so the new one is handed over and
    // playback resumes at the song the person is on. That restarts the track — the cost of
    // changing the order underneath a player that is holding it.
    this.#pushQueue();
    this.#persistModes();
    if (this.#engine.ownsQueue && this.index >= 0 && this.queue.length) {
      this.#engine.playAt?.(this.index);
    }
  }

  /** Clear a platform interruption; only an interrupted play is resumed. */
  recoverPlayback(): void {
    this.#engine.recover?.();
  }

  /** The line being sung, as an index into `lyrics.line`. `-1` when nothing is timed. */
  get lyricsLine(): number {
    const lines = this.lyrics?.line;
    if (!lines || !this.lyrics?.synced) return -1;
    let index = -1;
    for (let i = 0; i < lines.length; i += 1) {
      const start = lines[i]?.start;
      if (typeof start === "number" && start <= this.position) index = i;
      else if (typeof start === "number") break;
    }
    return index;
  }

  toggleLyrics(): void {
    if (!LYRICS_ENABLED) return;
    if (!this.lyrics || this.lyrics.line?.length === 0 && !this.lyrics.value) return;
    this.lyricsOpen = !this.lyricsOpen;
  }

  closeLyrics(): void {
    this.lyricsOpen = false;
  }

  async toggleLike(): Promise<void> {
    const song = this.track;
    if (!song) return;
    const isStillCurrent = () => this.track?.id === song.id;
    const nextLiked = !this.liked;
    this.liked = nextLiked;
    // A local song has no server row to change; its heart is this session's alone.
    if (isLocalId(song.id)) return;
    if (this.#likeHandler) {
      const result = await this.#likeHandler(song.id);
      if (isStillCurrent()) this.liked = result;
      return;
    }
    if (!this.#server) {
      if (isStillCurrent()) this.liked = !nextLiked;
      return;
    }
    try {
      if (nextLiked) await this.#server.star(song.id);
      else await this.#server.unstar(song.id);
    } catch (error) {
      if (isStillCurrent()) this.liked = !nextLiked;
      this.error = error instanceof Error ? error.message : "That favourite did not save";
    }
  }

  /** The member's bookmarks, or null when this server cannot be asked. */
  async bookmarks(): Promise<Bookmark[] | null> {
    if (!this.#server?.bookmarks) return null;
    try {
      return await this.#server.bookmarks();
    } catch {
      return null;
    }
  }

  /** Pad A is the member's bookmark: cue seconds become whole milliseconds there. */
  async setBookmark(songId: string, positionSeconds: number): Promise<void> {
    if (isLocalId(songId) || !this.#server?.createBookmark) return;
    try {
      await this.#server.createBookmark(songId, Math.round(Math.max(0, positionSeconds) * 1000));
    } catch {
      // Cues are an extra; the local pad still works offline.
    }
  }

  async clearBookmark(songId: string): Promise<void> {
    if (isLocalId(songId) || !this.#server?.deleteBookmark) return;
    try {
      await this.#server.deleteBookmark(songId);
    } catch {
      // Cues are an extra; the local pad still works offline.
    }
  }

  /** Let the app shell route player likes through the same library state as song rows. */
  useLikeHandler(handler: (songId: string) => Promise<boolean>): () => void {
    this.#likeHandler = handler;
    return () => {
      if (this.#likeHandler === handler) this.#likeHandler = null;
    };
  }

  /** Let the app shell re-publish the now-playing tag on media-element load milestones. */
  useMilestoneHandler(handler: (kind: MediaMilestone) => void): () => void {
    this.#milestoneHandler = handler;
    return () => {
      if (this.#milestoneHandler === handler) this.#milestoneHandler = null;
    };
  }

  useScrobbleHandler(handler: (songId: string) => void): () => void {
    this.#scrobbleHandler = handler;
    return () => {
      if (this.#scrobbleHandler === handler) this.#scrobbleHandler = null;
    };
  }

  /**
   * Report one play per presentation, once a third of the song has played through (or it
   * reached its end). The report carries the time listened so the server stores it, and the
   * device's own handler runs whether or not the server can answer.
   */
  #maybeReportPlay(delta: number, duration: number, ended: boolean): void {
    if (!this.track || isLocalId(this.track.id) ||
        this.#startedPresentation !== this.#presentationSeq ||
        this.#reportedPresentation === this.#presentationSeq) return;
    const length = Number.isFinite(duration) && duration > 0 ? duration : 0;
    if (Number.isFinite(delta)) this.#listened += delta;
    if (this.#listened <= 0) return;
    if ((!ended || length > 0) && this.#listened < playThreshold(length)) return;
    const seq = this.#presentationSeq;
    const songId = this.track.id;
    // The local history line and the server report are separate: the handler runs once per
    // presentation, while a failed server write stays eligible for a throttled retry.
    if (this.#handledPresentation !== seq) {
      this.#handledPresentation = seq;
      this.#scrobbleHandler?.(songId);
    }
    const scrobble = this.#server?.scrobble;
    if (!scrobble) {
      this.#reportedPresentation = seq;
      return;
    }
    if (this.#reportingPresentation === seq) return;
    const now = Date.now();
    if (!ended && now < this.#reportRetryAt) return;
    this.#reportingPresentation = seq;
    this.#reportRetryAt = now + 4000;
    const report: { listenedMs: number; durationMs?: number } = {
      listenedMs: Math.ceil(this.#listened * 1000),
    };
    if (length > 0) report.durationMs = Math.round(length * 1000);
    void scrobble(songId, report).then(() => {
      if (this.#reportingPresentation === seq) this.#reportingPresentation = -1;
      this.#reportedPresentation = seq;
    }).catch(() => {
      // Keep the play eligible; the next time update or the end of the song tries again.
      if (this.#reportingPresentation === seq) this.#reportingPresentation = -1;
    });
  }

  /* ---- what a song looks like, and what starts it ------------------------------------------ */

  // A cached URL may resolve successfully but fail to decode in the webview.
  // Try the small copy, then the album, once per URL and presentation.
  #failedCovers = new Set<string>();
  async recoverCover(failed: string | null): Promise<void> {
    const song = this.track;
    if (!song || failed !== this.cover || (failed && this.#failedCovers.has(failed))) return;
    const seq = this.#presentationSeq;
    if (failed) this.#failedCovers.add(failed);
    this.cover = null;
    for (const id of new Set([song.coverArt, song.albumId])) {
      if (!id) continue;
      const url = await (this.#coverSource ? this.#coverSource(id, 300) : this.#server?.cover(id, 300))?.catch(() => null);
      if (seq !== this.#presentationSeq) return;
      if (url && !this.#failedCovers.has(url)) {
        this.cover = url;
        return;
      }
    }
  }

  /**
   * Everything a surface paints about a song, plus the two decoration requests that may be slow.
   *
   * Nothing here plays. Cover and lyrics are asked for in the background and land only if this is
   * still the current song, so a slow answer for track seven cannot paint over track eight.
   */
  #present(song: Song): void {
    this.error = null;
    this.#playbackError = null;
    const seq = ++this.#presentationSeq;
    this.#listened = 0;
    this.#reportRetryAt = 0;
    const coverId = song.coverArt || song.albumId;
    this.#failedCovers.clear();
    const previous = this.track;
    const previousId = previous?.coverArt || previous?.albumId;
    this.lastNaturalChange = Boolean(
      previous && previous.id !== song.id && this.duration > 0 &&
      this.position >= this.duration - 2.5
    );
    this.track = song;
    // Tracks on the same album can retain their cover as the title changes. A different
    // album must never inherit the artwork from the song that just finished.
    if (!coverId || coverId !== previousId) this.cover = null;
    this.waveSource = null;
    this.envelope = null;
    this.analysis = null;
    this.position = 0;
    this.duration = song.duration ?? 0;
    this.liked = Boolean(song.starred);
    // A new track has new words; the old ones must not be read against the new clock, and the
    // reading closes with them. The host hides its overlay on `loadstart` for the same reason:
    // left open over a track the server has nothing for, it is an empty panel with a close
    // button and no explanation — words that belong to the song before, or none at all.
    this.lyrics = null;
    this.lyricsOpen = false;
    // The playhead is part of the saved queue, and this is the one place a new song becomes
    // current, so it is the place to file it. Written before the decoration requests below,
    // which can fail or take a while and must not decide whether the queue survives a reload.
    this.#persist();

    const server = this.#server;
    if (!this.cover && coverId) {
      // The disc label is the largest artwork on screen, so it asks for the tighter render
      // the site asks a provider for; the device falls back to its 300 px copy when that
      // one cannot be had. A local file's cover comes from the local cache and needs no server.
      const big = 640;
      const loader = this.#coverSource
        ?? (server ? (id: string | undefined, size?: number) => server.cover(id ?? "", size) : null);
      if (loader) {
        void loader(coverId, big).catch(() => null).then((url) => {
          if (seq !== this.#presentationSeq) return;
          if (url) this.cover = url;
          else void this.recoverCover(null);
        });
      }
    }
    if (!server) return;

    // Lyrics are not part of playing: a server that will not answer still plays the song. Off
    // entirely while `LYRICS_ENABLED` is false — no request, no field to paint.
    if (LYRICS_ENABLED) {
      void server
        .lyrics(song.id)
        .then((lyrics) => {
          if (seq === this.#presentationSeq) this.lyrics = lyrics;
        })
        .catch(() => {
          if (seq === this.#presentationSeq) this.lyrics = null;
        });
    }
  }

  /**
   * Start the song at `index` in the order.
   *
   * On a queue-owning player this is one instruction and no request: the order and the addresses
   * are already the player's. On the browser path this is the one place a song becomes bytes.
   */
  async #start(index: number): Promise<void> {
    const at = this.#order[index];
    const song = at === undefined ? undefined : this.queue[at];
    if (!song) return;

    this.index = index;
    this.#present(song);
    const seq = this.#presentationSeq;

    if (this.#engine.ownsQueue) {
      this.#loaded = true;
      this.#startedPresentation = seq;
      this.#engine.playAt?.(index);
      return;
    }

    /* The address is already on this device, in the standby element. Hand it over without a
       single `await`: the next song's bytes were fetched ahead of time by `#preloadNext`, with
       the local copy preferred exactly as below, so nothing is skipped — and a handover that
       suspends in the middle is a queue that stops at the end of a song. */
    const warm = this.#warm;
    if (warm && warm.id === song.id) {
      this.#loaded = true;
      this.#warm = null;
      this.waveSource = warm.url;
      this.#engine.setSource(warm.url);
      this.#startedPresentation = seq;
      this.#engine.setEqualizer?.(this.equalizer);
      this.#engine.play();
      this.#preloadNext();
      return;
    }

    try {
      // A local track (or a kept copy) first: it is already on this device, and it is the only
      // source that works with no server or network at all.
      const local = this.#local
        ? await this.#local(song.id).catch(() => null)
        : null;
      if (seq !== this.#presentationSeq) return;
      if (local) {
        this.#loaded = true;
        this.waveSource = local;
        this.#engine.setSource(local);
        this.#startedPresentation = seq;
        this.#engine.setEqualizer?.(this.equalizer);
        this.#engine.play();
        this.#preloadNext();
        return;
      }
      // A local id belongs to this device alone: never ask a server to stream it.
      if (isLocalId(song.id)) {
        this.error = "That file is not available on this device";
        return;
      }
      const server = this.#server;
      if (!server) return;
      const options = this.#engine.streamOptions;
      const source = options ? await server.source(song.id, options) : await server.source(song.id);
      if (seq !== this.#presentationSeq) return;
      this.#loaded = true;
      this.waveSource = source.url;
      this.#engine.setSource(source.url);
      this.#startedPresentation = seq;
      this.#engine.setEqualizer?.(this.equalizer);
      this.#engine.play();
      this.#preloadNext();
    } catch (error) {
      if (seq !== this.#presentationSeq) return;
      this.error = error instanceof Error ? error.message : "This track could not be played";
    }
  }

  /**
   * Fetch the song the queue will ask for next, so the press is a swap and not a round trip.
   *
   * The gap this removes was the whole of the delay a cued song used to have: the element was
   * only given an address at the moment of the press, so the request, the TLS and the media
   * pipeline's start-up were all inside the silence. The bytes are ones the queue would have
   * fetched a few minutes later anyway; skipping past the song is the price of the warm copy.
   *
   * Every refusal here is silent: a warm copy is an optimisation, so a source that cannot be
   * resolved (or an engine with no second buffer) leaves playback exactly as it was.
   */
  #preloadNext(): void {
    const engine = this.#engine;
    if (!engine.preload || this.index < 0) return;
    /* One generation per request. A look-up that was aimed at the old "next song" can come
       back after a skip and would otherwise hand the standby the wrong address — and, worse
       now that the start reads that address back, play the wrong song from a warm buffer. */
    const seq = ++this.#preloadSeq;

    const following = this.index + 1;
    const nextIndex = following < this.#order.length
      ? following
      : this.repeat === "all" && this.#order.length ? 0 : -1;
    const song = nextIndex < 0
      ? undefined
      : this.queue[this.#order[nextIndex] ?? -1];
    // Nothing follows, or the queue repeats the song already playing: drop any stale copy.
    if (!song || song.id === this.track?.id) {
      engine.preload(null);
      this.#warm = null;
      return;
    }

    const coverId = song.coverArt || song.albumId;
    if (coverId && this.#coverSource) void this.#coverSource(coverId).catch(() => null);
    void (async () => {
      const local = this.#local ? await this.#local(song.id).catch(() => null) : null;
      if (seq !== this.#preloadSeq) return;
      if (local) {
        this.#warm = { id: song.id, url: local };
        engine.preload?.(local);
        return;
      }
      if (isLocalId(song.id)) {
        this.#warm = null;
        engine.preload?.(null);
        return;
      }
      const server = this.#server;
      if (!server) return;
      try {
        const options = engine.streamOptions;
        const url = (options ? await server.source(song.id, options) : await server.source(song.id)).url;
        if (seq !== this.#preloadSeq) return;
        this.#warm = { id: song.id, url };
        engine.preload?.(url);
      } catch {
        if (seq !== this.#preloadSeq) return;
        this.#warm = null;
        engine.preload?.(null);
      }
    })();
  }

  /**
   * Follow a queue-owning player to the item it moved to.
   *
   * State only: the player is already playing it. `#start` would issue a `playAt` and restart the
   * track the person is hearing.
   */
  #follow(index: number): void {
    const at = this.#order[index];
    const song = at === undefined ? undefined : this.queue[at];
    if (!song) return;
    this.index = index;
    this.#present(song);
    this.#startedPresentation = this.#presentationSeq;
  }

  /**
   * Hand a queue-owning player the order it should be playing.
   *
   * The contract, and the reason the queue edits above can call this mid-playback: the player
   * keeps the current item if it is still in the new order, and starts from the beginning
   * otherwise. `playAt` is the explicit "start this one".
   */
  #pushQueue(): void {
    this.#engine.setQueue?.(this.queue, this.#order, this.repeat);
    this.#persist();
    // The order just changed, so the song that follows is a different one: re-warm it.
    if (this.#loaded) this.#preloadNext();
  }

  /**
   * File the queue under the server that issued it.
   *
   * Every mutation already funnels through `#pushQueue`, so the saved copy cannot drift from the
   * live one; the playhead is written where it changes, in `#present`. An empty queue is written
   * as an empty queue — that is what a sign-out leaves behind, and it is what stops the next
   * session from resurrecting a queue the person cleared.
   */
  #persist(): void {
    if (!this.#origin) return;
    const payload = {
      server: this.#origin,
      queue: this.queue.map(songRecord),
      order: [...this.#order],
      index: this.index,
    };
    try {
      localStorage.setItem(QUEUE_KEY, JSON.stringify(payload));
    } catch {
      /* A private window refuses storage; the queue still works for this session. */
    }
  }
}
