/* Which transport a session uses, and what crosses to the native side.
 *
 * The property worth pinning is not "the native path works" — that needs a real build — but the
 * shape of the conversation: a native session stores the secret and never asks for it back, a
 * server that refuses token authentication is rebound with the password form rather than re-sent
 * the secret from the page, and a shell without the commands still talks to the server through
 * `fetch`.
 */

import { describe, expect, it, vi } from "vitest";
import type { AudioEngine } from "../player/engine";
import type { Vault } from "../accounts/vault";
import type { InvokeLike } from "../subsonic/transport";

// The account list is the browser's; a node test has none.
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: () => null,
  setItem: () => {},
};

const engine: AudioEngine = {
  kind: "web",
  ownsQueue: false,
  setSource: () => {},
  play: () => {},
  pause: () => {},
  seekFraction: () => {},
  setVolume: () => {},
  setMuted: () => {},
  destroy: () => {},
};

const { PlayerStore } = await import("../player/store.svelte");
const { Session } = await import("./session.svelte");
const { Library } = await import("../library/store.svelte");

const OK = { "subsonic-response": { status: "ok", version: "1.16.1", type: "navidrome" } };

function refused(code: number) {
  return {
    "subsonic-response": {
      status: "failed",
      version: "1.16.1",
      error: { code, message: "the server said no" },
    },
  };
}

type Recorded = [string, Record<string, unknown>];

function fakeVault() {
  const cells = new Map<string, string>();
  const get = vi.fn(async (account: string) => cells.get(account) ?? null);
  const put = vi.fn(async (account: string, secret: string) => {
    cells.set(account, secret);
    return "keychain" as const;
  });
  const forget = vi.fn(async (account: string) => {
    cells.delete(account);
  });
  const vault: Vault = { mode: "keychain", get, put, forget };
  return { vault, get, put, forget };
}

function fakeInvoke(answer: (command: string, args: Record<string, unknown>) => unknown) {
  const calls: Recorded[] = [];
  const invoke: InvokeLike = async (command, args) => {
    calls.push([command, args ?? {}]);
    return answer(command, args ?? {});
  };
  return { invoke, calls };
}

const SIGN_IN = { server: "https://music.example.com", username: "alex", password: "hunter2" };

/** The account list a previous session would have left in the window. */
function storedAccount(document: unknown): void {
  (globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: () => JSON.stringify(document),
    setItem: () => {},
  };
}

