import { describe, expect, it } from "vitest";
import { keepControlView } from "./keep-control";

function store(state: { has?: boolean; keeping?: boolean; error?: string | null } = {}) {
  return {
    has: () => state.has ?? false,
    keeping: () => state.keeping ?? false,
    error: state.error ?? null,
  };
}

const song = { id: "42" };

describe("the player download control", () => {
  it("offers a download for a song this device does not hold", () => {
    const view = keepControlView(store(), song, null);
    expect(view).toEqual({
      phase: "idle",
      title: "Download song for offline",
      label: "Download song for offline",
      pressed: false,
      busy: false,
      disabled: false,
    });
  });

  it("reads as kept and disables the control once the song is held", () => {
    const view = keepControlView(store({ has: true }), song, null);
    expect(view.phase).toBe("kept");
    expect(view.title).toBe("Downloaded for offline");
    expect(view.pressed).toBe(true);
    expect(view.disabled).toBe(true);
  });

  it("says a fetch is running and refuses a second press", () => {
    const view = keepControlView(store({ keeping: true }), song, null);
    expect(view.phase).toBe("downloading");
    expect(view.title).toBe("Downloading…");
    expect(view.busy).toBe(true);
    expect(view.disabled).toBe(true);
  });

  it("keeps a refusal on the song it was tried on and offers a retry", () => {
    const failed = keepControlView(store({ error: "The server sent no audio" }), song, "42");
    expect(failed.phase).toBe("failed");
    expect(failed.title).toBe("The server sent no audio");
    expect(failed.disabled).toBe(false);
    expect(failed.pressed).toBe(false);

    const other = keepControlView(store({ error: "The server sent no audio" }), { id: "7" }, "42");
    expect(other.phase).toBe("idle");
    expect(other.title).toBe("Download song for offline");
  });

  it("falls back to a sentence when the store has no error text", () => {
    const failed = keepControlView(store(), song, "42");
    expect(failed.phase).toBe("failed");
    expect(failed.title).toBe("That song could not be kept");
  });
});
