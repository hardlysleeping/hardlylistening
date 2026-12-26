import { afterEach, describe, expect, it, vi } from "vitest";

function storage(initial: Record<string, string> = {}): { store: Map<string, string>; localStorage: Storage } {
  const store = new Map(Object.entries(initial));
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, String(value)); },
    removeItem: (key: string) => { store.delete(key); },
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() { return store.size; },
  } as Storage;
  return { store, localStorage };
}

async function loadPrefs() {
  vi.resetModules();
  return import("./socialPrefs.svelte");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("social preference", () => {
  it("defaults on and persists the switch under its own key", async () => {
    const { store, localStorage } = storage();
    vi.stubGlobal("localStorage", localStorage);
    const { SOCIAL_PREF_KEY, socialPreferences } = await loadPrefs();
    expect(socialPreferences.enabled).toBe(true);
    socialPreferences.setEnabled(false);
    expect(socialPreferences.enabled).toBe(false);
    expect(JSON.parse(store.get(SOCIAL_PREF_KEY) ?? "{}")).toEqual({ enabled: false });
    socialPreferences.setEnabled(true);
    expect(JSON.parse(store.get(SOCIAL_PREF_KEY) ?? "{}")).toEqual({ enabled: true });
  });

  it("reads a stored off choice and treats garbage as on", async () => {
    vi.stubGlobal("localStorage", storage({ "hl.player.social.v1": JSON.stringify({ enabled: false }) }).localStorage);
    const off = await loadPrefs();
    expect(off.socialPreferences.enabled).toBe(false);

    vi.stubGlobal("localStorage", storage({ "hl.player.social.v1": "not json" }).localStorage);
    const broken = await loadPrefs();
    expect(broken.socialPreferences.enabled).toBe(true);
  });

  it("still toggles in memory when storage is unavailable", async () => {
    vi.stubGlobal("localStorage", undefined);
    const { socialPreferences } = await loadPrefs();
    expect(socialPreferences.enabled).toBe(true);
    socialPreferences.setEnabled(false);
    expect(socialPreferences.enabled).toBe(false);
  });
});