describe("a session with native networking", () => {
  it("leaves an already saved account's secret alone when a fresh sign-in fails", async () => {
    // A person retypes their password and gets it wrong. The account that was working must not
    // be erased by the attempt.
    storedAccount({
      version: 1,
      // A saved account nobody is signed in to: the state after closing the window.
      activeId: null,
      accounts: [
        {
          id: "acc-old",
          server: "https://music.example.com",
          username: "alex",
          label: "music.example.com",
          form: "token",
          added: "2026-11-01T00:00:00.000Z",
        },
      ],
    });

    const store = fakeVault();
    const { invoke } = fakeInvoke((command) => (command === "subsonic_request" ? refused(40) : undefined));
    const session = new Session(new PlayerStore(engine), { vault: store.vault, invoke });

    expect(await session.connect(SIGN_IN)).toBe(false);

    expect(store.forget).not.toHaveBeenCalled();
    expect(session.records.map((record) => record.id)).toEqual(["acc-old"]);
    // Back to the browser's own store for the rest of the file.
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: () => null,
      setItem: () => {},
    };
  });

  it("says which store the secret is really in, not the one it hoped for", async () => {
    /* A machine with no Secret Service is the case this pins: the shell's `mode` says
       "keychain" because a native build usually has one, and only the probe (and a real write)
       knows better. The screen prints this, so it must be the measured answer. */
    const store = fakeVault();
    const measured = { ...store.vault, probe: async () => "memory" as const };
    const putMemory = vi.fn(async () => "memory" as const);
    const { invoke } = fakeInvoke(() => OK);
    const session = new Session(new PlayerStore(engine), {
      vault: { ...measured, put: putMemory },
      invoke,
    });

    await vi.waitFor(() => expect(session.vaultMode).toBe("memory"));
    expect(await session.connect(SIGN_IN)).toBe(true);
    expect(session.vaultMode).toBe("memory");
  });

  it("keeps the sign-in form off the screen while the saved account is re-connecting", async () => {
    /* A launch re-connecting a saved account is not a sign-in, and the shell draws its form for
       anything that is not `ready`. That made every launch open on a login wall — through a
       tunnel the ping alone is long enough to read it — even when the session was about to
       succeed. `restoring` is the flag the shell reads instead. */
    storedAccount({
      version: 1,
      activeId: "acc-1",
      accounts: [
        {
          id: "acc-1",
          server: "https://music.example.com",
          username: "alex",
          label: "music.example.com",
          form: "token",
          added: "2026-11-01T00:00:00.000Z",
        },
      ],
    });

    let release!: () => void;
    const answered = new Promise<void>((resolve) => (release = resolve));
    const { invoke } = fakeInvoke(() => OK);
    const slow: InvokeLike = async (command, args) => {
      if (command === "subsonic_request") await answered;
      return invoke(command, args);
    };
    const session = new Session(new PlayerStore(engine), {
      vault: fakeVault().vault,
      invoke: slow,
    });

    const boot = session.restore();

    // Mid-boot: the shell draws the app, never the form.
    expect(session.restoring).toBe(true);
    expect(session.status).toBe("connecting");

    release();
    await boot;

    expect(session.restoring).toBe(false);
    expect(session.status).toBe("ready");
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: () => null,
      setItem: () => {},
    };
  });

  it("binds the account and never reads the secret back", async () => {
    const store = fakeVault();
    const { invoke, calls } = fakeInvoke(() => OK);
    const session = new Session(new PlayerStore(engine), { vault: store.vault, invoke });

    expect(await session.connect(SIGN_IN)).toBe(true);

    expect(calls.map(([command]) => command)).toEqual(["subsonic_bind", "subsonic_request"]);
    // The password went into the vault and no further.
    expect(store.put).toHaveBeenCalled();
    expect(store.get).not.toHaveBeenCalled();
    expect(JSON.stringify(calls)).not.toContain("hunter2");
    expect(session.client?.transport.kind).toBe("native");
  });

  it("hands the client to the browsable library, and takes it back on sign-out", async () => {
    // The defect this pins, found by running the first build against a real server: the player
    // was attached to the session's client and the library was not, so connecting succeeded,
    // the shell appeared, and every wall stayed empty — silently, because `loadAlbums` returns
    // early when it has no server. Both are bound together now, and sign-out unbinds both.
    const store = fakeVault();
    const { invoke } = fakeInvoke(() => OK);
    const library = new Library();
    const session = new Session(new PlayerStore(engine), { vault: store.vault, invoke, library });

    expect(library.ready).toBe(false);
    expect(await session.connect(SIGN_IN)).toBe(true);
    expect(library.ready).toBe(true);
    expect(session.client).not.toBeNull();

    await session.signOut();
    expect(library.ready).toBe(false);
    expect(library.albums).toEqual([]);
  });

  it("forgets a saved account: the record, the secret and its binding", async () => {
    /* The connect screen lists every saved server and, until now, could only add to that list:
       a wrong address was there for good and failed on every tap. The screen can drop one, so
       this is the half that has to actually drop it — record, keychain entry and native
       binding — rather than hide the row and leave the secret behind. */
    const store = fakeVault();
    const { invoke, calls } = fakeInvoke(() => OK);
    const session = new Session(new PlayerStore(engine), { vault: store.vault, invoke });

    expect(await session.connect(SIGN_IN)).toBe(true);
    const id = session.records[0]?.id;
    expect(id).toBeTruthy();
    calls.length = 0;

    await session.forget(id as string);

    expect(session.records).toEqual([]);
    expect(store.forget).toHaveBeenCalledWith(id);
    expect(calls.map(([command]) => command)).toContain("subsonic_unbind");
    // Signed out of the account it just forgot, rather than left holding its library.
    expect(session.server).toBeNull();
    expect(session.status).toBe("idle");
  });

  it("reports a native refusal as a failed sign-in instead of throwing at the caller", async () => {
    // The keychain refused, or the account vanished between launches. The connect screen shows
    // the reason; it does not get an unhandled rejection.
    const store = fakeVault();
    const invoke: InvokeLike = async () => {
      throw { kind: "config", status: null, message: "The keychain has no password for that account" };
    };
    const session = new Session(new PlayerStore(engine), { vault: store.vault, invoke });

    expect(await session.connect(SIGN_IN)).toBe(false);
    expect(session.status).toBe("error");
    expect(session.error).toContain("keychain");
  });

  it("binds again with the password form when the server refuses a token", async () => {
    const store = fakeVault();
    let pings = 0;
    const { invoke, calls } = fakeInvoke((command) => {
      if (command !== "subsonic_request") return undefined;
      pings += 1;
      return pings === 1 ? refused(41) : OK;
    });
    const session = new Session(new PlayerStore(engine), { vault: store.vault, invoke });

    expect(await session.connect(SIGN_IN)).toBe(true);

    const forms = calls.filter(([command]) => command === "subsonic_bind").map(([, args]) => args["form"]);
    expect(forms).toEqual(["token", "password"]);
    expect(session.active?.form).toBe("password");
  });

  it("reconnects to a saved account without the page holding the secret", async () => {
    const store = fakeVault();
    const { invoke } = fakeInvoke(() => OK);
    const session = new Session(new PlayerStore(engine), { vault: store.vault, invoke });
    await session.connect(SIGN_IN);
    const id = session.activeId!;

    await session.signOut();
    store.get.mockClear();
    expect(await session.activate(id)).toBe(true);

    expect(store.get).not.toHaveBeenCalled();
    expect(session.client?.transport.kind).toBe("native");
  });
});

