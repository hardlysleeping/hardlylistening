/* Home-screen widget settings: what the widget shows, the songs pinned to it, and the playlists
 * it can shuffle.
 *
 * Rust owns the rules and the published snapshot (`src-tauri/src/widgets.rs`). This store is the
 * page's half: it remembers the choice per account on this device, validates the same shapes Rust
 * accepts, and hands the whole configuration over with `widget_configure` whenever it changes.
 * Nothing here plays music or talks to a server; the widget's buttons go straight to Rust.
 */

import type { Playlist, Song } from "../subsonic";

export type WidgetContent = "queue" | "pinned" | "playlists";

/** One song as the widget reads it: display metadata only, never an address or path. */
export interface WidgetSong {
  id: string;
  title: string;
  artist: string;
  album: string;
  albumArtist: string;
  duration: number | null;
  artwork: string | null;
}

/** A chosen playlist with the songs its shuffle button plays. */
export interface WidgetPlaylist {
  id: string;
  name: string;
  songs: WidgetSong[];
}

export interface WidgetConfig {
  content: WidgetContent;
  pinned: WidgetSong[];
  playlists: WidgetPlaylist[];
}

/** Limits mirrored from `widgets.rs`; the page refuses the same overflow before asking Rust. */
export const MAX_WIDGET_PINNED = 16;
export const MAX_WIDGET_PLAYLISTS = 12;
export const MAX_WIDGET_PLAYLIST_SONGS = 200;
const MAX_TEXT = 200;
const MAX_ARTWORK = 8192;
const STORAGE_PREFIX = "hl.widgets.";

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

function defaultConfig(): WidgetConfig {
  return { content: "queue", pinned: [], playlists: [] };
}

/** The same song-id rule Rust applies: an opaque id, never an address, path, or traversal. */
export function validWidgetSongId(id: string): boolean {
  if (!id || id.length > 128) return false;
  if (id.startsWith("ll:")) {
    const rest = id.slice(3);
    return rest.length > 0 && /^[A-Za-z0-9_:-]+$/.test(rest);
  }
  if (id.includes(":")) return false;
  return /^[A-Za-z0-9._-]+$/.test(id) && id !== "." && id !== ".." && !id.includes("..");
}

function cleanText(value: unknown): string {
  if (typeof value !== "string") return "";
  return [...value.trim()].slice(0, MAX_TEXT).join("");
}

function cleanDuration(value: unknown): { ok: true; value: number | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return { ok: true, value };
  }
  return { ok: false };
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

function cleanArtwork(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || utf8Length(trimmed) > MAX_ARTWORK) return null;
  return trimmed;
}

function sanitizeSong(raw: unknown): WidgetSong | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  if (typeof entry.id !== "string") return null;
  const id = entry.id.trim();
  if (!validWidgetSongId(id)) return null;
  const duration = cleanDuration(entry.duration);
  if (!duration.ok) return null;
  return {
    id,
    title: cleanText(entry.title) || id,
    artist: cleanText(entry.artist),
    album: cleanText(entry.album),
    albumArtist: cleanText(entry.albumArtist),
    duration: duration.value,
    artwork: cleanArtwork(entry.artwork),
  };
}

function widgetSongFrom(song: Song): WidgetSong | null {
  const id = typeof song.id === "string" ? song.id.trim() : "";
  if (!validWidgetSongId(id)) return null;
  const duration = cleanDuration(song.duration);
  return {
    id,
    title: cleanText(song.title) || id,
    artist: cleanText(song.artist),
    album: cleanText(song.album),
    albumArtist: cleanText(song.albumArtist),
    duration: duration.ok ? duration.value : null,
    artwork: cleanArtwork(song.coverArt),
  };
}

function widgetSongsFrom(songs: unknown): WidgetSong[] {
  if (!Array.isArray(songs)) return [];
  const result: WidgetSong[] = [];
  for (const raw of songs) {
    const song = sanitizeSong(raw);
    if (!song || result.some((known) => known.id === song.id)) continue;
    if (result.length >= MAX_WIDGET_PLAYLIST_SONGS) break;
    result.push(song);
  }
  return result;
}

