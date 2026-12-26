/* HardlyListening pins as the device sees them.
 *
 * Pin state belongs to the signed-in member and is reached through the server's own
 * `getHardlyPins` / `setHardlyPin` extension endpoints. These helpers only read the wire
 * shape; deciding whether the server offers pins at all belongs to the client.
 */

import type { Song } from "../subsonic/types";
import { isBag, text, toSong } from "../subsonic/normalize";

export type PinKind = "track" | "album" | "playlist";
export type PinSupport = "available" | "plain" | "outdated";

export const PIN_REASONS = {
  plain: "Pins are not available on this server.",
  outdated: "Update the HardlyListening server to use pins.",
  invalid: "The pins response was invalid.",
} as const;

export const PIN_UPDATE_MESSAGE = PIN_REASONS.outdated;
export const PIN_INVALID_MESSAGE = PIN_REASONS.invalid;

export interface HardlyPin {
  kind: PinKind;
  target: string;
  /** Present on a track pin: the hydrated catalogue row, ready to play immediately. */
  song?: Song;
  /** Album and playlist pins name their target for the popup. */
  name?: string;
  artist?: string;
  albumId?: string;
}

function kindOf(value: unknown): PinKind {
  if (value === "track" || value === "album" || value === "playlist") return value;
  throw new Error(PIN_INVALID_MESSAGE);
}

export function normalizePins(raw: unknown): HardlyPin[] {
  if (!isBag(raw) || !Array.isArray(raw["pins"])) throw new Error(PIN_INVALID_MESSAGE);
  return raw["pins"].map((entry) => {
    if (!isBag(entry)) throw new Error(PIN_INVALID_MESSAGE);
    const target = text(entry["target"]);
    if (!target) throw new Error(PIN_INVALID_MESSAGE);
    const pin: HardlyPin = { kind: kindOf(entry["kind"]), target };
    const song = toSong(entry["song"]);
    if (song) pin.song = song;
    const name = text(entry["name"]);
    const artist = text(entry["artist"]);
    const albumId = text(entry["albumId"]);
    if (name) pin.name = name;
    if (artist) pin.artist = artist;
    if (albumId) pin.albumId = albumId;
    return pin;
  });
}
