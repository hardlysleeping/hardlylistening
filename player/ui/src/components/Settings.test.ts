import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import Settings from "./Settings.svelte";
import { Appearance } from "../lib/app/appearance.svelte";
import { KeepStore, type StorageDescriptor } from "../lib/keep/store.svelte";
import { WidgetStore } from "../lib/widgets/store.svelte";

const APP: StorageDescriptor = {
  mode: "app", label: "Inside the app", connected: true, canChoose: false, reason: "",
};

function renderSettings(descriptor: StorageDescriptor, rows = 0): string {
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
      who: "Baz",
      name: "",
      serverLabel: "music.example",
      released: "0.5.0",
      onclose: () => {},
      onsignout: () => {},
      onrename: () => {},
      keep,
    },
  }).body;
}

describe("Settings Downloads section", () => {
  it("stays hidden on builds that cannot choose a folder", () => {
    const html = renderSettings(APP);
    expect(html).not.toContain("Downloads");
    expect(html).not.toContain("Inside the app");
  });

  it("names app storage, its warning, the picker and valid locations on iPhone", () => {
    const html = renderSettings({ ...APP, canChoose: true });
    expect(html).toContain("Downloads");
    expect(html).toContain("Inside the app");
    expect(html).toContain("Deleting the app deletes these songs");
    expect(html).toContain("Choose folder…");
    expect(html).toContain("iCloud Drive");
    expect(html).toContain("On My iPhone");
  });

  it("says existing keeps will be moved into a chosen folder", () => {
    const html = renderSettings({ ...APP, canChoose: true }, 1);
    expect(html).toContain("Existing downloads will be moved into the chosen folder");
  });

  it("names the folder, what keeps it safe, and offers Change folder", () => {
    const html = renderSettings({
      mode: "folder", label: "Music", connected: true, canChoose: true, reason: "",
    });
    expect(html).toContain("In “Music”");
    expect(html).toContain("Files and iCloud Drive keep these files");
    expect(html).toContain("Change folder…");
    expect(html).not.toContain("Choose folder…");
    expect(html).not.toContain("Existing downloads will be moved");
  });

  it("offers Remove all in Settings only when downloads exist", () => {
    expect(renderSettings({ ...APP, canChoose: true }, 0)).not.toContain("Remove all");
    expect(renderSettings({ ...APP, canChoose: true }, 1)).toContain("Remove all");
  });

  it("keeps Remove all reachable when this build cannot choose a folder", () => {
    const html = renderSettings(APP, 1);
    expect(html).toContain("Downloads");
    expect(html).toContain("Remove all");
  });

  it("asks to choose the folder again when access was lost", () => {
    const html = renderSettings({
      mode: "folder", label: "Music", connected: false, canChoose: true,
      reason: "Choose the folder again to reconnect.",
    });
    expect(html).toContain("Choose the folder again to reconnect.");
    expect(html).toContain("Choose folder…");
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
  it("is hidden when no widget store is attached", () => {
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
