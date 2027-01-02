/* What the page is allowed to know about kept copies.
 *
 * Nothing here touches a disk: Rust owns the folder. These tests pin the half that decides
 * behaviour — which song is held, which address is played, that a held song is never fetched
 * twice, and that one refusal stops a run instead of fetching the rest and failing the same way.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  KeepStore,
  deleteMessage,
  type KeptSong,
  type StorageDescriptor,
} from "./store.svelte";
import type { Song } from "../subsonic";

const APP_STORAGE: StorageDescriptor = {
  mode: "app", label: "Inside the app", connected: true, canChoose: false, reason: "",
};
const IPHONE_APP: StorageDescriptor = { ...APP_STORAGE, canChoose: true };
const IPHONE_FOLDER: StorageDescriptor = {
  mode: "folder", label: "Music", connected: true, canChoose: true, reason: "",
};
const LOST_FOLDER: StorageDescriptor = {
  mode: "folder", label: "Music", connected: false, canChoose: true,
  reason: "Choose the folder again to reconnect.",
};

const KEPT: KeptSong = {
  id: "42",
  title: "A song",
  artist: "Someone",
  album: "Somewhere",
  coverArt: "cover-42",
  suffix: "mp3",
  bytes: 1_000,
  keptAt: 1,
};

function song(id: string, title = "A song"): Song {
  return { id, title, artist: "Someone", album: "Somewhere", suffix: "mp3" };
}

/** An invoke that answers each command from a table, and records what it was asked. */
function harness(answers: Record<string, unknown> = {}) {
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command in answers) {
      const answer = answers[command];
      return typeof answer === "function" ? (answer as (a?: unknown) => unknown)(args) : answer;
    }
    return undefined;
  });
  return { invoke, calls };
}

afterEach(() => {
  delete (globalThis as { __TAURI__?: unknown }).__TAURI__;
});

describe("the kept list", () => {
  it("reads the folder's index when it is attached", async () => {
    const { invoke, calls } = harness({ keep_list: [KEPT], keep_clear: null });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.rows).toHaveLength(1));
    expect(calls[0]?.command).toBe("keep_list");
    expect(keep.has("42")).toBe(true);
    expect(keep.bytes).toBe(1_000);
  });

  it("replaces its list from the index rather than merging into it", async () => {
    const { invoke } = harness({ keep_list: [KEPT] });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.rows).toHaveLength(1));
    keep.rows = [];
    await keep.refresh();
    expect(keep.rows).toHaveLength(1);
  });

  it("says it cannot keep anything when the shell has no keep commands", async () => {
    const invoke = vi.fn(async () => {
      throw new Error("keep_list is not a command");
    });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.error).toContain("keep_list"));
  });
});

describe("keeping a song", () => {
  it("sends the song's own fields with the account, then re-reads the index", async () => {
    // The folder's index is the truth: it is empty until the fetch has written the row.
    const held: KeptSong[] = [];
    const { invoke, calls } = harness({
      keep_list: () => held,
      keep_add: () => {
        held.push(KEPT);
        return KEPT;
      },
    });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.ready).toBe(true));

    const added = await keep.keep({ ...song("42"), coverArt: "cover-42" });

    const add = calls.find((call) => call.command === "keep_add");
    expect(add?.args).toEqual({
      accountId: "acct",
      song: { id: "42", title: "A song", artist: "Someone", album: "Somewhere", coverArt: "cover-42", suffix: "mp3" },
    });
    expect(added).toBe(true);
    expect(calls.filter((call) => call.command === "keep_list").length).toBeGreaterThan(1);
  });

  it("falls back to the album id when a song has no cover id of its own", async () => {
    const held: KeptSong[] = [];
    const { invoke, calls } = harness({
      keep_list: () => held,
      keep_add: () => null,
    });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.ready).toBe(true));

    await keep.keep({ ...song("43"), albumId: "al-9" });

    const add = calls.find((call) => call.command === "keep_add");
    expect(add?.args).toMatchObject({ song: { id: "43", coverArt: "al-9" } });
  });

  it("never fetches a song it already holds", async () => {
    const { invoke, calls } = harness({ keep_list: [KEPT] });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.rows).toHaveLength(1));

    expect(await keep.keep(song("42"))).toBe(true);
    expect(calls.some((call) => call.command === "keep_add")).toBe(false);
  });

  it("stops a run at the first refusal instead of fetching the rest", async () => {
    const { invoke, calls } = harness({
      keep_list: [],
      keep_add: () => {
        throw new Error("The song stopped early");
      },
    });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.ready).toBe(true));

    await keep.keepAll([song("1"), song("2"), song("3")]);

    expect(calls.filter((call) => call.command === "keep_add")).toHaveLength(1);
    expect(keep.error).toContain("stopped early");
  });

  it("reports a refusal instead of pretending the song is held", async () => {
    const { invoke } = harness({
      keep_list: [],
      keep_add: () => {
        throw new Error("The server sent no audio for that song");
      },
    });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.ready).toBe(true));

    expect(await keep.keep(song("9"))).toBe(false);
    expect(keep.has("9")).toBe(false);
    expect(keep.error).toContain("no audio");
  });
});

