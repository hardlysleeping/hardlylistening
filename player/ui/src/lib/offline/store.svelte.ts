/* What this device keeps, and the address it plays it from.
 *
 * The shell downloads through Rust (`downloads.rs`), which holds the account's address and
 * credential — the page only ever names a song. This store is the page's view of that index:
 * which songs are here, whether a download is running, and the `asset://` URL an `<audio>`
 * element needs. In a browser build there is no shell, so `available` is false and every call
 * is a no-op — the player still streams, it just cannot keep anything.
 */

import type { Song } from "../subsonic";

/** The `invoke` the shell exposes on `window.__TAURI__.core`; null in a browser. */
export type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
type Convert = (path: string) => string;

export interface KeptSong {
  id: string;
  path: string;
  bytes: number;
  title: string;
  artist?: string;
  album?: string;
  duration?: number;
}

export type DownloadState = "queued" | "downloading" | "error";

/** Tauri's asset URL for a file path, when the shell provides one. */
function convert(): Convert | null {
  const core = (globalThis as { __TAURI__?: { core?: { convertFileSrc?: Convert } } }).__TAURI__?.core;
  return typeof core?.convertFileSrc === "function" ? core.convertFileSrc.bind(core) : null;
}

export class Offline {
  /** Kept songs, by song id. */
  kept = $state<Record<string, KeptSong>>({});
  /** In-flight or refused downloads, by song id, so a row can show its own state. */
  busy = $state<Record<string, DownloadState>>({});
  /** True when this build can keep files at all (the Tauri shell). */
  available = $state(false);
  /** The last refusal, for the row that asked. */
  error = $state<string | null>(null);

  #invoke: Invoke | null = null;
  #account = "";
  #asset: Convert | null = null;
  #generation = 0;

  /** Bind the shell and the connected account. Safe to call twice. */
  async attach(invoke: Invoke | null, accountId: string): Promise<void> {
    const generation = ++this.#generation;
    this.kept = {};
    this.busy = {};
    this.error = null;
    this.available = false;
    this.#invoke = invoke;
    this.#account = accountId;
    this.#asset = convert();
    if (!invoke || !this.#asset || !accountId) return;
    try {
      if ((await invoke("offline_available")) !== true) return;
      const rows = (await invoke("offline_list", { accountId })) as KeptSong[];
      if (generation !== this.#generation) return;
      this.kept = Object.fromEntries(rows.map((row) => [row.id, row]));
      this.available = true;
    } catch (error) {
      if (generation === this.#generation) this.error = String((error as { message?: string })?.message ?? error);
    }
  }

  get songs(): Song[] {
    return Object.values(this.kept).map(({ id, title, artist, album, duration }) => ({ id, title, artist, album, duration }));
  }

  #entry(id: string): KeptSong | undefined {
    return Object.prototype.hasOwnProperty.call(this.kept, id) ? this.kept[id] : undefined;
  }

  /** Total bytes on this device. */
  get bytes(): number {
    return Object.values(this.kept).reduce((total, row) => total + row.bytes, 0);
  }

  has(id: string): boolean {
    return Boolean(this.#entry(id));
  }

  stateOf(id: string): DownloadState | null {
    return Object.prototype.hasOwnProperty.call(this.busy, id) ? this.busy[id]! : null;
  }

  /** The URL to hand `<audio>` for a kept song, or null when it is not here. */
  url(id: string): string | null {
    const row = this.#entry(id);
    if (!row) return null;
    if (!this.#asset) return null;
    return this.#asset(row.path);
  }

  /**
   * Keep one song. Resolves to true when it is on disk afterwards. A refusal is stored in
   * `error` and the song's state, so the row can say why rather than nothing happening.
   */
  async keep(song: Song): Promise<boolean> {
    if (!this.available || !this.#invoke) return false;
    if (this.has(song.id)) return true;
    if (this.stateOf(song.id) === "downloading") return false;
    const generation = this.#generation;
    this.busy = { ...this.busy, [song.id]: "downloading" };
    this.error = null;
    try {
      const entry = (await this.#invoke("offline_download", {
        accountId: this.#account,
        songId: song.id,
        artist: song.artist ?? "",
        title: song.title,
        album: song.album ?? "",
        duration: song.duration ?? null,
      })) as KeptSong;
      if (generation !== this.#generation) return false;
      this.kept = { ...this.kept, [song.id]: entry };
      const { [song.id]: _done, ...rest } = this.busy;
      this.busy = rest;
      return true;
    } catch (error) {
      if (generation !== this.#generation) return false;
      this.error = String((error as { message?: string })?.message ?? error);
      this.busy = { ...this.busy, [song.id]: "error" };
      return false;
    }
  }

  async forget(id: string): Promise<void> {
    if (!this.available || !this.#invoke) return;
    try {
      const generation = this.#generation;
      await this.#invoke("offline_delete", { accountId: this.#account, songId: id });
      if (generation !== this.#generation) return;
      const { [id]: _gone, ...rest } = this.kept;
      this.kept = rest;
    } catch (error) {
      this.error = String(error);
    }
  }

  async clear(): Promise<number> {
    if (!this.available || !this.#invoke) return 0;
    try {
      const generation = this.#generation;
      const freed = (await this.#invoke("offline_clear", { accountId: this.#account })) as number;
      if (generation !== this.#generation) return freed;
      this.kept = {};
      return freed;
    } catch (error) {
      this.error = String(error);
      return 0;
    }
  }
}
