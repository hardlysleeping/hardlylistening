import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import Settings from "./Settings.svelte";
import { Appearance } from "../lib/app/appearance.svelte";
import { KeepStore } from "../lib/keep/store.svelte";
import type { Library } from "../lib/library/store.svelte";

function settings(library: Library | undefined, standalone = false): string {
  return render(Settings, {
    props: {
      appearance: new Appearance(),
      open: true,
      inline: true,
      standalone,
      page: "social",
      who: "Baz",
      name: "",
      serverLabel: "music.example",
      released: "0.7.0",
      keep: new KeepStore(),
      library,
      onclose: () => {},
      onsignout: () => {},
      onrename: () => {},
    },
  }).body;
}

function library(support: "available" | "plain" | "outdated"): Library {
  return { socialSupport: () => support } as unknown as Library;
}

describe("Settings Social features toggle", () => {
  it("shows the switch only on a server that advertises social discussion", () => {
    const out = settings(library("available"));
    expect(out).toContain("Social features");
    expect(out).toContain('aria-label="Social features"');
    expect(out).toContain("Votes, comments, pins and sharing");
  });

  it("stays hidden on plain and outdated servers", () => {
    for (const support of ["plain", "outdated"] as const) {
      const out = settings(library(support));
      expect(out).not.toContain("Social features");
    }
  });

  it("stays hidden in standalone mode even when a library is present", () => {
    expect(settings(library("available"), true)).not.toContain("Social features");
  });
});
