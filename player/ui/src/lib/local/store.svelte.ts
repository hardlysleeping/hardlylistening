/* On-device library store: the page's half of the local catalogue.
 *
 * The files stay where they are; Rust owns every location, the SQLite catalogue and the
 * loopback listener. This store only remembers the display rows, asks the commands to add or
 * refresh, and reports per-row upload state. Commands are available only inside the Tauri shell,
 * so an older build or a browser preview leaves `available` false and draws no entry points.
 */

import type { InvokeLike, Song } from "../subsonic";
import {
  LOCAL_PREFIX,
  failureSentence,
  isLocalId,
  normaliseAddResult,
  normaliseImportResult,
  normaliseListing,
  normaliseStatus,
  uploadSummary,
  type LocalAddResult,
  type LocalImportResult,
  type LocalListing,
  type LocalSourceInfo,
  type LocalTrack,
} from "./types";

export { LOCAL_PREFIX, isLocalId };
export type {
  LocalAddResult,
  LocalImportResult,
  LocalListing,
  LocalSourceInfo,
  LocalStatus,
  LocalTrack,
  LocalTrackStatus,
} from "./types";

export type LocalUploadState = "uploading" | "done" | "error";

const NO_INVOKE = "The local library is unavailable in this build.";
const LOAD_FAILED = "The local library could not be read.";
const ACTION_FAILED = "That change could not be made.";
const UPLOAD_FAILED = "That file could not be uploaded.";

export class LocalLibraryStore {
  available = $state(false);
  platform = $state("");
  tracks = $state<LocalTrack[]>([]);
  sources = $state<LocalSourceInfo[]>([]);
  loading = $state(false);
  error = $state<string | null>(null);
  uploads = $state<Map<string, LocalUploadState>>(new Map());
  uploadNote = $state<Map<string, string>>(new Map());

  #invoke: InvokeLike | null = null;
  #generation = 0;

  /** Bind the shell's invoke, or null when there is no Tauri side. Resets the view. */
  attach(invoke: InvokeLike | null): void {
    this.#invoke = invoke;
    this.#generation++;
    this.available = false;
    this.platform = "";
    this.tracks = [];
    this.sources = [];
    this.loading = false;
    this.error = null;
    this.uploads = new Map();
    this.uploadNote = new Map();
  }

