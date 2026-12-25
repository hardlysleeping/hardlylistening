/* Words for the on-device library.
 *
 * The library remembers where files live; it never moves, copies or removes them. The copy here
 * is the one place that promise is stated, so every view says the same thing.
 */

import type { LocalTrack } from "./types";

export const EMPTY_EXPLANATION =
  "Files stay where they are. Adding them only remembers where they live; nothing is copied or moved.";

export const LOCAL_SEPARATE_NOTE =
  "On this device is separate from Downloads. Files added here stay where they are as local library songs. After reinstalling the app, choose your kept folder again under Downloads to reconnect its kept songs; adding that folder here does not restore Downloads.";

export const REMOVE_TRACK_CONFIRM =
  "Remove this entry from the library? The file stays where it is.";

export const REMOVE_SOURCE_CONFIRM =
  "Remove this source from the library? The files stay where they are.";

export function statusNote(track: Pick<LocalTrack, "status" | "reason">): string {
  if (track.status === "ready") return "";
  if (track.status === "cloud") return track.reason || "In iCloud — available when you play it.";
  if (track.status === "missing") return track.reason || "That file is no longer there.";
  return track.reason || "That file could not be read.";
}
