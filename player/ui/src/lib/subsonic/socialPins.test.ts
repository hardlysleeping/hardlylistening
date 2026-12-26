import { describe, expect, it } from "vitest";
import { SubsonicClient } from "./client";
import { EXTENSIONS } from "./capabilities";
import { PIN_INVALID_MESSAGE, PIN_UPDATE_MESSAGE } from "../hardly/pins";
import { SOCIAL_INVALID_MESSAGE, SOCIAL_UPDATE_MESSAGE } from "../hardly/social";
import type { PlayableSource } from "./types";
import type { StreamOptions, SubsonicRequest, SubsonicTransport } from "./transport";

class FakeTransport implements SubsonicTransport {
  readonly kind = "web" as const;
  readonly origin = "https://music.example.com";
  readonly calls: SubsonicRequest[] = [];

  constructor(private readonly answers: Record<string, unknown> = {}) {}

  async source(songId: string, _options?: StreamOptions): Promise<PlayableSource> {
    return { songId, url: `https://music.example.com/stream/${songId}`, transcoded: false };
  }

  async cover(coverArtId: string | undefined): Promise<string | null> {
    return coverArtId ? `https://music.example.com/art/${coverArtId}` : null;
  }

  async request(request: SubsonicRequest): Promise<unknown> {
    this.calls.push(request);
    const answer = this.answers[request.endpoint];
    if (answer === undefined) {
      return { "subsonic-response": { status: "ok", version: "1.16.1" } };
    }
    return answer;
  }
}

function envelope(body: Record<string, unknown> = {}, patch: Record<string, unknown> = {}) {
  return {
    "subsonic-response": {
      status: "ok",
      version: "1.16.1",
      ...body,
      ...patch,
    },
  };
}

const hardly = (extensions: unknown[]) =>
  envelope({ type: "HardlyListening", openSubsonic: true, openSubsonicExtensions: extensions });

const socialExtensions = [
  { name: "hardlyActivity", versions: [1] },
  { name: "hardlySocial", versions: [1] },
];

const pinExtensions = [
  { name: "hardlyActivity", versions: [1] },
  { name: "hardlyPins", versions: [1] },
];

const summary = {
  score: 4,
  up: 5,
  down: 1,
  vote: 1,
  comments: 2,
  voters: [
    { id: "m1", name: "Alex", icon: "star", value: 1 },
    { id: "m2", name: "Sam", icon: "moon", value: -1 },
  ],
};

const comment = {
  id: 11,
  member_id: "m1",
  name: "Alex",
  icon: "star",
  body: "great track",
  created_at: "2026-01-01",
  updated_at: "2026-01-02",
  likes: 2,
  liked: true,
  can_edit: true,
};

describe("device social discussion", () => {
  it("maps every discussion endpoint to exact params and typed answers", async () => {
    expect(EXTENSIONS.hardlySocial).toBe("hardlySocial");
    const transport = new FakeTransport({
      ping: hardly(socialExtensions),
      getHardlySocial: envelope({
        hardlySocial: { kind: "track", target: "9", summary, items: [comment], next_after: 11 },
      }),
      voteHardlySocial: envelope({ hardlySocial: { kind: "track", target: "9", summary } }),
      commentHardlySocial: envelope({ hardlySocial: { kind: "track", target: "9", summary } }),
      likeHardlySocialComment: envelope({ hardlySocial: { kind: "track", target: "9", summary } }),
    });
    const client = new SubsonicClient({ transport });
    expect(client.socialSupport()).toBe("plain");

    expect(await client.getHardlySocial("track", "9", 4)).toMatchObject({
      kind: "track",
      target: "9",
      summary: {
        score: 4,
        up: 5,
        down: 1,
        vote: 1,
        comments: 2,
        voters: [
          { id: "m1", name: "Alex", icon: "star", value: 1 },
          { id: "m2", name: "Sam", icon: "moon", value: -1 },
        ],
      },
      items: [{ id: 11, member: { id: "m1", name: "Alex", icon: "star" }, body: "great track", canEdit: true }],
      nextAfter: 11,
    });
    expect(transport.calls.at(-1)).toEqual({
      endpoint: "getHardlySocial",
      params: { kind: "track", target: "9", after: 4 },
    });
    expect(client.socialSupport()).toBe("available");

    expect(await client.voteHardlySocial("album", "a".repeat(64), -1)).toMatchObject({
      kind: "track",
      target: "9",
      summary: { score: 4, voters: expect.any(Array) },
    });
    expect(transport.calls.at(-1)).toEqual({
      endpoint: "voteHardlySocial",
      params: { kind: "album", target: "a".repeat(64), value: -1 },
    });

    expect(await client.commentHardlySocial("playlist", "7", "hello")).toMatchObject({ kind: "track" });
    expect(transport.calls.at(-1)).toEqual({
      endpoint: "commentHardlySocial",
      params: { kind: "playlist", target: "7", body: "hello" },
    });

    expect(await client.commentHardlySocial("playlist", "7", "edited", 11)).toMatchObject({ kind: "track" });
    expect(transport.calls.at(-1)).toEqual({
      endpoint: "commentHardlySocial",
      params: { kind: "playlist", target: "7", body: "edited", commentId: 11 },
    });

    expect(await client.commentHardlySocial("playlist", "7", "", 11, true)).toMatchObject({ kind: "track" });
    expect(transport.calls.at(-1)).toEqual({
      endpoint: "commentHardlySocial",
      params: { kind: "playlist", target: "7", commentId: 11, delete: "true" },
    });

    expect(await client.likeHardlySocialComment("track", "9", 11)).toMatchObject({ kind: "track" });
    expect(transport.calls.at(-1)).toEqual({
      endpoint: "likeHardlySocialComment",
      params: { kind: "track", target: "9", commentId: 11 },
    });
  });

  it("is quiet on plain Subsonic and refuses outdated HardlyListening before any wire call", async () => {
    const plain = new FakeTransport({ ping: envelope({ type: "navidrome" }) });
    const plainClient = new SubsonicClient({ transport: plain });
    expect(plainClient.socialSupport()).toBe("plain");
    expect(await plainClient.getHardlySocial("track", "9")).toBeNull();
    expect(await plainClient.voteHardlySocial("track", "9", 1)).toBeNull();
    expect(await plainClient.commentHardlySocial("track", "9", "hi")).toBeNull();
    expect(await plainClient.likeHardlySocialComment("track", "9", 11)).toBeNull();
    expect(plain.calls.map((call) => call.endpoint)).toEqual(["ping"]);

    const old = new FakeTransport({ ping: hardly([{ name: "hardlyActivity", versions: [1] }]) });
    const oldClient = new SubsonicClient({ transport: old });
    await oldClient.ping();
    expect(oldClient.socialSupport()).toBe("outdated");
    for (const call of [
      () => oldClient.getHardlySocial("track", "9"),
      () => oldClient.voteHardlySocial("track", "9", 1),
      () => oldClient.commentHardlySocial("track", "9", "hi"),
      () => oldClient.likeHardlySocialComment("track", "9", 11),
    ]) {
      await expect(call()).rejects.toThrow(SOCIAL_UPDATE_MESSAGE);
    }
    expect(old.calls.map((call) => call.endpoint)).toEqual(["ping"]);
  });

  it("rejects a malformed discussion envelope", async () => {
    const transport = new FakeTransport({
      ping: hardly(socialExtensions),
      getHardlySocial: envelope({ hardlySocial: { kind: "track" } }),
    });
    await expect(new SubsonicClient({ transport }).getHardlySocial("track", "9")).rejects.toThrow(
      SOCIAL_INVALID_MESSAGE,
    );
  });
});

