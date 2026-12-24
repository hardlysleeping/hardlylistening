import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import ActivityFeed from "./ActivityFeed.svelte";
import type { BoostItem, ShareItem, SocialItem } from "../lib/hardly/social";
import type { Library } from "../lib/library/store.svelte";

const NOW = Date.now() / 1000;

function share(patch: Partial<ShareItem> = {}): ShareItem {
  return {
    kind: "share",
    id: 5,
    ts: NOW - 600,
    pinned: false,
    pinnedUntil: 0,
    member: { id: "m1", name: "Ada", icon: "star" },
    track: { id: 12, title: "Night Drive", artist: "Nova" },
    summary: { score: 2, up: 3, down: 1, vote: 1, comments: 2 },
    ...patch,
  };
}

function boost(): BoostItem {
  return {
    kind: "boost",
    ts: NOW - 600,
    expiresAt: NOW + 7200,
    swapped: false,
    alreadyActive: false,
    member: { id: "m1", name: "Ada", icon: "star" },
    track: { id: 12, title: "Night Drive", artist: "Nova" },
  };
}

function feed(items: SocialItem[], options: { query?: string; support?: "available" | "outdated" | "plain" } = {}): string {
  const library = { shareSupport: () => options.support ?? "available" } as unknown as Library;
  return render(ActivityFeed, {
    props: {
      items,
      query: options.query ?? "",
      library,
      onplay: () => {},
      onplaylist: async () => null,
    },
  }).body;
}

describe("ActivityFeed share cards", () => {
  it("renders who shared which song, the vote controls and the comment thread toggle", () => {
    const html = feed([share()]);
    expect(html).toContain("Ada");
    expect(html).toContain("Night Drive");
    expect(html).toContain("Nova");
    expect(html).toContain("10m ago");
    expect(html).toContain('class="actshare-actions"');
    expect(html).toContain('aria-label="Vote up"');
    expect(html).toContain('aria-label="Vote down"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Clear");
    expect(html).toContain("Comments (2)");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-label="Play Night Drive by Nova"');
  });

  it("shows a pin countdown for a live pin", () => {
    const html = feed([share({ pinned: true, pinnedUntil: NOW + 3 * 3600 - 60 })]);
    expect(html).toMatch(/Pinned at the top · \d+h left/);
  });

  it("hides reactions and the thread when the server has no share support", () => {
    for (const support of ["outdated", "plain"] as const) {
      const html = feed([share()], { support });
      expect(html).toContain("Night Drive");
      expect(html).not.toContain("actshare-actions");
      expect(html).not.toContain("Vote up");
      expect(html).not.toContain("Comments (");
    }
  });

  it("leaves legacy boosts read-only even when shares are available", () => {
    const html = feed([boost()]);
    expect(html).toContain("boosted");
    expect(html).toContain("Night Drive");
    expect(html).toContain("Pinned at the top");
    expect(html).not.toContain("actshare-actions");
    expect(html).not.toContain("Vote up");
  });

  it("filters shares by member and track", () => {
    const items = [share(), share({ id: 6, member: { id: "m2", name: "Grace", icon: "moon" }, track: { id: 13, title: "Sunset", artist: "Mira" } })];
    const byTrack = feed(items, { query: "nova" });
    expect(byTrack).toContain("Night Drive");
    expect(byTrack).not.toContain("Sunset");
    const byMember = feed(items, { query: "grace" });
    expect(byMember).toContain("Sunset");
    expect(byMember).not.toContain("Night Drive");
    expect(feed(items, { query: "zzz" })).toContain("No matching activity.");
  });
});
