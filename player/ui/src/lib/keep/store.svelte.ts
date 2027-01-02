/* Kept copies: songs this device holds so a bad connection cannot stop the music.
 *
 * The rule this store exists to keep: **a kept song plays from this device first.** The bytes
 * live in the app's own folder (Rust, `keep.rs`) and are served to the `<audio>` element from a
 * loopback address, so the page never learns a path and the CSP needs nothing new.
 *
 * Everything here is a wrapper: the folder, the index and the byte arithmetic are Rust's, and
 * this file only remembers what the page is allowed to know — which songs are held, how far a
 * fetch has got, and whether the copy on disk is the one to play.
 */

import type { Song } from "../subsonic";

/** One song this device holds, as the index describes it. */
export interface KeptSong {
  id: string;
  title: string;
  artist: string;
  album: string;
  coverArt?: string;
  suffix: string;
  bytes: number;
  keptAt: number;
}

/** Where kept songs live, in words only. The page never learns a filesystem path. */
export interface StorageDescriptor {
  mode: "app" | "folder";
  /** "Inside the app" or the chosen folder's display name. */
  label: string;
  /** False when a remembered folder can no longer be opened. */
  connected: boolean;
  /** True only where the system folder picker exists (iPhone). */
  canChoose: boolean;
  /** A sentence to show when `connected` is false. */
  reason: string;
}

export const APP_STORAGE: StorageDescriptor = {
  mode: "app",
  label: "Inside the app",
  connected: true,
  canChoose: false,
  reason: "",
};

export type DeleteKind = "one" | "selected" | "all";

const AUTO_KEEP_PREFIX = "hl.player.keep.auto.v1.";

function loadAutoKeep(accountId: string): boolean {
  try {
    if (typeof localStorage === "undefined" || !accountId) return false;
    return localStorage.getItem(`${AUTO_KEEP_PREFIX}${accountId}`) === "true";
  } catch {
    return false;
  }
}

/** The question in front of a delete, captured when it is asked. */
export interface DeleteRequest {
  kind: DeleteKind;
  ids: string[];
  mode: StorageDescriptor["mode"];
  label: string;
  message: string;
  confirmLabel: "Delete" | "Remove";
}

/** The sentence a delete confirmation shows for a count and a storage location. */
export function deleteMessage(
  count: number,
  storage: Pick<StorageDescriptor, "mode" | "label">,
): string {
  const songs = count === 1 ? "1 downloaded song" : `${count} downloaded songs`;
  if (storage.mode === "folder") {
    const files = count === 1 ? "file" : "files";
    return `Delete ${songs} from 「${storage.label}」? This removes the ${files} from Files.`;
  }
  return `Remove ${songs} from this device?`;
}

/** "Inside the app", or the folder's name — the location Settings and the Downloads header name. */
export function storageLocation(storage: Pick<StorageDescriptor, "mode" | "label">): string {
  return storage.mode === "folder" ? `In “${storage.label}”` : "Inside the app";
}

/** One line about what happens to these songs if the app goes away. */
export function storageNote(storage: Pick<StorageDescriptor, "mode">): string {
  return storage.mode === "folder"
    ? "Files and iCloud Drive keep these files"
    : "Deleting the app deletes these songs";
}

function normalizeStorage(raw: unknown): StorageDescriptor | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (value.mode !== "app" && value.mode !== "folder") return null;
  return {
    mode: value.mode,
    label: typeof value.label === "string" && value.label
      ? value.label
      : value.mode === "folder" ? "Folder" : APP_STORAGE.label,
    connected: value.connected !== false,
    canChoose: value.canChoose === true,
    reason: typeof value.reason === "string" ? value.reason : "",
  };
}

/** How far one fetch has got. `total` is absent when the server did not say. */
export interface KeepProgress {
  received: number;
  total: number | null;
}

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

type Listen = (event: string, handler: (payload: unknown) => void) => Promise<unknown>;

/** The event Rust sends while a song is being fetched. One name, both sides. */
export const KEEP_EVENT = "hl:keep";