describe("standalone device mode", () => {
  function memoryStorage(initial: Record<string, string> = {}) {
    const cells = new Map(Object.entries(initial));
    const storage = {
      getItem: (key: string) => cells.get(key) ?? null,
      setItem: (key: string, value: string) => void cells.set(key, String(value)),
      removeItem: (key: string) => void cells.delete(key),
    };
    (globalThis as unknown as { localStorage: unknown }).localStorage = storage;
    return { cells, storage };
  }

  function resetStorage(): void {
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: () => null,
      setItem: () => {},
    };
  }

  const SAVED = {
    version: 1,
    activeId: "acc-1",
    accounts: [
      {
        id: "acc-1",
        server: "https://music.example.com",
        username: "alex",
        label: "music.example.com",
        form: "token",
        added: "2026-11-01T00:00:00.000Z",
      },
    ],
  };

  it("remembers On this device and does not auto-open a saved account", async () => {
    memoryStorage({ "hl:mode": "standalone" });
    const { invoke, calls } = fakeInvoke(() => OK);
    const session = new Session(new PlayerStore(engine), {
      vault: fakeVault().vault,
      invoke,
    });

    expect(session.standalone).toBe(true);
    await session.restore();
    expect(session.status).toBe("idle");
    expect(session.server).toBeNull();
    expect(calls).toEqual([]);
    resetStorage();
  });

  it("hides Connect auto-open even with a saved account when standalone was remembered", async () => {
    const storage = memoryStorage();
    const stored = {
      getItem: (key: string) => (key === "hl:mode" ? "standalone" : JSON.stringify(SAVED)),
      setItem: storage.storage.setItem,
      removeItem: storage.storage.removeItem,
    };
    (globalThis as unknown as { localStorage: unknown }).localStorage = stored;
    const { invoke, calls } = fakeInvoke(() => OK);
    const session = new Session(new PlayerStore(engine), {
      vault: fakeVault().vault,
      invoke,
    });

    expect(session.standalone).toBe(true);
    expect(session.records).toHaveLength(1);
    await session.restore();
    expect(session.status).toBe("idle");
    expect(calls).toEqual([]);
    resetStorage();
  });

  it("writes the preference when entering standalone and clears it when leaving", () => {
    const { cells, storage } = memoryStorage();
    const session = new Session(new PlayerStore(engine), {
      vault: fakeVault().vault,
      invoke: fakeInvoke(() => OK).invoke,
    });

    expect(session.standalone).toBe(false);
    session.enterStandalone();
    expect(session.standalone).toBe(true);
    expect(cells.get("hl:mode")).toBe("standalone");

    // A new launch reads the same preference back.
    const reloaded = new Session(new PlayerStore(engine), {
      vault: fakeVault().vault,
      invoke: fakeInvoke(() => OK).invoke,
    });
    expect(reloaded.standalone).toBe(true);

    session.leaveStandalone();
    expect(session.standalone).toBe(false);
    expect(cells.has("hl:mode")).toBe(false);
    expect(storage.getItem("hl:mode")).toBeNull();
    resetStorage();
  });

  it("clears the remembered standalone preference when Connect is chosen", async () => {
    const { cells } = memoryStorage({ "hl:mode": "standalone" });
    const session = new Session(new PlayerStore(engine), {
      vault: fakeVault().vault,
      invoke: fakeInvoke(() => OK).invoke,
    });
    expect(session.standalone).toBe(true);

    expect(await session.connect(SIGN_IN)).toBe(true);
    expect(session.standalone).toBe(false);
    expect(cells.has("hl:mode")).toBe(false);
    resetStorage();
  });

  it("clears the preference safely when storage has no removeItem", () => {
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: () => "standalone",
      setItem: () => {},
    };
    const session = new Session(new PlayerStore(engine), {
      vault: fakeVault().vault,
      invoke: fakeInvoke(() => OK).invoke,
    });
    expect(session.standalone).toBe(true);
    expect(() => session.leaveStandalone()).not.toThrow();
    expect(session.standalone).toBe(false);
    resetStorage();
  });
});

