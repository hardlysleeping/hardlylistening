import { describe, expect, it, vi } from "vitest";
import { render } from "svelte/server";
import Settings from "./Settings.svelte";
import { Appearance } from "../lib/app/appearance.svelte";
import { KeepStore, type StorageDescriptor } from "../lib/keep/store.svelte";
import { WidgetStore } from "../lib/widgets/store.svelte";
import type { PlayerStore } from "../lib/player/store.svelte";

const APP: StorageDescriptor = {
  mode: "app", label: "Inside the app", connected: true, canChoose: false, reason: "",
};

const MENUS = {
  note: "",
  groups: {},
  read: () => ({}),
  save: async () => {},
};

function renderSettings(
  descriptor: StorageDescriptor,
  rows = 0,
  page?: "root" | "playback" | "appearance" | "storage" | "social" | "menus" | "account" | "version",
): string {
  const keep = new KeepStore();
  keep.storage = descriptor;
  if (rows > 0) {
    keep.rows = Array.from({ length: rows }, (_, index) => ({
      id: String(index + 1), title: "A song", artist: "Someone", album: "Somewhere",
      suffix: "mp3", bytes: 1_000, keptAt: 1,
    }));
  }
  return render(Settings, {
    props: {
      appearance: new Appearance(),
      open: true,
      inline: true,
      page,
      who: "Baz",
      name: "",
      serverLabel: "music.example",
      released: "0.5.0",
      onclose: () => {},
      onsignout: () => {},
      onrename: () => {},
      keep,
      library: { socialSupport: () => "available" } as never,
      menus: MENUS,
    },
  }).body;
}

function equalizerPlayer(): PlayerStore {
  return {
    equalizer: { enabled: false, gains: [0, 0, 0, 0, 0, 0], loudness: false },
    setEqualizer: vi.fn(),
  } as unknown as PlayerStore;
}

describe("Settings directory", () => {
  it("opens on a compact account summary and grouped directory rows", () => {
    const html = renderSettings({ ...APP, canChoose: true }, 1);
    expect(html).toContain("settings-identity");
    expect(html).toContain("music.example");
    expect(html).toContain("Playback &amp; sound");
    expect(html).toContain("Appearance &amp; layout");
    expect(html).toContain("Storage &amp; downloads");
    expect(html).toContain("Social &amp; home screen");
    expect(html).toContain("Menus");
    expect(html).toContain("Account &amp; connection");
    expect(html).toContain("App version");
    expect(html).toContain("settings-row-chevron");
    expect(html).not.toContain('id="setname"');
    expect(html).not.toContain("Sign out…");
    expect(html).not.toContain("Bypass");
  });

  it("opens Playback & sound with the equalizer controls and lock-screen caveat", () => {
    const html = render(Settings, {
      props: {
        appearance: new Appearance(), open: true, inline: true, page: "playback",
        who: "Baz", name: "", serverLabel: "music.example", released: "0.5.0",
        keep: new KeepStore(), player: equalizerPlayer(),
        onclose: () => {}, onsignout: () => {}, onrename: () => {},
      },
    }).body;
    expect(html).toContain("Playback &amp; sound");
    expect(html).toContain("Back to settings");
    expect(html).toContain("Bypass");
    expect(html).toContain("Flat");
    for (const label of ["60 Hz", "170 Hz", "350 Hz", "1 kHz", "3.5 kHz", "10 kHz"]) {
      expect(html).toContain(`${label} gain`);
    }
    expect(html).toContain("Loudness");
    expect(html).toContain("Boosting bands above 0 dB can push the mix into clipping. On iPhone an active equalizer keeps audio inside the page, so leaving it bypassed keeps playback alive when the screen locks.");
  });

  it("opens Appearance & layout with every appearance control", () => {
    const html = renderSettings(APP, 0, "appearance");
    expect(html).toContain("Appearance &amp; layout");
    expect(html).toContain("Back to settings");
    for (const label of [
      "Accent", "Theme", "Dither", "Glow", "Layout", "Player position",
      "Art behind the page", "Page background", "Chromatic glitch visualizer",
      "Bayer dither", "Cover corner radius", "Subtle artwork motion", "Glass panels",
    ]) expect(html).toContain(label);
    expect(html).not.toContain('id="setname"');
  });

  it("opens Account & connection with the display name and sign-out confirmation", () => {
    const html = renderSettings(APP, 0, "account");
    expect(html).toContain("Account &amp; connection");
    expect(html).toContain("Back to settings");
    expect(html).toContain("settings-identity");
    expect(html).toContain('id="setname"');
    expect(html).toContain("Your name on this device");
    expect(html).toContain("Sign out…");
  });

  it("opens Menus with the menu editor and App version with the build number", () => {
    const menus = render(Settings, {
      props: {
        appearance: new Appearance(), open: true, inline: true, page: "menus",
        who: "Baz", name: "", serverLabel: "music.example", released: "0.5.0",
        keep: new KeepStore(), menus: MENUS,
        onclose: () => {}, onsignout: () => {}, onrename: () => {},
      },
    }).body;
    expect(menus).toContain("Menus");
    expect(menus).toContain("menu-editor");
    const version = renderSettings(APP, 0, "version");
    expect(version).toContain("App version");
    expect(version).toContain("v0.5.0");
  });
});

