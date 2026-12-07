/**
 * The library the `?preview=library` state draws.
 *
 * The shell only exists once a server has answered, so without this there is no way to look at
 * the wall — or to put it beside the host's own screenshot. Same bargain the bar's preview
 * makes: fixed data, no socket, no clock. Every call that would reach the transport is already
 * a no-op without a server (`Library.serverCover`, `loadAlbums` and friends return early), so a
 * preview needs state and nothing else.
 */
import type { Library } from "../library/store.svelte";
import type { Album, Artist, Playlist, Song } from "../subsonic";

/** A deterministic cover, so a pixel diff means a layout change and not a new picture. */
function art(hue: number): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="hsl(${hue} 42% 26%)"/>` +
    `<stop offset="1" stop-color="hsl(${(hue + 28) % 360} 46% 12%)"/>` +
    `</linearGradient></defs><rect width="300" height="300" fill="url(#g)"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const ALBUM_NAMES = [
  "Winter Static",
  "Copper Hours",
  "Night Bus",
  "Salt and Rope",
  "Paper Lanterns",
  "Low Signal",
  "Marrow",
  "Blue Hour Tapes",
  "Heat Haze",
  "Northern Drift",
  "Glasshouse",
  "Long Way Round",
];

const ARTIST_NAMES = ["Aiko Marsh", "Bell Ritual", "Cedar Plain", "Delta Void"];

const TRACK_NAMES = ["Opening", "Second Light", "The Middle Distance", "Quiet Part"];

export function seedPreviewLibrary(library: Library): void {
  const covers: Record<string, string> = {};

  const albums: Album[] = ALBUM_NAMES.map((name, index) => {
    const coverArt = `al-${index}`;
    covers[coverArt] = art((index * 29) % 360);
    return {
      id: `album-${index}`,
      name,
      artist: ARTIST_NAMES[index % ARTIST_NAMES.length],
      coverArt,
      songCount: 6 + (index % 5),
      duration: 1800 + index * 120,
      year: 2019 + (index % 6),
      starred: index % 5 === 0 ? "2026-11-01T00:00:00Z" : undefined,
    };
  });

  const artists: Artist[] = ARTIST_NAMES.map((name, index) => {
    const coverArt = `ar-${index}`;
    covers[coverArt] = art((index * 71 + 40) % 360);
    return {
      id: `artist-${index}`,
      name,
      coverArt,
      albumCount: albums.filter((album) => album.artist === name).length,
    };
  });

  const songs: Song[] = albums.flatMap((album, albumIndex) =>
    TRACK_NAMES.map((title, trackIndex) => ({
      id: `song-${albumIndex}-${trackIndex}`,
      title: trackIndex === 0 ? album.name : `${album.name} · ${title}`,
      album: album.name,
      albumId: album.id,
      artist: album.artist,
      coverArt: album.coverArt,
      duration: 180 + trackIndex * 27,
      track: trackIndex + 1,
      year: album.year,
      starred: (albumIndex + trackIndex) % 7 === 0 ? "2026-11-01T00:00:00Z" : undefined,
    })),
  );

  const playlists: Playlist[] = [
    { id: "playlist-0", name: "Late night", songCount: 12, coverArt: "al-2" },
    { id: "playlist-1", name: "Kitchen radio", songCount: 8, coverArt: "al-5" },
    { id: "playlist-2", name: "Long drive", songCount: 21, coverArt: "al-9" },
  ];

  library.covers = covers;
  library.albums = albums;
  library.artists = artists;
  library.playlists = playlists;
  library.songs = songs;
  library.albumsDone = true;
  library.starred = {
    artists: artists.slice(0, 1),
    albums: albums.filter((album) => album.starred),
    songs: songs.filter((song) => song.starred),
  };
  library.starredIds = new Set(library.starred.songs.map((song) => song.id));
}

/**
 * The detail pages, for `?preview=library&detail=album-0`.
 *
 * `openAlbum` and friends answer from the server, and a preview has none — so the page they draw
 * (the hero, the tracklist, the floating Back pair) could never be looked at. This fills the same
 * state those calls would have filled, from the fixture that is already seeded.
 */
export function seedPreviewDetail(library: Library, kind: string | null, id: string | null): boolean {
  if (!kind || !id) return false;
  if (kind === "album") {
    const album = library.albums.find((entry) => entry.id === id);
    if (!album) return false;
    library.album = { ...album, song: library.songs.filter((song) => song.albumId === album.id) };
    library.artist = null;
    library.playlist = null;
    return true;
  }
  if (kind === "artist") {
    const artist = library.artists.find((entry) => entry.id === id);
    if (!artist) return false;
    library.artist = { ...artist, album: library.albums.filter((album) => album.artist === artist.name) };
    library.album = null;
    library.playlist = null;
    return true;
  }
  if (kind === "playlist") {
    const playlist = library.playlists.find((entry) => entry.id === id);
    if (!playlist) return false;
    library.playlist = {
      ...playlist,
      entry: library.songs.filter((song) => song.starred).slice(0, playlist.songCount ?? 0),
    };
    library.album = null;
    library.artist = null;
    return true;
  }
  return false;
}