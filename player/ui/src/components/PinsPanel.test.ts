import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import PinsPanel from "./PinsPanel.svelte";
import type { Library } from "../lib/library/store.svelte";
import type { HardlyPin } from "../lib/hardly/pins";

function fake(patch: Partial<Library> & { pins?: HardlyPin[]; pinsSupported?: boolean } = {}): Library {
  return {
    pinsSupported: true,
    pins: [],
    pinsError: "",
    togglePin: async () => [],
    ...patch,
  } as unknown as Library;
}

const PINS: HardlyPin[] = [
  { kind: "track", target: "9", song: { id: "9", title: "Night Drive", artist: "Nova" } },
  { kind: "album", target: "a".repeat(64), name: "Drive", artist: "Nova", albumId: "al-1" },
  { kind: "playlist", target: "favorites", name: "Favorites" },
];

function html(library: Library): string {
  return render(PinsPanel, { props: { library } }).body;
}

describe("PinsPanel", () => {
  it("lists hydrated track, album and playlist pins with unpin actions", () => {
    const out = html(fake({ pins: PINS }));
    expect(out).toContain("Night Drive");
    expect(out).toContain("Nova");
    expect(out).toContain("Drive");
    expect(out).toContain("Favorites");
    expect(out).toContain('aria-label="Unpin Night Drive"');
    expect(out).toContain('aria-label="Unpin Drive"');
    expect(out).toContain('aria-label="Unpin Favorites"');
  });

  it("shows a playable track pin only when a play handler is given", () => {
    const out = render(PinsPanel, {
      props: { library: fake({ pins: PINS }), onplay: () => {} },
    }).body;
    expect(out).toContain('aria-label="Play Night Drive"');
  });

  it("shows an empty state on a capable server and nothing on an unsupported one", () => {
    expect(html(fake())).toContain("No pins yet.");
    expect(html(fake({ pinsSupported: false }))).not.toContain("Pins");
  });

  it("prints the store's pin error sentence", () => {
    expect(html(fake({ pinsError: "Pins could not be loaded." }))).toContain("Pins could not be loaded.");
  });
});
