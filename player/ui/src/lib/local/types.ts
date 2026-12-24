/* What the page is allowed to know about the on-device library.
 *
 * The Rust catalogue owns the files, the bookmarks and every location on disk. The shapes here
 * are the display metadata it serializes — titles, counts, status sentences — with a defensive
 * normaliser so an extra field from an older or newer shell can never pass a path, bookmark or
 * URL through to a view.
 */

export const LOCAL_PREFIX = "ll:";

export function isLocalId(id: string | undefined | null): id is string {
  return typeof id === "string" && id.startsWith(LOCAL_PREFIX) && id.length > LOCAL_PREFIX.length;
}

export type LocalTrackStatus = "ready" | "cloud" | "missing" | "unreadable";

export interface LocalTrack {
  id: string;
  sourceId: string;
  title: string;
  artist: string;
  album: string;
  albumArtist: string;
  trackNumber: number | null;
  discNumber: number | null;
  year: number | null;
  durationMs: number;
  suffix: string;
  bytes: number;
  status: LocalTrackStatus;
  reason: string;
  hasCover: boolean;
}

export interface LocalSourceInfo {
  id: string;
  kind: "file" | "folder";
  label: string;
  lastOkAt: number | null;
  trackCount: number;
  readyCount: number;
}

export interface LocalListing {
  tracks: LocalTrack[];
  sources: LocalSourceInfo[];
}

export interface LocalStatus {
  available: boolean;
  platform: string;
}

export interface LocalAddResult {
  cancelled: boolean;
  added: number;
  skipped: number;
  errors: string[];
}

export interface LocalImportResult {
  imported: number;
  skipped: number;
  failed: number;
  files: string[];
  errors: string[];
  trackIds: string[];
  playlistIds: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function finite(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function optionalInteger(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  return null;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function isTrackStatus(value: unknown): value is LocalTrackStatus {
  return value === "ready" || value === "cloud" || value === "missing" || value === "unreadable";
}

/** Drop malformed rows and keep only the display fields, by name. Nothing else is copied. */
function normaliseTrack(raw: unknown): LocalTrack | null {
  if (!isRecord(raw)) return null;
  const id = text(raw.id);
  const sourceId = text(raw.sourceId);
  if (!id || !sourceId) return null;
  if (typeof raw.title !== "string" || typeof raw.status !== "string") return null;
  if (!isTrackStatus(raw.status)) return null;
  return {
    id,
    sourceId,
    title: raw.title,
    artist: text(raw.artist),
    album: text(raw.album),
    albumArtist: text(raw.albumArtist),
    trackNumber: optionalInteger(raw.trackNumber),
    discNumber: optionalInteger(raw.discNumber),
    year: optionalInteger(raw.year),
    durationMs: Math.max(0, finite(raw.durationMs)),
    suffix: text(raw.suffix),
    bytes: Math.max(0, finite(raw.bytes)),
    status: raw.status,
    reason: text(raw.reason),
    hasCover: raw.hasCover === true,
  };
}

function normaliseSource(raw: unknown): LocalSourceInfo | null {
  if (!isRecord(raw)) return null;
  const id = text(raw.id);
  if (!id) return null;
  if (raw.kind !== "file" && raw.kind !== "folder") return null;
  if (typeof raw.label !== "string") return null;
  return {
    id,
    kind: raw.kind,
    label: raw.label,
    lastOkAt: raw.lastOkAt === null || raw.lastOkAt === undefined
      ? null
      : optionalInteger(raw.lastOkAt),
    trackCount: Math.max(0, Math.trunc(finite(raw.trackCount))),
    readyCount: Math.max(0, Math.trunc(finite(raw.readyCount))),
  };
}

export function normaliseListing(raw: unknown): LocalListing {
  if (!isRecord(raw)) return { tracks: [], sources: [] };
  const tracks = Array.isArray(raw.tracks)
    ? raw.tracks.map(normaliseTrack).filter((row): row is LocalTrack => row !== null)
    : [];
  const sources = Array.isArray(raw.sources)
    ? raw.sources.map(normaliseSource).filter((row): row is LocalSourceInfo => row !== null)
    : [];
  return { tracks, sources };
}

export function normaliseStatus(raw: unknown): LocalStatus {
  if (!isRecord(raw)) return { available: false, platform: "" };
  return {
    available: raw.available === true,
    platform: text(raw.platform),
  };
}

export function normaliseAddResult(raw: unknown): LocalAddResult {
  if (!isRecord(raw)) {
    return { cancelled: false, added: 0, skipped: 0, errors: [] };
  }
  return {
    cancelled: raw.cancelled === true,
    added: Math.max(0, Math.trunc(finite(raw.added))),
    skipped: Math.max(0, Math.trunc(finite(raw.skipped))),
    errors: stringList(raw.errors),
  };
}

export function normaliseImportResult(raw: unknown): LocalImportResult | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.imported !== "number" || typeof raw.skipped !== "number"
    || typeof raw.failed !== "number") return null;
  return {
    imported: Math.max(0, Math.trunc(raw.imported)),
    skipped: Math.max(0, Math.trunc(raw.skipped)),
    failed: Math.max(0, Math.trunc(raw.failed)),
    files: stringList(raw.files),
    errors: stringList(raw.errors),
    trackIds: stringList(raw.trackIds),
    playlistIds: stringList(raw.playlistIds),
  };
}

/** One line for the row after an upload: counts, then the first refusal if any. */
export function uploadSummary(result: LocalImportResult): string {
  const parts = [`${result.imported} imported`];
  if (result.skipped > 0) parts.push(`${result.skipped} skipped`);
  if (result.failed > 0) parts.push(`${result.failed} failed`);
  const line = parts.join(", ");
  return result.errors.length ? `${line} — ${result.errors[0]}` : line;
}

/** A command can refuse with a Tauri `Failure` object or an `Error`; take its sentence. */
export function failureSentence(error: unknown, fallback: string): string {
  if (typeof error === "string" && error.trim()) return error.trim();
  if (isRecord(error) && typeof error.message === "string" && error.message.trim()) {
    return error.message.trim();
  }
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return fallback;
}
