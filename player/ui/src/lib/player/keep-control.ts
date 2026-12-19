/* What the player's download control says and offers, from the keep store's state.
 *
 * The control lives in the host's save slot on both players (compact bar and fullscreen foot),
 * so its states are the slot's own: idle, downloading, kept, or a failed attempt that can be
 * retried. `failedId` belongs to the component because a failure is a fact about one press on
 * one song, not something the store keeps once the fetch queue has let it go.
 */

import type { KeepStore } from "../keep/store.svelte";
import type { Song } from "../subsonic";

export type KeepControlPhase = "idle" | "downloading" | "kept" | "failed";

export interface KeepControlView {
  phase: KeepControlPhase;
  title: string;
  label: string;
  pressed: boolean;
  busy: boolean;
  disabled: boolean;
}

export function keepControlView(
  keep: Pick<KeepStore, "has" | "keeping" | "error">,
  song: Pick<Song, "id">,
  failedId: string | null,
): KeepControlView {
  const kept = keep.has(song.id);
  const downloading = keep.keeping(song.id);
  const failed = failedId === song.id && !kept && !downloading;
  const phase: KeepControlPhase = kept
    ? "kept"
    : downloading
      ? "downloading"
      : failed
        ? "failed"
        : "idle";
  const title = kept
    ? "Downloaded for offline"
    : downloading
      ? "Downloading…"
      : failed
        ? (keep.error ?? "That song could not be kept")
        : "Download song for offline";
  return {
    phase,
    title,
    label: kept ? "Downloaded for offline" : "Download song for offline",
    pressed: kept,
    busy: downloading,
    disabled: kept || downloading,
  };
}