describe("device pins", () => {
  const pins = {
    pins: [
      {
        kind: "track",
        target: "9",
        song: {
          id: "9",
          title: "Night Drive",
          artist: "Nova",
          album: "Drive",
          albumId: "al-1",
          duration: 180,
        },
      },
      {
        kind: "album",
        target: "a".repeat(64),
        name: "Drive",
        artist: "Nova",
        albumId: "al-1",
      },
      {
        kind: "playlist",
        target: "favorites",
        name: "Favorites",
      },
    ],
  };

  it("reads hydrated pins and toggles with exact params", async () => {
    expect(EXTENSIONS.hardlyPins).toBe("hardlyPins");
    const transport = new FakeTransport({
      ping: hardly(pinExtensions),
      getHardlyPins: envelope({ hardlyPins: pins }),
      setHardlyPin: envelope({ hardlyPins: { pins: pins.pins.slice(0, 1) } }),
    });
    const client = new SubsonicClient({ transport });
    expect(client.pinsSupport()).toBe("plain");

    expect(await client.getHardlyPins()).toEqual([
      {
        kind: "track",
        target: "9",
        song: {
          id: "9",
          title: "Night Drive",
          artist: "Nova",
          album: "Drive",
          albumId: "al-1",
          duration: 180,
        },
      },
      { kind: "album", target: "a".repeat(64), name: "Drive", artist: "Nova", albumId: "al-1" },
      { kind: "playlist", target: "favorites", name: "Favorites" },
    ]);
    expect(transport.calls.at(-1)).toEqual({ endpoint: "getHardlyPins", params: {} });
    expect(client.pinsSupport()).toBe("available");

    expect(await client.setHardlyPin("track", "9", true)).toHaveLength(1);
    expect(transport.calls.at(-1)).toEqual({
      endpoint: "setHardlyPin",
      params: { kind: "track", target: "9", enabled: "true" },
    });
    expect(await client.setHardlyPin("track", "9", false)).toHaveLength(1);
    expect(transport.calls.at(-1)).toEqual({
      endpoint: "setHardlyPin",
      params: { kind: "track", target: "9", enabled: "false" },
    });
  });

  it("keeps plain servers off and tells outdated servers to update without a wire call", async () => {
    const plain = new FakeTransport({ ping: envelope({ type: "navidrome" }) });
    const plainClient = new SubsonicClient({ transport: plain });
    expect(plainClient.pinsSupport()).toBe("plain");
    expect(await plainClient.getHardlyPins()).toBeNull();
    expect(await plainClient.setHardlyPin("track", "9", true)).toBeNull();
    expect(plain.calls.map((call) => call.endpoint)).toEqual(["ping"]);

    const old = new FakeTransport({ ping: hardly([{ name: "hardlyActivity", versions: [1] }]) });
    const oldClient = new SubsonicClient({ transport: old });
    await oldClient.ping();
    expect(oldClient.pinsSupport()).toBe("outdated");
    await expect(oldClient.getHardlyPins()).rejects.toThrow(PIN_UPDATE_MESSAGE);
    await expect(oldClient.setHardlyPin("track", "9", true)).rejects.toThrow(PIN_UPDATE_MESSAGE);
    expect(old.calls.map((call) => call.endpoint)).toEqual(["ping"]);
  });

  it("rejects a malformed pins envelope", async () => {
    const transport = new FakeTransport({
      ping: hardly(pinExtensions),
      getHardlyPins: envelope({ hardlyPins: { pins: [{ kind: "album", target: "" }] } }),
    });
    await expect(new SubsonicClient({ transport }).getHardlyPins()).rejects.toThrow(PIN_INVALID_MESSAGE);
  });
});
