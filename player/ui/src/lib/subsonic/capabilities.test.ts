import { describe, expect, it } from "vitest";
import { EXTENSIONS, capabilitiesFrom } from "./capabilities";
import type { ServerInfo } from "./types";

const INFO: ServerInfo = {
  version: "1.16.1",
  type: "opensubsonic",
  serverVersion: "1.0",
  openSubsonic: true,
  extensions: [],
};

describe("server capabilities", () => {
  it("names the hardlyImport extension for local upload gating", () => {
    expect(EXTENSIONS.hardlyImport).toBe("hardlyImport");
    expect(capabilitiesFrom({ ...INFO, extensions: [EXTENSIONS.hardlyImport] }).has("hardlyImport"))
      .toBe(true);
    expect(capabilitiesFrom(INFO).has("hardlyImport")).toBe(false);
  });

  it("Only answers extensions the server actually announced", () => {
    const caps = capabilitiesFrom({ ...INFO, extensions: ["songLyrics"] });
    expect(caps.has("songLyrics")).toBe(true);
    expect(caps.has("hardlyImport")).toBe(false);
  });
});