describe("playing a kept copy", () => {
  it("answers the loopback address for a song it holds", async () => {
    const { invoke } = harness({ keep_list: [KEPT], keep_source: "http://127.0.0.1:9/42" });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.rows).toHaveLength(1));

    expect(await keep.sourceFor("42")).toBe("http://127.0.0.1:9/42");
  });

  it("does not ask the shell at all about a song it does not hold", async () => {
    const { invoke, calls } = harness({ keep_list: [KEPT], keep_source: "http://127.0.0.1:9/42" });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.rows).toHaveLength(1));

    expect(await keep.sourceFor("99")).toBeNull();
    expect(calls.some((call) => call.command === "keep_source")).toBe(false);
  });

  it("falls back to the server when the held copy cannot be read", async () => {
    const { invoke } = harness({
      keep_list: [KEPT],
      keep_source: () => {
        throw new Error("the file is gone");
      },
    });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.rows).toHaveLength(1));

    expect(await keep.sourceFor("42")).toBeNull();
  });
});

describe("forgetting", () => {
  it("drops the row without re-reading the index", async () => {
    const { invoke, calls } = harness({ keep_list: [KEPT], keep_remove: null });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.rows).toHaveLength(1));

    await keep.forget("42");

    expect(calls.filter((call) => call.command === "keep_list")).toHaveLength(1);
    expect(calls.find((call) => call.command === "keep_remove")?.args).toEqual({ songId: "42" });
    expect(keep.rows).toHaveLength(0);
  });

  it("empties the folder and the list together", async () => {
    const { invoke } = harness({ keep_list: [KEPT], keep_clear: null });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.rows).toHaveLength(1));

    await keep.clear();

    expect(keep.rows).toHaveLength(0);
    expect(keep.bytes).toBe(0);
  });
});

describe("the progress event", () => {
  it("moves the bar for a fetch that is in flight", async () => {
    // A holder rather than a bare `let`: the handler is assigned inside a callback, and a
    // closure assignment is exactly what control-flow narrowing cannot see.
    const bridge: { handle: ((payload: unknown) => void) | null } = { handle: null };
    const listen = vi.fn(async (_event: string, handler: (payload: unknown) => void) => {
      bridge.handle = handler;
    });
    (globalThis as { __TAURI__?: unknown }).__TAURI__ = { event: { listen } };

    // A fetch that does not finish until the test says so. Held in an object for the same
    // reason as the event handler above: the callback assigns it, so narrowing cannot see it.
    const gate: { release: (() => void) | null } = { release: null };
    const invoke = vi.fn(async (command: string) => {
      if (command === "keep_add") await new Promise<void>((done) => (gate.release = done));
      return command === "keep_list" ? [] : null;
    });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    const running = keep.keep(song("42"));

    await vi.waitFor(() => expect(keep.keeping("42")).toBe(true));
    bridge.handle?.({ id: "42", received: 512, total: 1024 });
    expect(keep.progress["42"]).toEqual({ received: 512, total: 1024 });

    gate.release?.();
    await running;
    expect(keep.progress["42"]).toBeUndefined();
    expect(listen).toHaveBeenCalledWith("hl:keep", expect.any(Function));
  });

  it("ignores a straggler for a fetch that already finished", async () => {
    const bridge: { handle: ((payload: unknown) => void) | null } = { handle: null };
    (globalThis as { __TAURI__?: unknown }).__TAURI__ = {
      event: {
        listen: async (_event: string, handler: (payload: unknown) => void) => {
          bridge.handle = handler;
        },
      },
    };
    const keep = new KeepStore();
    keep.attach(vi.fn(async (command: string) => (command === "keep_list" ? [] : null)), "acct");

    bridge.handle?.({ id: "42", received: 10, total: 10 });
    expect(keep.progress["42"]).toBeUndefined();
  });
});