describe("a session without the native commands", () => {
  it("falls back to fetch rather than refusing to play", async () => {
    const store = fakeVault();
    // A build that predates the commands answers with Tauri's "command not found".
    const invoke: InvokeLike = async () => {
      throw new Error("Command subsonic_bind not found");
    };
    const fetch = vi.fn(async () => new Response(JSON.stringify(OK), { status: 200 }));

    const session = new Session(new PlayerStore(engine), { vault: store.vault, invoke, fetch });

    expect(await session.connect(SIGN_IN)).toBe(true);
    expect(session.client?.transport.kind).toBe("web");
    expect(fetch).toHaveBeenCalled();

    // Restoring is where this path's cost shows: with no native side to read the vault, the page
    // has to ask for the secret itself.
    const id = session.activeId!;
    await session.signOut();
    store.get.mockClear();
    expect(await session.activate(id)).toBe(true);
    expect(store.get).toHaveBeenCalledWith(id);
  });
});
describe("a launch with no connection", () => {
  it.each(["unreachable", "rate-limited"])("opens kept music when the server is %s", async (failure) => {
    storedAccount({
      version: 1,
      activeId: "acc-1",
      accounts: [
        {
          id: "acc-1",
          server: "https://music.example.com",
          username: "alex",
          label: "music.example.com",
          form: "token",
          added: "2026-11-01T00:00:00.000Z",
        },
      ],
    });

    const store = fakeVault();
    await store.vault.put("acc-1", "hunter2");

    const snapshot = JSON.stringify({
      version: 1,
      savedAt: 11,
      listType: "alphabeticalByName",
      albums: [{ id: "c1", name: "Cached Album" }],
      albumsDone: false,
      artists: [],
      playlists: [],
      songs: [],
      starred: { artists: [], albums: [], songs: [] },
      starredIds: [],
    });

    const { invoke } = fakeInvoke((command) => {
      if (command === "cache_get") return snapshot;
      if (command === "keep_list") return [{id: "held-1", title: "Held song", artist: "Artist", album: "Album", suffix: "mp3", bytes: 100, keptAt: 1}];
      if (command === "keep_source") return "http://127.0.0.1:1234/held-1";
      if (command === "subsonic_source") throw new Error("Remote audio must not be requested");
      if (command === "subsonic_request") {
        if (failure === "rate-limited") return {
          "subsonic-response": {status: "failed", error: {code: 10, message: "Rate limit exceeded"}}
        };
        throw new Error("Could not reach the server");
      }
      return undefined;
    });

    const library = new Library();
    const audio = {...engine, setSource: vi.fn(), play: vi.fn()};
    const player = new PlayerStore(audio);
    const { KeepStore } = await import("../keep/store.svelte");
    const keep = new KeepStore();
    const session = new Session(player, { vault: store.vault, invoke, library });

    await session.restore();

    expect(session.status).toBe("ready");
    expect(session.offline).toBe(true);
    await vi.waitFor(() => expect(library.albums.map((entry) => entry.id)).toEqual(["c1"]));

    // The same wiring App.svelte installs after restore: playing needs only the
    // local kept index and loopback source, even if every server request fails.
    keep.attach(invoke, session.activeId!);
    player.useLocalSource(id => keep.sourceFor(id));
    await vi.waitFor(() => expect(keep.has("held-1")).toBe(true));
    await player.playQueue([{id: "held-1", title: "Held song"}]);
    expect(audio.setSource).toHaveBeenLastCalledWith("http://127.0.0.1:1234/held-1");
    expect(audio.play).toHaveBeenCalled();

    // Back to the browser's own store for the rest of the file.
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: () => null,
      setItem: () => {},
    };
  });

  it("restores the current song's cached artwork without asking the network", async () => {
    const account = { id: "acc-cover", server: SIGN_IN.server, username: SIGN_IN.username,
      label: "Server", form: "token", added: "2026-12-19" };
    const track = { id: "song", title: "Held song", coverArt: "cover" };
    const storage = new Map([
      ["hl.player.accounts", JSON.stringify({ version: 1, activeId: account.id, accounts: [account] })],
      ["hl.player.queue.v1", JSON.stringify({ server: account.server, queue: [track], order: [0], index: 0 })],
    ]);
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    };
    const vault = fakeVault();
    await vault.vault.put(account.id, "secret");
    const { invoke, calls } = fakeInvoke((command) => {
      if (command === "art_cached") return "data:image/png;base64,AA==";
      if (command === "subsonic_request") throw new Error("Offline");
      return null;
    });
    const library = new Library();
    const player = new PlayerStore(engine);
    const session = new Session(player, { vault: vault.vault, invoke, library });

    await session.restore();
    expect(player.track?.title).toBe(track.title);
    await vi.waitFor(() => expect(player.cover).toBe("data:image/png;base64,AA=="));
    expect(calls.some(([command]) => command === "subsonic_cover" || command === "art_keep")).toBe(false);
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: () => null, setItem: () => {},
    };
  });

  it("still refuses when the server answers and says no", async () => {
    storedAccount({
      version: 1,
      activeId: "acc-2",
      accounts: [
        {
          id: "acc-2",
          server: "https://music.example.com",
          username: "alex",
          label: "music.example.com",
          form: "token",
          added: "2026-11-01T00:00:00.000Z",
        },
      ],
    });

    const store = fakeVault();
    await store.vault.put("acc-2", "hunter2");
    const { invoke } = fakeInvoke((command) => (command === "subsonic_request" ? refused(40) : undefined));

    const library = new Library();
    const session = new Session(new PlayerStore(engine), { vault: store.vault, invoke, library });

    await session.restore();

    // A wrong password is a real problem and must not be dressed up as "offline".
    expect(session.offline).toBe(false);
    expect(session.status).toBe("error");

    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: () => null,
      setItem: () => {},
    };
  });
});

