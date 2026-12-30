import { expect, it } from "vitest";
import { toAlbum, toSong } from "./normalize";

it("uses the same label for unknown albums and their tracks", () => {
  const raw = { id: "1", artist: "Marsh", name: "Unknown", album: "unknown album" };
  expect(toAlbum(raw)?.name).toBe("Marsh (Remixes)");
  expect(toSong(raw)?.album).toBe("Marsh (Remixes)");
  expect(toSong({ ...raw, album: "Unknown Pleasures" })?.album).toBe("Unknown Pleasures");
  expect(toAlbum({ ...raw, artist: "" })?.name).toBe("Unknown");
});

it("reads a track's bookmark position when the server sends one", () => {
  expect(toSong({ id: "1", title: "Song", bookmarkPosition: "12500" })?.bookmarkPosition).toBe(12500);
  expect(toSong({ id: "1", title: "Song", bookmarkPosition: 42000 })?.bookmarkPosition).toBe(42000);
  expect(toSong({ id: "1", title: "Song" })?.bookmarkPosition).toBeUndefined();
});