it("serializes overlapping collection/song downloads and shares duplicate requests", async () => {
  const held: KeptSong[]=[];
  let finishFirst!: () => void;
  let concurrent=0, maxConcurrent=0;
  const invoke=vi.fn(async(command: string,args?: Record<string,unknown>)=>{
    if(command==="keep_list")return [...held];
    if(command!=="keep_add")return null;
    const entry=args?.song as KeptSong;
    maxConcurrent=Math.max(maxConcurrent,++concurrent);
    if(entry.id==="1")await new Promise<void>(resolve=>{finishFirst=resolve;});
    held.push({...entry,bytes:100,keptAt:1});concurrent--;
    return entry;
  });
  const keep=new KeepStore();keep.attach(invoke,"acct");await keep.refresh();
  const one=keep.keep(song("1")),duplicate=keep.keep(song("1")),two=keep.keep(song("2"));
  await vi.waitFor(()=>expect(invoke.mock.calls.filter(([command])=>command==="keep_add")).toHaveLength(1));
  finishFirst();
  expect(await Promise.all([one,duplicate,two])).toEqual([true,true,true]);
  expect(maxConcurrent).toBe(1);
  expect(held.map(row=>row.id)).toEqual(["1","2"]);
});

describe("kept storage", () => {
  it("reads the storage descriptor when it is attached, without asking for a path", async () => {
    const { invoke, calls } = harness({ keep_list: [], keep_storage_get: IPHONE_APP });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.storage.canChoose).toBe(true));
    const call = calls.find((entry) => entry.command === "keep_storage_get");
    expect(call?.args).toBeUndefined();
    expect(keep.storage).toEqual(IPHONE_APP);
  });

  it("falls back to app storage with no picker on an older shell", async () => {
    const invoke = vi.fn(async (command: string) => {
      if (command === "keep_list") return [];
      throw new Error(`${command} is not a command`);
    });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(callsOf(invoke)).toContain("keep_storage_get"));
    expect(keep.storage).toEqual(APP_STORAGE);
    expect(await keep.chooseStorage()).toBe(false);
  });

  it("updates the descriptor after choosing a folder, with no arguments", async () => {
    const { invoke, calls } = harness({
      keep_list: [], keep_storage_get: IPHONE_APP, keep_storage_choose: IPHONE_FOLDER,
    });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.storage.canChoose).toBe(true));

    expect(await keep.chooseStorage()).toBe(true);

    expect(calls.find((entry) => entry.command === "keep_storage_choose")?.args).toBeUndefined();
    expect(keep.storage).toEqual(IPHONE_FOLDER);
  });

  it("reports progress while kept songs move into a chosen folder and clears it after", async () => {
    const listeners = new Map<string, (payload: unknown) => void>();
    (globalThis as { __TAURI__?: unknown }).__TAURI__ = {
      event: {
        listen: async (event: string, handler: (payload: unknown) => void) => {
          listeners.set(event, handler);
        },
      },
    };
    const gate: { release: (() => void) | null } = { release: null };
    const { invoke } = harness({
      keep_list: [],
      keep_storage_get: IPHONE_APP,
      keep_storage_choose: () => new Promise((resolve) => {
        gate.release = () => resolve(IPHONE_FOLDER);
      }),
    });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.storage.canChoose).toBe(true));

    const choosing = keep.chooseStorage();
    expect(keep.storageBusy).toBe(true);
    expect(keep.storageMovingFrom).toBe("app");
    listeners.get("hl:keep-storage")?.({ done: 1, total: 2 });
    expect(keep.storageMove).toEqual({ done: 1, total: 2 });

    gate.release?.();
    expect(await choosing).toBe(true);
    expect(keep.storageBusy).toBe(false);
    expect(keep.storageMove).toBeNull();
    expect(keep.storageMovingFrom).toBe("");
  });

  it("keeps the previous descriptor when the picker is cancelled or fails", async () => {
    let next: unknown = IPHONE_APP;
    let fail = false;
    const { invoke } = harness({
      keep_list: [], keep_storage_get: IPHONE_APP,
      keep_storage_choose: () => {
        if (fail) throw new Error("The folder picker is unavailable.");
        return next;
      },
    });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.storage.canChoose).toBe(true));

    expect(await keep.chooseStorage()).toBe(false);
    expect(keep.storage).toEqual(IPHONE_APP);

    fail = true;
    expect(await keep.chooseStorage()).toBe(false);
    expect(keep.storage).toEqual(IPHONE_APP);
    expect(keep.storageError).toContain("picker is unavailable");
  });

  it("loads a lost folder descriptor without pretending it is connected", async () => {
    const { invoke } = harness({ keep_list: [], keep_storage_get: LOST_FOLDER });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.storage).toEqual(LOST_FOLDER));
    expect(keep.storage.connected).toBe(false);
    expect(keep.storage.reason).toBe("Choose the folder again to reconnect.");
  });

  it("does not call the picker on a build that cannot choose", async () => {
    const { invoke, calls } = harness({ keep_list: [], keep_storage_get: APP_STORAGE });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(callsOf(invoke)).toContain("keep_storage_get"));
    expect(await keep.chooseStorage()).toBe(false);
    expect(calls.some((entry) => entry.command === "keep_storage_choose")).toBe(false);
  });
});