describe("Settings Storage & downloads section", () => {
  it("stays hidden on builds that cannot keep or choose a folder and have no downloads", () => {
    const html = renderSettings(APP);
    expect(html).not.toContain("Storage & downloads");
    expect(html).not.toContain("Inside the app");
  });

  it("names app storage, its warning, the picker and the folder locations on iPhone", () => {
    const html = renderSettings({ ...APP, canChoose: true }, 0, "storage");
    expect(html).toContain("Storage &amp; downloads");
    expect(html).toContain("Downloads");
    expect(html).toContain("Inside the app");
    expect(html).toContain("Deleting the app deletes these songs");
    expect(html).toContain("Choose folder…");
    expect(html).toContain("Files");
    expect(html).toContain("iCloud Drive");
    expect(html).toContain("On My iPhone");
    expect(html).toContain("private storage");
  });

  it("says existing keeps will be moved into a chosen folder", () => {
    const html = renderSettings({ ...APP, canChoose: true }, 1, "storage");
    expect(html).toContain("Existing downloads will be moved into the chosen folder");
  });

  it("names the folder, what keeps it safe, and offers Change folder", () => {
    const html = renderSettings({
      mode: "folder", label: "Music", connected: true, canChoose: true, reason: "",
    }, 0, "storage");
    expect(html).toContain("In “Music”");
    expect(html).toContain("Files and iCloud Drive keep these files");
    expect(html).toContain("Change folder…");
    expect(html).not.toContain("Choose folder…");
    expect(html).not.toContain("Existing downloads will be moved");
  });

  it("offers Remove all in Settings only when downloads exist", () => {
    expect(renderSettings({ ...APP, canChoose: true }, 0, "storage")).not.toContain("Remove all");
    expect(renderSettings({ ...APP, canChoose: true }, 1, "storage")).toContain("Remove all");
  });

  it("keeps Remove all reachable when this build cannot choose a folder", () => {
    const html = renderSettings(APP, 1, "storage");
    expect(html).toContain("Downloads");
    expect(html).toContain("Remove all");
  });

  it("asks to choose the folder again when access was lost", () => {
    const html = renderSettings({
      mode: "folder", label: "Music", connected: false, canChoose: true,
      reason: "Choose the folder again to reconnect.",
    }, 0, "storage");
    expect(html).toContain("Choose the folder again to reconnect.");
    expect(html).toContain("Choose folder…");
  });

  it("offers the account-bound auto-keep switch, off by default, on an attached native build", async () => {
    const keep = new KeepStore();
    const invoke = vi.fn(async (command: string) => {
      if (command === "keep_list") return [];
      if (command === "keep_storage_get") return { ...APP, canChoose: true };
      return null;
    });
    keep.attach(invoke, "acct-a");
    await vi.waitFor(() => expect(keep.storage.canChoose).toBe(true));
    const html = render(Settings, {
      props: {
        appearance: new Appearance(), open: true, inline: true, page: "storage",
        who: "Baz", name: "", serverLabel: "music.example", released: "0.5.0",
        keep,
        onclose: () => {}, onsignout: () => {}, onrename: () => {},
      },
    }).body;
    expect(html).toContain("Keep new starred songs on this device");
    expect(html).toContain("Off by default");
    expect(html).toContain("Turning it off never deletes downloaded songs");
  });

  it("keeps only appearance controls in standalone mode", () => {
    const keep = new KeepStore();
    keep.storage = { ...APP, canChoose: true };
    const html = render(Settings, {
      props: {
        appearance: new Appearance(),
        open: true,
        inline: true,
        standalone: true,
        who: "Baz",
        name: "Baz",
        serverLabel: "music.example",
        released: "0.6.0",
        onclose: () => {},
        onsignout: () => {},
        onrename: () => {},
        keep,
      },
    }).body;
    expect(html).toContain("Accent");
    expect(html).toContain("Theme");
    expect(html).toContain("Layout");
    expect(html).toContain("Player position");
    expect(html).toContain("Bottom");
    expect(html).not.toContain("Profile");
    expect(html).not.toContain("Your name on this device");
    expect(html).not.toContain("Downloads");
    expect(html).not.toContain("Account");
    expect(html).not.toContain("Sign out");
  });
});

function attachedWidgets(): WidgetStore {
  const widgets = new WidgetStore();
  widgets.attach(() => Promise.resolve(), "acct");
  return widgets;
}

describe("Settings Home screen widget section", () => {
  it("is hidden from the directory when no widget store is attached", () => {
    expect(renderSettings(APP)).not.toContain("Home screen widget");
  });

  it("shows the content choice and pinned songs for an attached account", () => {
    const widgets = attachedWidgets();
    widgets.setContent("pinned");
    widgets.pin({ id: "song-1", title: "Pinned tune", artist: "Someone" });
    const html = render(Settings, {
      props: {
        appearance: new Appearance(),
        open: true,
        inline: true,
        page: "social",
        who: "Baz",
        name: "",
        serverLabel: "music.example",
        released: "0.6.0",
        onclose: () => {},
        onsignout: () => {},
        onrename: () => {},
        keep: new KeepStore(),
        widgets,
      },
    }).body;
    expect(html).toContain("Social &amp; home screen");
    expect(html).toContain("Home screen widget");
    expect(html).toContain("Pinned songs");
    expect(html).toContain("Playlists");
    expect(html).toContain("Pinned tune");
    expect(html).toContain("Remove Pinned tune from widget");
  });

  it("stays hidden in standalone mode even when a store is present", () => {
    const html = render(Settings, {
      props: {
        appearance: new Appearance(),
        open: true,
        inline: true,
        standalone: true,
        who: "Baz",
        name: "Baz",
        serverLabel: "music.example",
        released: "0.6.0",
        onclose: () => {},
        onsignout: () => {},
        onrename: () => {},
        keep: new KeepStore(),
        widgets: attachedWidgets(),
      },
    }).body;
    expect(html).not.toContain("Home screen widget");
  });
});
