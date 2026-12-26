import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import KeepControl from "./KeepControl.svelte";
import type { KeepStore } from "../../lib/keep/store.svelte";
import type { Song } from "../../lib/subsonic";

const song = { id: "42" } as Song;

function viewStore(state: { has?: boolean; keeping?: boolean; error?: string | null } = {}): KeepStore {
  return {
    has: (id: string) => id === song.id && (state.has ?? false),
    keeping: (id: string) => id === song.id && (state.keeping ?? false),
    error: state.error ?? null,
    keep: async () => true,
  } as unknown as KeepStore;
}

function markup(state: { has?: boolean; keeping?: boolean; error?: string | null } = {}): string {
  return render(KeepControl, { props: { keep: viewStore(state), song } }).body;
}

describe("the player keep control", () => {
  it("renders the idle download action with its label, state and glyph", () => {
    const html = markup();
    expect(html).toContain('class="ghost lsave keep-control');
    expect(html).toContain('data-phase="idle"');
    expect(html).toContain('title="Download song for offline"');
    expect(html).toContain('aria-label="Download song for offline"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('aria-busy="false"');
    expect(html).not.toContain("disabled");
    expect(html).toContain("M12 4v10");
    expect(html).toContain('class="keep-glyph" aria-hidden="true"');
  });

  it("disables the control and marks it busy while downloading", () => {
    const html = markup({ keeping: true });
    expect(html).toContain('data-phase="downloading"');
    expect(html).toContain('title="Downloading…"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("disabled");
    expect(html).toContain("M12 4v10");
  });

  it("marks a kept copy as pressed and uses the downloaded glyph", () => {
    const html = markup({ has: true });
    expect(html).toContain('class="ghost lsave keep-control on"');
    expect(html).toContain('data-phase="kept"');
    expect(html).toContain('title="Downloaded for offline"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('aria-busy="false"');
    expect(html).toContain("disabled");
    expect(html).toContain("<circle");
  });
});