describe("the first keep in app storage on iPhone", () => {
  function iphoneHarness(descriptor: StorageDescriptor = IPHONE_APP, choose: unknown = IPHONE_FOLDER) {
    const held: KeptSong[] = [];
    const harnessed = harness({
      keep_list: () => [...held],
      keep_storage_get: descriptor,
      keep_storage_choose: choose,
      keep_add: (args?: unknown) => {
        const song = (args as { song: KeptSong }).song;
        const row = { ...song, bytes: 100, keptAt: 1 };
        held.push(row);
        return row;
      },
    });
    return { ...harnessed, held };
  }

  it("asks where to save before keep_add and proceeds once the person keeps inside the app", async () => {
    const { invoke, calls } = iphoneHarness();
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.storage.canChoose).toBe(true));
    expect(keep.needsFirstKeepChoice).toBe(true);

    const first = keep.keep(song("42"));
    await vi.waitFor(() => expect(keep.storagePrompt).toBe(true));
    expect(calls.some((entry) => entry.command === "keep_add")).toBe(false);

    keep.keepInsideAppForNow();
    expect(await first).toBe(true);
    expect(calls.filter((entry) => entry.command === "keep_add")).toHaveLength(1);
    expect(keep.storagePrompt).toBe(false);

    // Later keeps in the same session do not ask again.
    expect(await keep.keep(song("43"))).toBe(true);
    expect(keep.storagePrompt).toBe(false);
    expect(calls.filter((entry) => entry.command === "keep_add")).toHaveLength(2);
  });

  it("chooses a folder from the question and keeps the song there", async () => {
    const { invoke, calls } = iphoneHarness();
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.storage.canChoose).toBe(true));

    const first = keep.keep(song("42"));
    await vi.waitFor(() => expect(keep.storagePrompt).toBe(true));
    expect(await keep.chooseForFirstKeep()).toBe(true);
    expect(await first).toBe(true);

    expect(keep.storage).toEqual(IPHONE_FOLDER);
    expect(keep.storagePrompt).toBe(false);
    expect(calls.filter((entry) => entry.command === "keep_add")).toHaveLength(1);
  });

  it("holds the keep back when the folder picker is cancelled, and asks again next time", async () => {
    let choice: unknown = IPHONE_APP;
    const { invoke, calls } = iphoneHarness(IPHONE_APP, () => choice);
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.storage.canChoose).toBe(true));

    const first = keep.keep(song("42"));
    await vi.waitFor(() => expect(keep.storagePrompt).toBe(true));
    expect(await keep.chooseForFirstKeep()).toBe(false);
    expect(keep.storagePrompt).toBe(true); // still open, so the person can decide
    expect(keep.storage.mode).toBe("app");

    keep.cancelStoragePrompt();
    expect(await first).toBe(false);
    expect(keep.storagePrompt).toBe(false);
    expect(keep.promptCancelled).toBe(true);
    expect(calls.some((entry) => entry.command === "keep_add")).toBe(false);

    choice = IPHONE_FOLDER;
    const second = keep.keep(song("42"));
    await vi.waitFor(() => expect(keep.storagePrompt).toBe(true));
    expect(await keep.chooseForFirstKeep()).toBe(true);
    expect(await second).toBe(true);
    expect(keep.storage).toEqual(IPHONE_FOLDER);
  });

  it("does not ask when storage is a connected folder or the build is not iPhone", async () => {
    for (const descriptor of [IPHONE_FOLDER, APP_STORAGE]) {
      const { invoke, calls } = iphoneHarness(descriptor, descriptor);
      const keep = new KeepStore();
      keep.attach(invoke, "acct");
      await vi.waitFor(() => expect(callsOf(invoke)).toContain("keep_storage_get"));
      await vi.waitFor(() => expect(keep.storage).toEqual(descriptor));
      expect(keep.needsFirstKeepChoice).toBe(false);
      expect(await keep.keep(song("42"))).toBe(true);
      expect(keep.storagePrompt).toBe(false);
      expect(calls.some((entry) => entry.command === "keep_storage_choose")).toBe(false);
    }
  });
});