/** The event Rust sends while kept songs move into a newly chosen folder. */
export const KEEP_STORAGE_EVENT = "hl:keep-storage";

/** How many kept songs have reached the chosen folder, as Rust reports each copy. */
export interface StorageMoveProgress {
  done: number;
  total: number;
}

/** The line shown above the progress bar while a folder is chosen and songs move into it. */
export function storageMoveLabel(
  move: StorageMoveProgress | null,
  from: StorageDescriptor["mode"] | "",
): string {
  if (!move) {
    return from === "app"
      ? "Choosing a folder — kept songs in the app will move into it."
      : "Choosing a folder — kept songs will use the folder you pick.";
  }
  const verb = from === "app"
    ? "Moving kept songs from the app into the folder"
    : "Moving kept songs to the chosen folder";
  return move.total > 0 ? `${verb}… ${move.done} of ${move.total}` : `${verb}…`;
}

export class KeepStore {
  rows = $state<KeptSong[]>([]);
  /** Fetches in flight, by song id. A key present means "being kept right now". */
  progress = $state<Record<string, KeepProgress>>({});
  error = $state<string | null>(null);
  /** Where kept songs live, as far as the page is allowed to know. */
  storage = $state<StorageDescriptor>({ ...APP_STORAGE });
  /** True while the where-to-save question for the first keep is open. */
  storagePrompt = $state(false);
  /** True while the system folder picker is up or kept songs are being moved. */
  storageBusy = $state(false);
  storageError = $state<string | null>(null);
  /** Latest move count from Rust while storageBusy is true, or null before the first report. */
  storageMove = $state<StorageMoveProgress | null>(null);
  /** Which storage the move starts from; empty when nothing is moving. */
  storageMovingFrom = $state<StorageDescriptor["mode"] | "">("");
  /** True when the last keep was abandoned at the where-to-save question. */
  promptCancelled = $state(false);
  /** The delete confirmation being asked, or null. */
  pendingDelete = $state<DeleteRequest | null>(null);
  /** Account-bound choice: keep newly starred songs while this device is attached. */
  autoKeep = $state(false);

  #invoke: Invoke | null = null;
  #attached = $state(false);
  #accountId = "";
  #subscribed = false;
  #generation = 0;
  #storageGeneration = 0;
  #queue: Promise<void> = Promise.resolve();
  #pending = new Map<string, Promise<boolean>>();
  #appChoiceForSession = $state(false);
  #choiceWaiters: Array<(proceed: boolean) => void> = [];

  /** Bind to a signed-in account. Only the transport's `invoke` and the account id are needed. */
  attach(invoke: Invoke, accountId: string): void {
    if (this.#accountId !== accountId) {
      this.#generation++;
      this.#storageGeneration++;
      this.#pending.clear();
      this.rows = [];
      this.progress = {};
      this.storage = { ...APP_STORAGE };
      this.pendingDelete = null;
      this.storageError = null;
      this.storageBusy = false;
      this.storageMove = null;
      this.storageMovingFrom = "";
      this.promptCancelled = false;
      this.#appChoiceForSession = false;
      this.autoKeep = loadAutoKeep(accountId);
      this.#settleChoice(false);
    }
    this.#invoke = invoke;
    this.#attached = true;
    this.#accountId = accountId;
    this.#listen();
    void this.refresh();
    void this.refreshStorage();
  }

  detach(): void {
    this.#generation++;
    this.#storageGeneration++;
    this.#pending.clear();
    this.#settleChoice(false);
    this.#invoke = null;
    this.#attached = false;
    this.#accountId = "";
    this.rows = [];
    this.progress = {};
    this.storage = { ...APP_STORAGE };
    this.pendingDelete = null;
    this.storageBusy = false;
    this.storageError = null;
    this.storageMove = null;
    this.storageMovingFrom = "";
    this.promptCancelled = false;
    this.#appChoiceForSession = false;
    this.autoKeep = false;
  }

  get ready(): boolean {
    return this.#attached;
  }

  get bytes(): number {
    return this.rows.reduce((sum, row) => sum + row.bytes, 0);
  }

  has(id: string): boolean {
    return this.rows.some((row) => row.id === id);
  }