  /** Ask whether this build offers the local library at all. Quiet when it does not. */
  async status(): Promise<boolean> {
    const invoke = this.#invoke, generation = this.#generation;
    if (!invoke) {
      this.available = false;
      this.platform = "";
      return false;
    }
    try {
      const raw = await invoke("local_status");
      if (generation !== this.#generation) return this.available;
      const next = normaliseStatus(raw);
      this.available = next.available;
      this.platform = next.platform;
      return this.available;
    } catch {
      if (generation === this.#generation) {
        this.available = false;
        this.platform = "";
      }
      return false;
    }
  }

  get ready(): boolean {
    return this.#invoke !== null && this.available;
  }

  get bytes(): number {
    return this.tracks.reduce((sum, track) => sum + track.bytes, 0);
  }

  /** First load: capability, then the catalogue listing. */
  async open(): Promise<void> {
    const ok = await this.status();
    if (!ok) {
      this.tracks = [];
      this.sources = [];
      return;
    }
    await this.#load("local_list", LOAD_FAILED);
  }

  /** Rescan every source and replace the listing. */
  async refresh(): Promise<void> {
    if (!this.#invoke || !this.available) return;
    await this.#load("local_refresh", LOAD_FAILED);
  }

  async #load(command: string, fallback: string): Promise<void> {
    const invoke = this.#invoke, generation = this.#generation;
    if (!invoke) return;
    this.loading = true;
    try {
      const raw = await invoke(command);
      if (generation !== this.#generation) return;
      this.#apply(normaliseListing(raw));
      this.error = null;
    } catch (error) {
      if (generation === this.#generation) this.error = failureSentence(error, fallback);
    } finally {
      if (generation === this.#generation) this.loading = false;
    }
  }

  #apply(listing: LocalListing): void {
    this.tracks = listing.tracks;
    this.sources = listing.sources;
  }

  async addFiles(): Promise<LocalAddResult> {
    return this.#add("local_add_files");
  }

  async addFolder(): Promise<LocalAddResult> {
    return this.#add("local_add_folder");
  }

  async #add(command: string): Promise<LocalAddResult> {
    const invoke = this.#invoke, generation = this.#generation;
    const empty: LocalAddResult = { cancelled: false, added: 0, skipped: 0, errors: [] };
    if (!invoke || !this.available) return { ...empty, errors: [NO_INVOKE] };
    try {
      const raw = await invoke(command);
      if (generation !== this.#generation) return empty;
      const result = normaliseAddResult(raw);
      this.error = null;
      if (!result.cancelled && result.added > 0) await this.refresh();
      return result;
    } catch (error) {
      const sentence = failureSentence(error, ACTION_FAILED);
      if (generation === this.#generation) this.error = sentence;
      return { ...empty, errors: [sentence] };
    }
  }

  async remove(trackId: string): Promise<boolean> {
    return this.#remove("local_remove", { trackId });
  }

  async removeSource(sourceId: string): Promise<boolean> {
    return this.#remove("local_remove_source", { sourceId });
  }

  async #remove(command: string, args: Record<string, unknown>): Promise<boolean> {
    const invoke = this.#invoke, generation = this.#generation;
    if (!invoke || !this.available) return false;
    this.loading = true;
    try {
      const raw = await invoke(command, args);
      if (generation !== this.#generation) return false;
      this.#apply(normaliseListing(raw));
      this.error = null;
      return true;
    } catch (error) {
      if (generation === this.#generation) this.error = failureSentence(error, ACTION_FAILED);
      return false;
    } finally {
      if (generation === this.#generation) this.loading = false;
    }
  }

  /** The loopback address for a local track, or null when it is missing or unreadable. */
  async sourceFor(trackId: string): Promise<string | null> {
    const invoke = this.#invoke;
    if (!invoke || !isLocalId(trackId)) return null;
    try {
      const raw = await invoke("local_source", { trackId });
      return typeof raw === "string" && raw ? raw : null;
    } catch {
      return null;
    }
  }

  /** The cached cover for a local track as a data URL, or null when there is none. */
  async coverFor(trackId: string): Promise<string | null> {
    const invoke = this.#invoke;
    if (!invoke || !isLocalId(trackId)) return null;
    try {
      const raw = await invoke("local_cover", { trackId });
      return typeof raw === "string" && raw ? raw : null;
    } catch {
      return null;
    }
  }

  /** Upload one local track's original file to the connected account. */
  async upload(accountId: string, trackId: string): Promise<LocalImportResult | null> {
    const invoke = this.#invoke, generation = this.#generation;
    if (!invoke || !accountId || !isLocalId(trackId)) return null;
    if (this.uploads.get(trackId) === "uploading") return null;
    this.#setUpload(trackId, "uploading", "");
    try {
      const raw = await invoke("local_upload", { accountId, trackId });
      if (generation !== this.#generation) return null;
      const result = normaliseImportResult(raw);
      if (!result) {
        const sentence = "The server did not return an import result.";
        this.#setUpload(trackId, "error", sentence);
        return null;
      }
      this.#setUpload(trackId, result.failed > 0 ? "error" : "done", uploadSummary(result));
      return result;
    } catch (error) {
      if (generation !== this.#generation) return null;
      this.#setUpload(trackId, "error", failureSentence(error, UPLOAD_FAILED));
      return null;
    }
  }

  #setUpload(trackId: string, state: LocalUploadState, note: string): void {
    this.uploads = new Map(this.uploads).set(trackId, state);
    if (note) this.uploadNote = new Map(this.uploadNote).set(trackId, note);
    else {
      const next = new Map(this.uploadNote);
      next.delete(trackId);
      this.uploadNote = next;
    }
  }

  /** A local track as the queue and player present it. No path field is ever filled. */
  toSong(track: LocalTrack): Song {
    const song: Song = {
      id: track.id,
      title: track.title || "Untitled",
      album: track.album,
      artist: track.artist,
      duration: Math.round(Math.max(0, track.durationMs) / 1000),
      suffix: track.suffix,
      size: track.bytes,
    };
    if (track.trackNumber !== null) song.track = track.trackNumber;
    if (track.albumArtist) song.albumArtist = track.albumArtist;
    if (track.discNumber !== null) song.discNumber = track.discNumber;
    if (track.year !== null) song.year = track.year;
    if (track.hasCover) song.coverArt = track.id;
    return song;
  }
}

