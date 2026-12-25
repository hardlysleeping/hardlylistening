import { describe, expect, it, vi } from "vitest";
import type { ShareItem, ShareThread } from "./social";
import {
  SHARE_TOAST,
  ago,
  mergeShareThread,
  playSharedTrack,
  shareSongToActivity,
  shareWhen,
} from "./shareUi";
import type { Song } from "../subsonic";

const NOW = 1_800_000_000;

function share(patch: Partial<ShareItem> = {}): ShareItem {
  return {
    kind: "share",
    id: 7,
    ts: NOW - 600,
    pinned: false,
    pinnedUntil: 0,
    member: { id: "m1", name: "Ada", icon: "star" },
    track: { id: 42, title: "Night Drive", artist: "Nova" },
    summary: { score: 0, up: 0, down: 0, vote: 0, comments: 0 },
    ...patch,
  };
}

function thread(items: ShareThread["items"], patch: Partial<ShareThread> = {}): ShareThread {
  return {
    id: 7,
    summary: { score: 0, up: 0, down: 0, vote: 0, comments: items.length },
    items,
    nextAfter: null,
    ...patch,
  };
}

describe("share feed wording", () => {
  it("shows a pin countdown while the share holds the top pin", () => {
    const pinned = share({ pinned: true, pinnedUntil: NOW + 2 * 3600 + 30 });
    expect(shareWhen(pinned, NOW)).toBe("Pinned at the top · 3h left");
    expect(shareWhen({ ...pinned, pinnedUntil: NOW - 10 }, NOW)).toBe("10m ago");
    expect(shareWhen(share({ ts: NOW - 30 }), NOW)).toBe("Just now");
    expect(ago(NOW - 3 * 86400, NOW)).toBe("3d ago");
  });
});

describe("mergeShareThread", () => {
  it("replaces the thread on a first page and appends later pages", () => {
    const comment = (id: number) => ({
      id,
      member: { id: "m1", name: "Ada", icon: "star" },
      body: "Line " + id,
      createdAt: "now",
      updatedAt: "now",
      likes: 0,
      liked: false,
      canEdit: true,
    });
    const first = thread([comment(1), comment(2)], { nextAfter: 2 });
    expect(mergeShareThread(null, first, 0)).toEqual(first);
    const second = thread([comment(3)], { nextAfter: null });
    const merged = mergeShareThread(first, second, 2);
    expect(merged.items.map((item) => item.id)).toEqual([1, 2, 3]);
    expect(merged.nextAfter).toBeNull();
    expect(merged.summary).toEqual(second.summary);
  });
});

describe("share actions", () => {
  it("reports the pinned toast after the server accepts the song", async () => {
    const shareSong = vi.fn(async () => ({
      id: 1,
      ts: NOW,
      pinnedUntil: NOW + 86400,
      track: null,
      summary: { score: 0, up: 0, down: 0, vote: 0, comments: 0 },
    }));
    await expect(shareSongToActivity(shareSong, "42")).resolves.toBe(SHARE_TOAST);
    expect(shareSong).toHaveBeenCalledWith("42");
  });

  it("refuses a plain server that answered without a share receipt", async () => {
    await expect(shareSongToActivity(async () => null, "42")).rejects.toThrow(
      "Sharing to Activity is not available on this server.",
    );
  });

  it("plays a shared track through the library lookup", async () => {
    const song = { id: "42", title: "Night Drive" } as Song;
    const profileSong = vi.fn(async () => song);
    const onplay = vi.fn();
    await playSharedTrack(share(), profileSong, onplay);
    expect(profileSong).toHaveBeenCalledWith("42");
    expect(onplay).toHaveBeenCalledWith(song);
    await expect(playSharedTrack(share({ track: null }), profileSong, onplay)).rejects.toThrow(
      "This song is unavailable.",
    );
  });
});
