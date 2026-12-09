/* The native vault's answered mode.
 *
 * Three backends exist in `src-tauri/src/accounts.rs` and each is a different promise: the
 * keychain keeps the password, this app's own folder keeps it (the answer for a re-signed iOS
 * build, whose keychain entitlements cannot be relied on), and memory forgets it when the window
 * closes. The screen prints which one it is, so a mode must never be rounded to a different
 * promise — "file" reported as "memory" would tell a phone to retype a password the next launch
 * will actually remember.
 */

import { describe, expect, it } from "vitest";
import { openVault } from "./vault";

function withShell(answer: unknown): void {
  (globalThis as unknown as { __TAURI__?: unknown }).__TAURI__ = {
    core: { invoke: async () => answer },
  };
}

describe("the native vault's mode", () => {
  it("passes the folder backend through instead of calling it memory", async () => {
    withShell("file");
    expect(await openVault().probe!()).toBe("file");
  });

  it("reports the backend the write actually used", async () => {
    withShell("file");
    expect(await openVault().put("acc-1", "hunter2")).toBe("file");
  });

  it("keeps the keychain answer as it is", async () => {
    withShell("keychain");
    expect(await openVault().probe!()).toBe("keychain");
  });

  it("treats an answer it does not know as memory", async () => {
    withShell("something-new");
    expect(await openVault().probe!()).toBe("memory");
  });
});