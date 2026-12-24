/* Share card wording and actions shared by the Feed and the song action sheet.
 *
 * Kept out of the components so the room's shared rules (a pin lasts 24 hours, a play goes
 * through the library's own track lookup) can be checked without mounting a DOM. */

import { SHARE_REASONS, type ShareItem, type ShareReceipt, type ShareThread } from "./social";
import type { Song } from "../subsonic";

export const SHARE_TOAST = "Shared to Activity · pinned for 24 hours.";

export function ago(timestamp: number, nowSeconds = Date.now() / 1000): string {
  if (!timestamp) return "";
  const elapsed = Math.max(0, nowSeconds - timestamp);
  if (elapsed < 60) return "Just now";
  if (elapsed < 3600) return Math.floor(elapsed / 60) + "m ago";
  if (elapsed < 86400) return Math.floor(elapsed / 3600) + "h ago";
  return Math.floor(elapsed / 86400) + "d ago";
}

export function shareLeft(seconds: number): string {
  const s = Math.max(0, Number(seconds) || 0);
  return s >= 3600 ? `${Math.ceil(s / 3600)}h left` : `${Math.ceil(s / 60)}m left`;
}

/** The pin countdown while the pin holds, otherwise how long ago it was shared. */
export function shareWhen(
  item: Pick<ShareItem, "ts" | "pinned" | "pinnedUntil">,
  nowSeconds = Date.now() / 1000,
): string {
  if (item.pinned && item.pinnedUntil > nowSeconds) {
    return `Pinned at the top · ${shareLeft(item.pinnedUntil - nowSeconds)}`;
  }
  return ago(item.ts, nowSeconds);
}

/** First page replaces the thread; a later page appends to what the panel already holds. */
export function mergeShareThread(
  current: ShareThread | null,
  next: ShareThread,
  after = 0,
): ShareThread {
  if (after <= 0 || !current) return { ...next };
  return { ...next, items: [...current.items, ...next.items] };
}

/** Share a song and answer the toast text. A server without shares refuses before any write. */
export async function shareSongToActivity(
  share: (songId: string) => Promise<ShareReceipt | null>,
  songId: string,
): Promise<string> {
  const receipt = await share(songId);
  if (!receipt) throw new Error(SHARE_REASONS.plain);
  return SHARE_TOAST;
}

/** Play a share's track: social rows carry the server's numeric track id, not a Subsonic id. */
export async function playSharedTrack(
  item: Pick<ShareItem, "track">,
  profileSong: (id: string) => Promise<Song>,
  onplay: (song: Song) => void | Promise<unknown>,
): Promise<void> {
  if (!item.track?.id) throw new Error("This song is unavailable.");
  await onplay(await profileSong(String(item.track.id)));
}