  /** True while this song is being fetched, so the row can say so instead of offering it twice. */
  keeping(id: string): boolean {
    return this.progress[id] !== undefined;
  }

  /** True on iPhone while saves still land inside the app and nobody has chosen yet this session. */
  get needsFirstKeepChoice(): boolean {
    return this.storage.canChoose && this.storage.mode === "app" && !this.#appChoiceForSession;
  }

  /** Read the storage descriptor. Quiet on older shells: the picker simply does not exist. */
  async refreshStorage(): Promise<void> {
    const invoke = this.#invoke, generation = this.#storageGeneration;
    if (!invoke) return;
    try {
      const raw = await invoke("keep_storage_get");
      if (generation !== this.#storageGeneration) return;
      const next = normalizeStorage(raw);
      if (next) this.storage = next;
      this.storageError = null;
    } catch {
      // Older shell, or a read that failed: keep whatever we knew (app storage by default).
    }
  }

  /**
   * Put the system folder picker up and switch storage if a folder was chosen.
   *
   * Resolves true only when the descriptor actually changed. Cancelling or a picker failure
   * leaves the previous descriptor in place; a failure is reported in `storageError`.
   */
  async chooseStorage(): Promise<boolean> {
    const invoke = this.#invoke, generation = this.#storageGeneration;
    if (!invoke || !this.storage.canChoose || this.storageBusy) return false;
    const previous = this.storage;
    this.storageBusy = true;
    this.storageMove = null;
    this.storageMovingFrom = previous.mode;
    this.storageError = null;
    try {
      const raw = await invoke("keep_storage_choose");
      if (generation !== this.#storageGeneration) return false;
      const next = normalizeStorage(raw);
      if (!next) return false;
      const changed = next.mode !== previous.mode || next.label !== previous.label
        || next.connected !== previous.connected || next.canChoose !== previous.canChoose
        || next.reason !== previous.reason;
      if (!changed) {
        this.storage = next;
        return false;
      }
      this.storage = next;
      this.pendingDelete = null;
      void this.refresh();
      return true;
    } catch (error) {
      if (generation === this.#storageGeneration)
        this.storageError = error instanceof Error ? error.message : "The folder could not be chosen.";
      return false;
    } finally {
      if (generation === this.#storageGeneration) {
        this.storageBusy = false;
        this.storageMove = null;
        this.storageMovingFrom = "";
      }
    }
  }

  /** Answer the first-keep question with "keep inside the app for now" and let the keep run. */
  keepInsideAppForNow(): void {
    this.#appChoiceForSession = true;
    this.storagePrompt = false;
    this.promptCancelled = false;
    this.#settleChoice(true);
  }

  /** Answer the first-keep question by picking a folder. True when the keep may proceed. */
  async chooseForFirstKeep(): Promise<boolean> {
    const changed = await this.chooseStorage();
    if (!changed) return false; // Cancelled or failed: the question stays open so they can decide.
    this.storagePrompt = false;
    this.promptCancelled = false;
    this.#appChoiceForSession = true;
    this.#settleChoice(true);
    return true;
  }

  /** Dismiss the first-keep question without choosing. The pending keep stops and asks next time. */
  cancelStoragePrompt(): void {
    if (!this.storagePrompt) return;
    this.storagePrompt = false;
    this.promptCancelled = true;
    this.#settleChoice(false);
  }

  #settleChoice(proceed: boolean): void {
    const waiters = this.#choiceWaiters;
    this.#choiceWaiters = [];
    for (const resolve of waiters) resolve(proceed);
  }

  #resolveFirstKeepChoice(): Promise<boolean> | null {
    if (!this.needsFirstKeepChoice) return null;
    this.storagePrompt = true;
    this.promptCancelled = false;
    return new Promise<boolean>((resolve) => this.#choiceWaiters.push(resolve));
  }

  /** Open the delete question for one, selected, or every kept song. Nothing is removed yet. */
  requestDelete(kind: DeleteKind, ids: readonly string[]): void {
    const wanted = new Set(ids);
    const rows = kind === "all" ? this.rows : this.rows.filter((row) => wanted.has(row.id));
    if (!rows.length) {
      this.pendingDelete = null;
      return;
    }
    const storage = { mode: this.storage.mode, label: this.storage.label };
    this.pendingDelete = {
      kind,
      ids: rows.map((row) => row.id),
      mode: storage.mode,
      label: storage.label,
      message: deleteMessage(rows.length, storage),
      confirmLabel: storage.mode === "folder" ? "Delete" : "Remove",
    };
  }

  cancelDelete(): void {
    this.pendingDelete = null;
  }

  /** Carry out the delete that was asked. Resolves the rows that were removed. */
  async confirmDelete(): Promise<KeptSong[]> {
    const request = this.pendingDelete;
    const invoke = this.#invoke;
    if (!request || !invoke) return [];
    const generation = this.#generation;
    this.pendingDelete = null;
    if (request.kind === "all") {
      const removed = [...this.rows];
      if (!removed.length) return [];
      try {
        await invoke("keep_clear");
        if (generation !== this.#generation) return [];
        const gone = new Set(removed.map((row) => row.id));
        this.rows = this.rows.filter((row) => !gone.has(row.id));
        this.error = null;
        return removed;
      } catch (error) {
        if (generation === this.#generation)
          this.error = error instanceof Error ? error.message : "The kept songs could not be removed";
        return [];
      }
    }
    const removed: KeptSong[] = [];
    for (const id of request.ids) {
      const row = this.rows.find((entry) => entry.id === id);
      if (!row) continue;
      try {
        await invoke("keep_remove", { songId: id });
        if (generation !== this.#generation) return removed;
        this.rows = this.rows.filter((entry) => entry.id !== id);
        removed.push(row);
        this.error = null;
      } catch (error) {
        if (generation === this.#generation)
          this.error = error instanceof Error ? error.message : "That song could not be removed";
        break;
      }
    }
    return removed;
  }

  /** Re-read the folder's index. Cheap: one file, no network. */
  async refresh(): Promise<void> {
    const invoke = this.#invoke, generation = this.#generation;
    if (!invoke) return;
    try {
      const rows = await invoke("keep_list");
      if (generation !== this.#generation) return;
      this.rows = Array.isArray(rows) ? (rows as KeptSong[]) : [];
      this.error = null;
    } catch (error) {
      // A build without the keep commands (an older shell) says so once, quietly: the app
      // still plays from the server, which is what it did before this existed.
      this.error = error instanceof Error ? error.message : "This device cannot keep songs";
    }
  }

  /**
   * Keep one song. Resolves true when the copy is on disk.
   *
   * The song's own fields travel with the request so the folder can be read without the
   * server: a phone in a tunnel has no catalogue, and a list of ids would be a list of numbers.
   */
  keep(song: Song): Promise<boolean> {
    const invoke = this.#invoke, accountId = this.#accountId, generation = this.#generation;
    if (!invoke || !song.id) return Promise.resolve(false);
    if (this.has(song.id)) return Promise.resolve(true);
    const pending = this.#pending.get(song.id);
    if (pending) return pending;
    this.progress = { ...this.progress, [song.id]: { received: 0, total: null } };
    // All single-song and collection downloads share one writer, including their
    // index refresh. Two collections must not race each other's index.json writes.
    const request = this.#queue.then(async () => {
      if (generation !== this.#generation) return false;
      try {
        const choice = this.#resolveFirstKeepChoice();
        if (choice) {
          if (!(await choice)) return false;
          if (generation !== this.#generation) return false;
        }
        this.error = null;
        await invoke("keep_add", { accountId, song: {
          id: song.id, title: song.title ?? "", artist: song.artist ?? "",
          album: song.album ?? "", coverArt: song.coverArt || song.albumId || "", suffix: song.suffix ?? "",
        } });
        if (generation !== this.#generation) return false;
        await this.refresh();
        return this.has(song.id);
      } catch (error) {
        if (generation === this.#generation) {
          const message = (error as { message?: unknown } | null)?.message;
          this.error = typeof message === "string" && !message.includes("://")
            ? message : "That song could not be kept";
        }
        return false;
      } finally {
        if (this.#pending.get(song.id) === request) {
          this.#pending.delete(song.id);
          const { [song.id]: _gone, ...rest } = this.progress;
          this.progress = rest;
        }
      }
    });
    this.#queue = request.then(() => {});
    this.#pending.set(song.id, request);
    return request;
  }

  /** Turn automatic keeping of newly starred songs on or off for this account on this device. */
  setAutoKeep(on: boolean): void {
    if (!this.#attached) return;
    this.autoKeep = on;
    try {
      if (typeof localStorage !== "undefined" && this.#accountId)
        localStorage.setItem(`${AUTO_KEEP_PREFIX}${this.#accountId}`, on ? "true" : "false");
    } catch {
      /* a full or private store is not a reason to fail the toggle */
    }
  }

  /** Keep one newly starred song, only while enabled and still attached to the same account. */
  async autoKeepSong(song: Song): Promise<boolean> {
    if (!this.#attached || !this.autoKeep || !song.id) return false;
    return this.keep(song);
  }

  /** Keep a collection in order; all collections and song taps share the same download queue. */
  async keepAll(songs: readonly Song[]): Promise<void> {
    for (const song of songs) {
      if (this.has(song.id)) continue;
      const kept = await this.keep(song);
      if (!kept) return; // One refusal stops the run: the next would fail the same way.
    }
  }

  async forget(id: string): Promise<KeptSong | null> {
    const invoke = this.#invoke;
    if (!invoke) return null;
    const forgotten = this.rows.find((row) => row.id === id) ?? null;
    try {
      await invoke("keep_remove", { songId: id });
      this.rows = this.rows.filter((row) => row.id !== id);
      return forgotten;
    } catch (error) {
      this.error = error instanceof Error ? error.message : "That song could not be removed";
      return null;
    }
  }

  async clear(): Promise<void> {
    const invoke = this.#invoke;
    if (!invoke) return;
    try {
      await invoke("keep_clear");
      this.rows = [];
    } catch (error) {
      this.error = error instanceof Error ? error.message : "The kept songs could not be removed";
    }
  }

  /** The address to play a kept song from, or null when it is not held here. */
  async sourceFor(id: string): Promise<string | null> {
    const invoke = this.#invoke;
    if (!invoke || !this.has(id)) return null;
    try {
      const url = await invoke("keep_source", { songId: id });
      return typeof url === "string" && url ? url : null;
    } catch {
      return null; // Play from the server instead; a keep that cannot be read is not an error.
    }
  }

  #listen(): void {
    if (this.#subscribed) return;
    const listen = tauriListen();
    if (!listen) return;
    this.#subscribed = true;
    void listen(KEEP_STORAGE_EVENT, (payload) => {
      if (!this.storageBusy) return; // A straggler from a move already finished.
      const event = (payload ?? {}) as { done?: unknown; total?: unknown };
      const done = typeof event.done === "number" && Number.isFinite(event.done) && event.done >= 0
        ? event.done : null;
      const total = typeof event.total === "number" && Number.isFinite(event.total) && event.total >= 0
        ? event.total : null;
      if (done === null || total === null) return;
      this.storageMove = { done: Math.min(done, total), total };
    });
    void listen(KEEP_EVENT, (payload) => {
      const event = (payload ?? {}) as { id?: unknown; received?: unknown; total?: unknown };
      const id = typeof event.id === "string" ? event.id : "";
      if (!id) return;
      const received = typeof event.received === "number" ? event.received : 0;
      const total = typeof event.total === "number" ? event.total : null;
      if (!(id in this.progress)) return; // A straggler from a fetch already finished.
      this.progress = { ...this.progress, [id]: { received, total } };
    });
  }
}

/** The shell's event bridge, when there is one. Absent in a browser and in tests. */
function tauriListen(): Listen | null {
  const candidate = (globalThis as { __TAURI__?: { event?: { listen?: Listen } } }).__TAURI__;
  const listen = candidate?.event?.listen;
  return typeof listen === "function" ? listen.bind(candidate?.event) : null;
}