describe("delete confirmation", () => {
  it("builds the sentence with the count and where the files live", () => {
    expect(deleteMessage(1, { mode: "app", label: "Inside the app" }))
      .toBe("Remove 1 downloaded song from this device?");
    expect(deleteMessage(2, { mode: "app", label: "Inside the app" }))
      .toBe("Remove 2 downloaded songs from this device?");
    expect(deleteMessage(1, { mode: "folder", label: "Music" }))
      .toBe("Delete 1 downloaded song from 「Music」? This removes the file from Files.");
    expect(deleteMessage(3, { mode: "folder", label: "Music" }))
      .toBe("Delete 3 downloaded songs from 「Music」? This removes the files from Files.");
  });

  it("asks before removing one and leaves the row alone when cancelled", async () => {
    const { invoke, calls } = harness({
      keep_list: [KEPT], keep_storage_get: IPHONE_FOLDER, keep_remove: null,
    });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.rows).toHaveLength(1));

    keep.requestDelete("one", ["42"]);

    expect(keep.pendingDelete).toMatchObject({
      kind: "one", ids: ["42"], mode: "folder", label: "Music", confirmLabel: "Delete",
    });
    expect(keep.pendingDelete?.message)
      .toBe("Delete 1 downloaded song from 「Music」? This removes the file from Files.");
    expect(calls.some((entry) => entry.command === "keep_remove")).toBe(false);

    keep.cancelDelete();
    expect(keep.pendingDelete).toBeNull();
    expect(keep.rows).toHaveLength(1);
  });

  it("removes only after confirming and reports what was removed", async () => {
    const { invoke, calls } = harness({
      keep_list: [KEPT], keep_storage_get: IPHONE_APP, keep_remove: null,
    });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.rows).toHaveLength(1));

    keep.requestDelete("one", ["42"]);
    expect(keep.pendingDelete?.message).toBe("Remove 1 downloaded song from this device?");
    expect(keep.pendingDelete?.confirmLabel).toBe("Remove");

    const removed = await keep.confirmDelete();

    expect(removed.map((row) => row.id)).toEqual(["42"]);
    expect(calls.find((entry) => entry.command === "keep_remove")?.args).toEqual({ songId: "42" });
    expect(keep.rows).toHaveLength(0);
    expect(keep.pendingDelete).toBeNull();
  });

  it("asks before clearing all, counting every kept song", async () => {
    const second: KeptSong = { ...KEPT, id: "43", title: "Another" };
    const { invoke, calls } = harness({
      keep_list: [KEPT, second], keep_storage_get: IPHONE_FOLDER, keep_clear: null,
      keep_remove: null,
    });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.rows).toHaveLength(2));

    keep.requestDelete("all", []);
    expect(keep.pendingDelete).toMatchObject({ kind: "all", ids: ["42", "43"], mode: "folder" });
    expect(keep.pendingDelete?.message)
      .toBe("Delete 2 downloaded songs from 「Music」? This removes the files from Files.");
    expect(calls.some((entry) => entry.command === "keep_clear")).toBe(false);

    const removed = await keep.confirmDelete();
    expect(removed.map((row) => row.id)).toEqual(["42", "43"]);
    expect(calls.some((entry) => entry.command === "keep_clear")).toBe(true);
    expect(keep.rows).toHaveLength(0);
  });

  it("ignores ids that are not kept and asks for nothing", async () => {
    const { invoke } = harness({ keep_list: [KEPT], keep_storage_get: IPHONE_APP });
    const keep = new KeepStore();
    keep.attach(invoke, "acct");
    await vi.waitFor(() => expect(keep.rows).toHaveLength(1));

    keep.requestDelete("selected", ["42", "nope"]);
    expect(keep.pendingDelete?.ids).toEqual(["42"]);
    keep.cancelDelete();
    keep.requestDelete("selected", ["nope"]);
    expect(keep.pendingDelete).toBeNull();
  });
});