function sanitizePlaylist(raw: unknown): WidgetPlaylist | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  if (typeof entry.id !== "string") return null;
  const id = entry.id.trim();
  if (!validWidgetSongId(id)) return null;
  const name = cleanText(entry.name);
  if (!name) return null;
  const songs = widgetSongsFrom(entry.songs);
  if (!songs.length) return null;
  return { id, name, songs };
}

function sanitizeConfig(raw: unknown): WidgetConfig {
  if (!raw || typeof raw !== "object") return defaultConfig();
  const value = raw as Record<string, unknown>;
  const content: WidgetContent =
    value.content === "pinned" || value.content === "playlists" ? value.content : "queue";
  const pinned: WidgetSong[] = [];
  if (Array.isArray(value.pinned)) {
    for (const rawSong of value.pinned) {
      const song = sanitizeSong(rawSong);
      if (!song || pinned.some((known) => known.id === song.id)) continue;
      if (pinned.length >= MAX_WIDGET_PINNED) break;
      pinned.push(song);
    }
  }
  const playlists: WidgetPlaylist[] = [];
  if (Array.isArray(value.playlists)) {
    for (const rawPlaylist of value.playlists) {
      const playlist = sanitizePlaylist(rawPlaylist);
      if (!playlist || playlists.some((known) => known.id === playlist.id)) continue;
      if (playlists.length >= MAX_WIDGET_PLAYLISTS) break;
      playlists.push(playlist);
    }
  }
  return { content, pinned, playlists };
}

export class WidgetStore {
  content = $state<WidgetContent>("queue");
  pinned = $state<WidgetSong[]>([]);
  playlists = $state<WidgetPlaylist[]>([]);
  error = $state<string | null>(null);

  #invoke: Invoke | null = null;
  #attached = $state(false);
  #accountId = "";
  #generation = 0;
  #queue: Promise<void> = Promise.resolve();

  /** True while bound to a signed-in account on a native build that has the widget command. */
  get ready(): boolean {
    return this.#attached;
  }

  /** The account this store is bound to, or empty when detached. */
  get accountId(): string {
    return this.#accountId;
  }

  /** Bind to a signed-in account and publish what this device remembers for it. */
  attach(invoke: Invoke, accountId: string): void {
    if (this.#accountId !== accountId) {
      this.#generation++;
      this.#accountId = accountId;
      this.#load(accountId);
    }
    this.#invoke = invoke;
    this.#attached = true;
    this.error = null;
    this.#publish();
  }

  /** Let go on sign-out, standalone mode or an account switch. The widget returns to its default. */
  detach(): void {
    const invoke = this.#invoke;
    this.#generation++;
    this.#invoke = null;
    this.#attached = false;
    this.#accountId = "";
    this.content = "queue";
    this.pinned = [];
    this.playlists = [];
    this.error = null;
    if (invoke) this.#enqueue(invoke, defaultConfig(), true);
  }

