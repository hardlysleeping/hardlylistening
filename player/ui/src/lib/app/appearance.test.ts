import { afterEach, expect, it, vi } from "vitest";
import { Appearance } from "./appearance.svelte";

function storage(initial: object): void {
  let value = JSON.stringify(initial);
  vi.stubGlobal("localStorage", {
    getItem: () => value,
    setItem: (_key: string, next: string) => { value = next; },
  });
  vi.stubGlobal("document", {
    documentElement: { dataset: {}, style: { setProperty() {} } },
  });
}

afterEach(() => vi.unstubAllGlobals());

it("defaults invalid or missing background choices and retains the existing Off switch", () => {
  storage({ compactBackground: "unknown", pageBackground: "unknown", artBackground: false });
  expect(new Appearance()).toMatchObject({
    compactBackground: "plasma", fullscreenBackground: "plasma",
    pageBackground: "gradient", artBackground: false,
  });
});

it("remembers the three surface choices independently", () => {
  storage({ theme: "dark" });
  const appearance = new Appearance();
  appearance.set({ compactBackground: "waves" });
  appearance.set({ fullscreenBackground: "aurora", pageBackground: "particles" });
  expect(new Appearance()).toMatchObject({
    compactBackground: "waves", fullscreenBackground: "aurora", pageBackground: "particles",
  });
});

it("uses the sampled art accent only while accent from album art is on", () => {
  const properties = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {} });
  vi.stubGlobal("document", {
    documentElement: {
      dataset: {},
      style: { setProperty: (key: string, value: string) => properties.set(key, value) },
    },
  });
  const appearance = new Appearance();
  expect(appearance.accentFromArt).toBe(false);
  appearance.set({ theme: "dark", accent: "violet" });
  expect(properties.get("--accent")).toBe("#9b8cff");
  appearance.setArtAccent("#ff0000");
  expect(properties.get("--accent")).toBe("#9b8cff");
  appearance.set({ accentFromArt: true });
  expect(properties.get("--accent")).toBe("#ff0000");
  appearance.setArtAccent(null);
  expect(properties.get("--accent")).toBe("#9b8cff");
});
