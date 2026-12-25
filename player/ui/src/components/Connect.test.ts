import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import Connect from "./Connect.svelte";
import type { Session } from "../lib/app/session.svelte";

const SESSION = {
  records: [],
  status: "idle",
  error: null,
  vaultMode: "memory",
} as unknown as Session;

describe("Connect's On this device entry", () => {
  it("hides On this device when the local library is unavailable", () => {
    const html = render(Connect, { props: { session: SESSION, localAvailable: false } }).body;
    expect(html).toContain("Connect your server");
    expect(html).not.toContain("On this device");
    expect(html).not.toContain('id="connect-local"');
  });

  it("hides On this device by default for existing callers", () => {
    const html = render(Connect, { props: { session: SESSION } }).body;
    expect(html).not.toContain("On this device");
  });

  it("shows the secondary On this device action when the local library is available", () => {
    const html = render(Connect, {
      props: { session: SESSION, localAvailable: true, onstandalone: () => {} },
    }).body;
    expect(html).toContain("On this device");
    expect(html).toContain('id="connect-local"');
    expect(html).toContain("without connecting a server");
  });
});
