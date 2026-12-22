import { isBag, list, num, text } from "../subsonic/normalize";

export type ProfilePeriod = "week" | "month" | "year" | "all";

export interface ProfileTrack {
  id: string;
  title: string;
  artist: string;
  plays: number;
  ts: number;
  /** The viewer's own incognito plays that contributed to this row, when the owner sees it. */
  incognitoPlays?: number;
}

interface ProfileRank {
  title: string;
  detail: string;
  plays: number;
}

interface ProfileStats {
  totals: { plays: number; seconds: number; tracks: number; artists: number };
  currentStreak: number;
  longestStreak: number;
  favouriteArtist: ProfileRank | null;
  histogram: { day: string; plays: number }[];
  topTracks: ProfileTrack[];
  topArtists: ProfileRank[];
  topAlbums: ProfileRank[];
  busiestDay: { day: string; plays: number } | null;
  newArtists: number;
}

export interface MemberProfile {
  member: { id: string; name: string; icon: string; role: string };
  counts: { listens: number; distinctTracks: number; adds: number; votes: number };
  listens: ProfileTrack[];
  adds: ProfileTrack[];
  saves: ProfileTrack[];
  playlists: { id: string; title: string; tracks: number }[];
  votes: { label: string; kind: string; value: number }[];
  stats: ProfileStats | null;
}

const bag = (value: unknown): Record<string, unknown> => isBag(value) ? value : {};
const rows = (value: unknown) => list<unknown>(value).filter(isBag);
const count = (value: unknown): number => num(value) ?? 0;

function incognitoCount(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) return undefined;
  return value;
}

function track(row: Record<string, unknown>): ProfileTrack {
  const incognitoPlays = incognitoCount(row.incognito_plays);
  return {
    id: String(row.id ?? ""), title: text(row.title, "Untitled"),
    artist: text(row.artist ?? row.artist_name, "—"), plays: count(row.plays), ts: count(row.ts),
    ...(incognitoPlays !== undefined ? { incognitoPlays } : {}),
  };
}

function rank(row: Record<string, unknown>, album = false): ProfileRank {
  return {
    title: text(album ? row.album : row.artist_name, "—"),
    detail: album ? text(row.artist_name, "—") : `${count(row.tracks)} songs`,
    plays: count(row.plays),
  };
}

export function normalizeMemberProfile(value: unknown): MemberProfile {
  const data = bag(value);
  const member = bag(data.member);
  if (!text(member.id)) throw new Error("The member profile returned an invalid response.");
  const counts = bag(data.counts);
  const stats = isBag(data.stats) ? data.stats : null;
  const totals = bag(stats?.totals);
  const streak = bag(stats?.streak);
  const busiest = bag(stats?.busiest_day);
  return {
    member: { id: text(member.id), name: text(member.name, "Member"), icon: text(member.icon), role: text(member.role) },
    counts: { listens: count(counts.listens), distinctTracks: count(counts.distinct_tracks), adds: count(counts.adds), votes: count(counts.votes) },
    listens: rows(data.listens).map(track),
    adds: rows(data.adds).map(track),
    saves: rows(data.saves).map(track),
    playlists: rows(data.playlists).map((row) => ({ id: String(row.id ?? ""), title: text(row.title, "Untitled"), tracks: count(row.tracks) })),
    votes: [
      ...rows(data.votes).map((row) => ({ label: text(row.label, "—"), kind: text(row.kind), value: count(row.value) })),
      ...rows(data.party_votes).map((row) => ({ label: "Party queue", kind: text(row.room), value: count(row.value) })),
    ],
    stats: stats ? {
      totals: { plays: count(totals.plays), seconds: count(totals.seconds), tracks: count(totals.tracks), artists: count(totals.artists) },
      currentStreak: count(streak.current), longestStreak: count(streak.longest),
      favouriteArtist: isBag(stats.favourite_artist) ? rank(stats.favourite_artist) : null,
      histogram: rows(stats.day_histogram).map((row) => ({ day: text(row.day), plays: count(row.plays) })),
      topTracks: rows(stats.top_tracks).map(track),
      topArtists: rows(stats.top_artists).map((row) => rank(row)),
      topAlbums: rows(stats.top_albums).map((row) => rank(row, true)),
      busiestDay: text(busiest.day) ? { day: text(busiest.day), plays: count(busiest.plays) } : null,
      newArtists: list(stats.new_artists).length,
    } : null,
  };
}
