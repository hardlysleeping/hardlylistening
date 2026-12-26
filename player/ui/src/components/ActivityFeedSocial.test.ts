import { afterEach, describe, expect, it } from "vitest";
import { render } from "svelte/server";
import ActivityFeed from "./ActivityFeed.svelte";
import { socialPreferences } from "../lib/app/socialPrefs.svelte";
import type { ShareItem } from "../lib/hardly/social";
import type { Library } from "../lib/library/store.svelte";

const item: ShareItem = {
  kind: "share",
  id: 5,
  ts: Date.now() / 1000 - 60,
  pinned: false,
  pinnedUntil: 0,
  member: { id: "m1", name: "Ada", icon: "star" },
  track: { id: 12, title: "Night Drive", artist: "Nova" },
  summary: { score: 2, up: 3, down: 1, vote: 1, comments: 2 },
};

function html(): string {
  const library = { shareSupport: () => "available" } as unknown as Library;
  return render(ActivityFeed, {
    props: { items: [item], library, onplay: () => {}, onplaylist: async () => null },
  }).body;
}

afterEach(() => {
  socialPreferences.setEnabled(true);
});

describe("ActivityFeed social preference", () => {
  it("hides share votes and comments when social features are off", () => {
    socialPreferences.setEnabled(false);
    const out = html();
    expect(out).toContain("Night Drive");
    expect(out).not.toContain("actshare-actions");
    expect(out).not.toContain("Vote up");
    expect(out).not.toContain("Comments (");
  });

  it("shows them again when the toggle is on", () => {
    socialPreferences.setEnabled(true);
    const out = html();
    expect(out).toContain("actshare-actions");
    expect(out).toContain("Comments (2)");
  });
});