function callsOf(invoke: ReturnType<typeof vi.fn>): string[] {
  return invoke.mock.calls.map(([command]) => String(command));
}

describe("keeping newly starred songs on this device", () => {
  const STORAGE_KEY = "hl.player.keep.auto.v1.acct-a";

  class MemoryStorage {
    values = new Map<string, string>();
    getItem(key: string) { return this.values.get(key) ?? null; }
    setItem(key: string, value: string) { this.values.set(key, value); }
    removeItem(key: string) { this.values.delete(key); }
    clear() { this.values.clear(); }
  }

  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it("is off by default, persists per account, and never leaks between accounts", async () => {
    const storage = new MemoryStorage();
    (globalThis as unknown as { localStorage: unknown }).localStorage = storage;
    const { invoke } = harness({ keep_list: [], keep_storage_get: APP_STORAGE });
    const keep = new KeepStore();
    keep.attach(invoke, "acct-a");
    expect(keep.autoKeep).toBe(false);
    keep.setAutoKeep(true);
    expect(keep.autoKeep).toBe(true);
    expect(storage.getItem(STORAGE_KEY)).toBe("true");

    keep.attach(invoke, "acct-b");
    expect(keep.autoKeep).toBe(false);
    keep.attach(invoke, "acct-a");
    expect(keep.autoKeep).toBe(true);

    keep.setAutoKeep(true);
    keep.detach();
    expect(keep.autoKeep).toBe(false);
  });

  it("keeps a newly starred song only while enabled and leaves it alone when off", async () => {
    const held: KeptSong[] = [];
    const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
    const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      calls.push({ command, args });
      if (command === "keep_list") return [...held];
      if (command === "keep_add") {
        const entry = args?.song as KeptSong;
        held.push({ ...entry, bytes: 1_000, keptAt: 1 });
        return null;
      }
      if (command === "keep_storage_get") return APP_STORAGE;
      return null;
    });
    const keep = new KeepStore();
    keep.attach(invoke, "acct-a");
    await keep.refresh();

    expect(await keep.autoKeepSong(song("off-song"))).toBe(false);
    expect(calls.some((call) => call.command === "keep_add")).toBe(false);

    keep.setAutoKeep(true);
    expect(await keep.autoKeepSong(song("new-song", "New song"))).toBe(true);
    expect(keep.has("new-song")).toBe(true);
    expect(calls.find((call) => call.command === "keep_add")?.args?.accountId).toBe("acct-a");
    expect(calls.some((call) => call.command === "keep_remove" || call.command === "keep_clear")).toBe(false);

    const adds = calls.filter((call) => call.command === "keep_add").length;
    expect(await keep.autoKeepSong(song("new-song", "New song"))).toBe(true);
    expect(calls.filter((call) => call.command === "keep_add")).toHaveLength(adds);
  });

  it("does not keep a song after moving to another account", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const calls: string[] = [];
    const invoke = vi.fn(async (command: string) => {
      calls.push(command);
      if (command === "keep_list") return [];
      if (command === "keep_storage_get") return APP_STORAGE;
      if (command === "keep_add") await pending;
      return null;
    });
    const keep = new KeepStore();
    keep.attach(invoke, "acct-a");
    await keep.refresh();
    keep.setAutoKeep(true);
    const keeping = keep.autoKeepSong(song("1"));
    await vi.waitFor(() => expect(calls).toContain("keep_add"));
    keep.attach(invoke, "acct-b");
    release();
    expect(await keeping).toBe(false);
    expect(keep.autoKeep).toBe(false);
  });
});