describe("what this device is called", () => {
  /* A phone signs in as a device: `username` is `hl_…`, an id the server minted, and the header
     chip printed it raw ("Signed in as hl_9f2c4a…"). The site can show a member's name because a
     member is a person; here the name has to be asked for and kept with the account. */
  function withStoredName(): { written: () => string; session: InstanceType<typeof Session> } {
    let stored = "";
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: () =>
        JSON.stringify({
          version: 1,
          activeId: "acc-1",
          accounts: [
            {
              id: "acc-1",
              server: "https://music.example.com",
              username: "hl_9f2c4a1b",
              label: "music.example.com",
              form: "password",
              added: "2026-11-01T00:00:00.000Z",
            },
          ],
        }),
      setItem: (_key: string, value: string) => {
        stored = value;
      },
    };
    const session = new Session(new PlayerStore(engine), {
      vault: fakeVault().vault,
      invoke: null,
    });
    return { written: () => stored, session };
  }

  it("starts empty, so the fallback is the server's own name and not a device id", () => {
    const { session } = withStoredName();
    expect(session.active?.username).toBe("hl_9f2c4a1b");
    expect(session.active?.name).toBeUndefined();
  });

  it("keeps the trimmed name with the account and writes it where a relaunch reads it", () => {
    const { session, written } = withStoredName();
    session.rename("  Dilroop  ");

    expect(session.active?.name).toBe("Dilroop");
    const saved = JSON.parse(written()) as { accounts: Array<Record<string, unknown>> };
    expect(saved.accounts[0]?.["name"]).toBe("Dilroop");
    // The username is untouched: this is a label for the person, not a new login.
    expect(saved.accounts[0]?.["username"]).toBe("hl_9f2c4a1b");
  });

  it("forgets the name when the field is cleared, rather than saving an empty one", () => {
    const { session, written } = withStoredName();
    session.rename("Dilroop");
    session.rename("   ");

    expect(session.active?.name).toBeUndefined();
    const saved = JSON.parse(written()) as { accounts: Array<Record<string, unknown>> };
    expect(saved.accounts[0]).not.toHaveProperty("name");
  });
});
