import { expect, it } from "vitest";
import { toAlbum, toSong } from "./normalize";

it("uses the same label for unknown albums and their tracks", () => {
  const raw = { id: "1", artist: "Marsh", name: "Unknown", album: "unknown album" };
  expect(toAlbum(raw)?.name).toBe("Marsh (Remixes)");
  expect(toSong(raw)?.album).toBe("Marsh (Remixes)");
  expect(toSong({ ...raw, album: "Unknown Pleasures" })?.album).toBe("Unknown Pleasures");
  expect(toAlbum({ ...raw, artist: "" })?.name).toBe("Unknown");
});
