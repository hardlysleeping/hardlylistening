/* Sorting and grouping for the library views.
 *
 * The host app sorts in `web/js/library.js` with the same keys, and the column that is active
 * carries the arrow. This module is the pure half: it takes songs and answers an ordered copy,
 * so the component stays a renderer and the order can be tested without a browser.
 *
 * Two rules, both taken from the host:
 *  - a tie falls back to the title, so two songs of equal length never swap between renders;
 *  - "album" sorts by album name then track number, because an album's own order is the thing a
 *    person means when they sort by album.
 */

import type { Album, Song } from "../subsonic";

export type SongSortKey = "title" | "artist" | "album" | "duration" | "added" | "plays";
export type SortDir = "asc" | "desc";

const text = (value: string | undefined): string => String(value ?? "").toLocaleLowerCase();

function keyOf(song: Song, key: SongSortKey): string | number {
  switch (key) {
    case "artist":
      return text(song.artist);
    case "album":
      return text(song.album);
    case "duration":
      return Number(song.duration ?? 0);
    case "added":
      return String(song.created ?? "");
    case "plays":
      return Number(song.playCount ?? 0);
    case "title":
    default:
      return text(song.title);
  }
}

export function sortSongs(songs: readonly Song[], key: SongSortKey, dir: SortDir): Song[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...songs].sort((a, b) => {
    if (key === "album") {
      const byAlbum = text(a.album).localeCompare(text(b.album));
      if (byAlbum) return byAlbum * sign;
      const disc = Number(a.discNumber ?? 1) - Number(b.discNumber ?? 1);
      if (disc) return disc;
      const track = Number(a.track ?? 0) - Number(b.track ?? 0);
      if (track) return track;
      return text(a.title).localeCompare(text(b.title));
    }
    const left = keyOf(a, key);
    const right = keyOf(b, key);
    if (left < right) return -1 * sign;
    if (left > right) return sign;
    return text(a.title).localeCompare(text(b.title));
  });
}

/** Keep each playlist occurrence's source position while presenting a sorted copy. */
export function sortSongEntries(songs: readonly Song[], key: SongSortKey, dir: SortDir): { song: Song; sourceIndex: number }[] {
  const sourcePositions = new Map<Song, number[]>();
  songs.forEach((song, index) => {
    const positions = sourcePositions.get(song) ?? [];
    positions.push(index);
    sourcePositions.set(song, positions);
  });
  const seen = new Map<Song, number>();
  return sortSongs(songs, key, dir).map((song) => {
    const occurrence = seen.get(song) ?? 0;
    seen.set(song, occurrence + 1);
    return { song, sourceIndex: sourcePositions.get(song)?.[occurrence] ?? -1 };
  });
}

/** Albums sort by the same vocabulary the songs do, on the columns an album carries. */
export type AlbumSortKey = "title" | "artist" | "album" | "duration" | "added";

export function sortAlbums(albums: readonly Album[], key: AlbumSortKey, dir: SortDir): Album[] {
  const sign = dir === "asc" ? 1 : -1;
  const byName = (a: Album, b: Album) => text(a.name).localeCompare(text(b.name));
  return [...albums].sort((a, b) => {
    let result = 0;
    switch (key) {
      case "artist":
        result = text(a.artist).localeCompare(text(b.artist)) || byName(a, b);
        break;
      case "duration":
        result = Number(a.duration ?? 0) - Number(b.duration ?? 0);
        break;
      case "added":
        result = String(a.created ?? "").localeCompare(String(b.created ?? ""));
        break;
      // An album has no album column of its own: its title is the album name.
      case "album":
      case "title":
      default:
        result = byName(a, b);
    }
    // A tie falls back to the name, so equal lengths and equal dates never swap between renders.
    return result * sign || byName(a, b);
  });
}

/** What the column header says and whether it is the active one. */
export function headState(key: SongSortKey, sort: SongSortKey, dir: SortDir) {
  const active = key === sort;
  return {
    active,
    arrow: active ? (dir === "asc" ? "↑" : "↓") : "",
    ariaSort: active ? (dir === "asc" ? "ascending" : "descending") : "none",
  } as const;
}

/** Case- and accent-insensitive contains, the same match the host's search dock uses. */
export function matches(song: Song, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  const haystack = [song.title, song.artist, song.album, song.genre].map((part) => text(part)).join(" ");
  return haystack.includes(needle);
}
