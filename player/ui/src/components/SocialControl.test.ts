import { afterEach, describe, expect, it } from "vitest";
import { render } from "svelte/server";
import SocialControl from "./SocialControl.svelte";
import SocialThread from "./SocialThread.svelte";
import { socialPreferences } from "../lib/app/socialPrefs.svelte";
import type { Library } from "../lib/library/store.svelte";

function fake(support: "available" | "plain" | "outdated"): Library {
  return { socialSupport: () => support } as unknown as Library;
}

afterEach(() => {
  socialPreferences.setEnabled(true);
});

describe("SocialControl and SocialThread", () => {
  it("offers the trigger when the server advertises discussion and the toggle is on", () => {
    const out = render(SocialControl, {
      props: { library: fake("available"), kind: "track", target: "9", title: "Night Drive" },
    }).body;
    expect(out).toContain('aria-label="Votes and comments for Night Drive"');
    expect(out).toContain("Discuss");
  });

  it("hides the trigger on plain or outdated servers and when social features are off", () => {
    for (const support of ["plain", "outdated"] as const) {
      const out = render(SocialControl, {
        props: { library: fake(support), kind: "album", target: "a".repeat(64) },
      }).body;
      expect(out).not.toContain("social-control");
    }
    socialPreferences.setEnabled(false);
    const out = render(SocialControl, {
      props: { library: fake("available"), kind: "playlist", target: "7" },
    }).body;
    expect(out).not.toContain("social-control");
  });

  it("renders the discussion surface with title, note and composer, and hides it when unsupported", () => {
    const out = render(SocialThread, {
      props: { library: fake("available"), kind: "track", target: "9", title: "Night Drive", open: true },
    }).body;
    expect(out).toContain("Night Drive");
    expect(out).toContain("Shared with every approved member. Plain text only.");
    expect(out).toContain('aria-label="New comment"');
    expect(out).toContain('aria-label="Close discussion"');

    const hidden = render(SocialThread, {
      props: { library: fake("plain"), kind: "track", target: "9", title: "Night Drive", open: true },
    }).body;
    expect(hidden).not.toContain("discussion");
  });
});