  setContent(next: WidgetContent): boolean {
    if (!this.#attached) return false;
    if (next !== "queue" && next !== "pinned" && next !== "playlists") return false;
    if (this.content === next) return true;
    this.content = next;
    this.error = null;
    this.#commit();
    return true;
  }

  isPinned(songId: string): boolean {
    return this.pinned.some((song) => song.id === songId);
  }

  pin(song: Song): boolean {
    if (!this.#attached) return false;
    const entry = widgetSongFrom(song);
    if (!entry) {
      this.error = "That song cannot be pinned to a widget";
      return false;
    }
    if (this.isPinned(entry.id)) {
      this.error = null;
      return true;
    }
    if (this.pinned.length >= MAX_WIDGET_PINNED) {
      this.error = `A widget can pin at most ${MAX_WIDGET_PINNED} songs`;
      return false;
    }
    this.pinned = [...this.pinned, entry];
    this.error = null;
    this.#commit();
    return true;
  }

  unpin(songId: string): boolean {
    if (!this.#attached) return false;
    const next = this.pinned.filter((song) => song.id !== songId);
    if (next.length === this.pinned.length) return false;
    this.pinned = next;
    this.error = null;
    this.#commit();
    return true;
  }

  isPlaylistChosen(id: string): boolean {
    return this.playlists.some((playlist) => playlist.id === id);
  }

  /** Choose a playlist for the widget. Its songs must already be loaded on `playlist.entry`. */
  addPlaylist(playlist: Playlist): boolean {
    if (!this.#attached) return false;
    const id = typeof playlist.id === "string" ? playlist.id.trim() : "";
    if (!validWidgetSongId(id)) {
      this.error = "That playlist cannot be used on a widget";
      return false;
    }
    const existing = this.playlists.some((known) => known.id === id);
    if (!existing && this.playlists.length >= MAX_WIDGET_PLAYLISTS) {
      this.error = `A widget offers at most ${MAX_WIDGET_PLAYLISTS} playlists`;
      return false;
    }
    const name = cleanText(playlist.name);
    if (!name) {
      this.error = "A widget playlist needs a name";
      return false;
    }
    const songs: WidgetSong[] = [];
    for (const song of playlist.entry ?? []) {
      const entry = widgetSongFrom(song);
      if (!entry || songs.some((known) => known.id === entry.id)) continue;
      if (songs.length >= MAX_WIDGET_PLAYLIST_SONGS) break;
      songs.push(entry);
    }
    if (!songs.length) {
      this.error = "That playlist has no songs to shuffle";
      return false;
    }
    const chosen: WidgetPlaylist = { id, name, songs };
    this.playlists = existing
      ? this.playlists.map((entry) => (entry.id === id ? chosen : entry))
      : [...this.playlists, chosen];
    this.error = null;
    this.#commit();
    return true;
  }

  removePlaylist(id: string): boolean {
    if (!this.#attached) return false;
    const next = this.playlists.filter((playlist) => playlist.id !== id);
    if (next.length === this.playlists.length) return false;
    this.playlists = next;
    this.error = null;
    this.#commit();
    return true;
  }

  #config(): WidgetConfig {
    return {
      content: this.content,
      pinned: this.pinned.map((song) => ({ ...song })),
      playlists: this.playlists.map((playlist) => ({
        id: playlist.id,
        name: playlist.name,
        songs: playlist.songs.map((song) => ({ ...song })),
      })),
    };
  }

  #load(accountId: string): void {
    let raw: unknown = null;
    try {
      if (typeof localStorage !== "undefined") {
        const saved = localStorage.getItem(`${STORAGE_PREFIX}${accountId}`);
        if (saved) raw = JSON.parse(saved);
      }
    } catch {
      raw = null;
    }
    const config = sanitizeConfig(raw);
    this.content = config.content;
    this.pinned = config.pinned;
    this.playlists = config.playlists;
  }

  #save(): void {
    if (!this.#accountId) return;
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(`${STORAGE_PREFIX}${this.#accountId}`, JSON.stringify(this.#config()));
      }
    } catch {
      // Storage unavailable or full: the widget itself still gets the configuration.
    }
  }

  #commit(): void {
    this.#save();
    this.#publish();
  }

  #publish(): void {
    if (!this.#invoke || !this.#attached) return;
    this.#enqueue(this.#invoke, this.#config(), false);
  }

  #enqueue(invoke: Invoke, config: WidgetConfig, reset: boolean): void {
    const generation = this.#generation;
    this.#queue = this.#queue.then(async () => {
      try {
        await invoke("widget_configure", { config });
      } catch (error) {
        if (!reset && generation === this.#generation && this.#attached) {
          this.error = error instanceof Error ? error.message : "The widget settings did not save";
        }
      }
    });
  }
}
