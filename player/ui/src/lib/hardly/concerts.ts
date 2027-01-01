export type ConcertQuery =
  | { mode: "artist"; artist: string }
  | { mode: "library" | "nearby"; location: string };

export interface Concert {
  id: string;
  name: string;
  url: string;
  venue: string;
  city: string;
  region: string;
  localDate: string;
  localTime: string;
  daysAway: number;
  distanceMiles: number | null;
  status: string;
}

export interface ConcertResults {
  events: Concert[];
  location?: string;
  radiusMiles?: number;
}

export function concertResults(value: unknown): ConcertResults {
  if (!value || typeof value !== "object" || !("events" in value) || !Array.isArray(value.events)) {
    throw new Error("The server returned invalid concert listings.");
  }
  const result = value as ConcertResults;
  const events = result.events.filter((event) =>
    event && typeof event.id === "string" && typeof event.url === "string" &&
    /^https:\/\//i.test(event.url) && /^\d{4}-\d{2}-\d{2}$/.test(event.localDate));
  return { ...result, events };
}
