/* Cueing a song is a swap, not a request.
 *
 * The defect this pins: the element was only given an address at the moment of the press, so the
 * silence between the tap and the sound was the network round trip plus WebKit's own start-up
 * (measured: ~120–150 ms to first byte through the tunnel for a request the server answers in
 * 2 ms, then the media pipeline's start on top). A second element warmed ahead of the press turns
 * that into handing over a buffer.
 *
 * Every test here drives two fake elements, because the property under test — "the warmed element
 * becomes the one playing, and its bytes were not asked for again" — only exists if there are two.
 */

import { describe, expect, it, vi } from "vitest";
import { WebAudioEngine, type EngineEvents } from "./engine";

class FakeAudio {
  src = "";
  currentSrc = "";
  preload = "";
  crossOrigin = "";
  volume = 1;
  muted = false;
  paused = true;
  ended = false;
  seeking = false;
  currentTime = 0;
  duration = Number.NaN;
  readyState = 0;
  error: { code: number } | null = null;
  #listeners = new Map<string, Set<() => void>>();

  load = vi.fn(() => {});
  play = vi.fn(async () => {
    this.paused = false;
    this.ended = false;
    this.fire("play");
    this.fire("playing");
  });
  pause = vi.fn(() => {
    if (this.paused) return;
    this.paused = true;
    this.fire("pause");
  });
  removeAttribute = vi.fn((name: string) => {
    if (name === "src") this.src = "";
  });

  addEventListener(name: string, handler: () => void): void {
    const set = this.#listeners.get(name) ?? new Set();
    set.add(handler);
    this.#listeners.set(name, set);
  }

  fire(name: string): void {
    for (const handler of this.#listeners.get(name) ?? []) handler();
  }
}

function harness(resetOnLoad = false, singleElementPlayback = false) {
  const elements: FakeAudio[] = [];
  const events = {
    time: vi.fn(),
    ended: vi.fn(),
    playing: vi.fn(),
    loading: vi.fn(),
    error: vi.fn(),
    milestone: vi.fn(),
  };
  const engine = new WebAudioEngine(
    events as unknown as EngineEvents,
    () => {
      const element = new FakeAudio();
      if (resetOnLoad) element.load.mockImplementation(() => { element.currentTime = 0; element.paused = true; });
      elements.push(element);
      return element as unknown as HTMLAudioElement;
    },
    { singleElementPlayback },
  );
  return { engine, events, elements };
}

function fakeAudioSession(initial = "ambient") {
  const listeners = new Map<string, Set<() => void>>();
  const session = {
    type: initial,
    state: "inactive",
    addEventListener: vi.fn((name: string, handler: () => void) => {
      const set = listeners.get(name) ?? new Set();
      set.add(handler);
      listeners.set(name, set);
    }),
    removeEventListener: vi.fn((name: string, handler: () => void) => {
      listeners.get(name)?.delete(handler);
    }),
    fire(name: string): void {
      for (const handler of listeners.get(name) ?? []) handler();
    },
  };
  vi.stubGlobal("navigator", {
    userAgent: "",
    platform: "",
    maxTouchPoints: 0,
    audioSession: session,
  });
  return session;
}

function fakeAudioContext() {
  const makeParam = () => {
    const param = { value: 0, setTargetAtTime: vi.fn((value: number) => { param.value = value; }) };
    return param;
  };
  const filters: Array<{ gain: ReturnType<typeof makeParam> }> = [];
  const context = {
    currentTime: 0,
    state: "running",
    destination: {},
    createBiquadFilter: vi.fn(() => {
      const filter = { gain: makeParam(), frequency: { value: 0 }, Q: { value: 0 }, type: "", connect: vi.fn() };
      filters.push(filter);
      return filter;
    }),
    createGain: vi.fn(() => ({ gain: makeParam(), connect: vi.fn() })),
    createDynamicsCompressor: vi.fn(() => ({ threshold: makeParam(), knee: makeParam(), ratio: makeParam(), attack: makeParam(), release: makeParam(), connect: vi.fn() })),
    createMediaElementSource: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  return { context, filters, AudioContext: vi.fn(() => context) };
}

describe("a warmed source", () => {
  it("plays from the second buffer instead of asking the network again", () => {
    const { engine, elements } = harness();
    const [first, second] = elements as [FakeAudio, FakeAudio];

    engine.setSource("https://music.example.com/rest/stream?id=one");
    first.readyState = 4;
    engine.preload("https://music.example.com/rest/stream?id=two");
    second.readyState = 3;
    const loadsBefore = second.load.mock.calls.length;

    engine.setSource("https://music.example.com/rest/stream?id=two");

    expect(engine.element).toBe(second as unknown as HTMLAudioElement);
    // The warmed element kept its buffer: nothing new was loaded on it.
    expect(second.load.mock.calls.length).toBe(loadsBefore);
    // And the one it replaced gave its buffer back.
    expect(first.pause).toHaveBeenCalled();
    expect(first.removeAttribute).toHaveBeenCalledWith("src");
  });

  it("does not take the play button through a pause while swapping", () => {
    const { engine, events, elements } = harness();
    const [first, second] = elements as [FakeAudio, FakeAudio];
    engine.setSource("https://music.example.com/rest/stream?id=one");
    engine.preload("https://music.example.com/rest/stream?id=two");
    second.readyState = 3;
    events.playing.mockClear();

    engine.setSource("https://music.example.com/rest/stream?id=two");
    engine.play();
    first.fire("pause"); // the dropped element says it stopped; that is not about this song

    expect(events.playing.mock.calls.map(([state]) => state)).not.toContain(false);
  });

  it("is ignored while it is still fetching, so a press never lands on an empty buffer", () => {
    const { engine, elements } = harness();
    const [first, second] = elements as [FakeAudio, FakeAudio];
    engine.setSource("https://music.example.com/rest/stream?id=one");
    engine.preload("https://music.example.com/rest/stream?id=two");
    second.readyState = 1;

    engine.setSource("https://music.example.com/rest/stream?id=two");

    expect(engine.element).toBe(first as unknown as HTMLAudioElement);
    expect(first.src).toBe("https://music.example.com/rest/stream?id=two");
    expect(first.load).toHaveBeenCalled();
  });

  it("asks for its bytes ahead of time, and only there", () => {
    const { engine, elements } = harness();
    const [first, second] = elements as [FakeAudio, FakeAudio];

    engine.preload("https://music.example.com/rest/stream?id=two");

    expect(second.preload).toBe("auto");
    expect(second.src).toBe("https://music.example.com/rest/stream?id=two");
    expect(second.load).toHaveBeenCalled();
    // The element the person hears keeps fetching metadata only; it is not the one pre-fetching.
    expect(first.preload).toBe("metadata");
    expect(first.src).toBe("");
  });

  it("is dropped when nothing follows", () => {
    const { engine, elements } = harness();
    const [, second] = elements as [FakeAudio, FakeAudio];
    engine.preload("https://music.example.com/rest/stream?id=two");

    engine.preload(null);

    expect(second.removeAttribute).toHaveBeenCalledWith("src");
  });
});

describe("equalizer initialization", () => {
  it("coalesces changes and applies the latest curve after the CORS probe", async () => {
    let finishProbe!: (response: Response) => void;
    const probe = new Promise<Response>((resolve) => { finishProbe = resolve; });
    const fetchMock = vi.fn(() => probe);
    vi.stubGlobal("fetch", fetchMock);

    const mock = fakeAudioContext();
    const { context, filters } = mock;
    vi.stubGlobal("AudioContext", mock.AudioContext);

    try {
      const { engine, elements } = harness();
      engine.setSource("https://music.example.com/rest/stream?id=one");
      const active = elements[0] as FakeAudio;
      active.currentTime = 42;
      active.paused = false;
      engine.setEqualizer({ enabled: true, gains: [1, 0, 0, 0, 0, 0], loudness: false });
      engine.setEqualizer({ enabled: true, gains: [4, 0, 0, 0, 0, 0], loudness: false });
      engine.setEqualizer({ enabled: true, gains: [7, 0, 0, 0, 0, 0], loudness: false });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      finishProbe(new Response(null, { status: 206 }));
      await vi.waitFor(() => expect(context.createMediaElementSource).toHaveBeenCalledTimes(2));

      expect(filters[0]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(7, 0, 0.02);
      expect(active.crossOrigin).toBe("anonymous");

      engine.setSource("https://music.example.com/rest/stream?id=two");
      const next = engine.element as unknown as FakeAudio;
      expect(next).not.toBe(active);
      expect(next.crossOrigin).toBe("");
      active.fire("loadedmetadata");

      expect(next.currentTime).toBe(0);
      expect(active.play).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("honors a bypass requested before the CORS probe completes", async () => {
    let finishProbe!: (response: Response) => void;
    const probe = new Promise<Response>((resolve) => { finishProbe = resolve; });
    const fetchMock = vi.fn(() => probe);
    const audioContext = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("AudioContext", audioContext);

    try {
      const { engine } = harness();
      engine.setSource("https://music.example.com/rest/stream?id=one");
      engine.setEqualizer({ enabled: true, gains: [6, 0, 0, 0, 0, 0], loudness: false });
      engine.setEqualizer({ enabled: false, gains: [0, 0, 0, 0, 0, 0], loudness: false });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      finishProbe(new Response(null, { status: 206 }));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(audioContext).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the loudness stage when the equalizer bands are bypassed", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 206 }));
    const mock = fakeAudioContext();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("AudioContext", mock.AudioContext);

    try {
      const { engine, elements } = harness();
      const original = elements[0] as FakeAudio;
      engine.setSource("file:///kept-song.mp3");
      original.paused = false;
      engine.setEqualizer({ enabled: true, gains: [3, 0, 0, 0, 0, 0], loudness: true });
      await vi.waitFor(() => expect(mock.context.createMediaElementSource).toHaveBeenCalledTimes(2));

      engine.setEqualizer({ enabled: false, gains: [0, 0, 0, 0, 0, 0], loudness: true });
      expect(mock.context.createMediaElementSource).toHaveBeenCalledTimes(2);
      expect(mock.context.close).not.toHaveBeenCalled();

      engine.setEqualizer({ enabled: false, gains: [0, 0, 0, 0, 0, 0], loudness: false });
      await vi.waitFor(() => expect(engine.element).not.toBe(original as unknown as HTMLAudioElement));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("recreates ordinary media elements when bypassing an active EQ graph", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 206 }));
    const mock = fakeAudioContext();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("AudioContext", mock.AudioContext);

    try {
      const { engine, elements } = harness();
      const original = elements[0] as FakeAudio;
      engine.setSource("file:///kept-song.mp3");
      original.currentTime = 19;
      original.paused = false;
      engine.setEqualizer({ enabled: true, gains: [3, 0, 0, 0, 0, 0], loudness: false });
      await vi.waitFor(() => expect(mock.context.createMediaElementSource).toHaveBeenCalledTimes(2));

      engine.setEqualizer({ enabled: false, gains: [0, 0, 0, 0, 0, 0], loudness: false });
      const ordinary = engine.element as unknown as FakeAudio;
      expect(ordinary).not.toBe(original);
      expect(ordinary.crossOrigin).toBe("");
      expect(ordinary.src).toBe("file:///kept-song.mp3");
      ordinary.fire("loadedmetadata");
      expect(ordinary.currentTime).toBe(19);
      expect(ordinary.play).toHaveBeenCalledTimes(1);

      engine.setSource("https://music.example.com/rest/stream?id=remote");
      expect(engine.element).toBe(ordinary as unknown as HTMLAudioElement);
      expect(ordinary.crossOrigin).toBe("");
      expect(ordinary.src).toBe("https://music.example.com/rest/stream?id=remote");
      engine.play();
      expect(ordinary.play).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not resume a bypass reload after the person pauses", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 206 }));
    const mock = fakeAudioContext();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("AudioContext", mock.AudioContext);

    try {
      const { engine, elements } = harness();
      const original = elements[0] as FakeAudio;
      engine.setSource("file:///kept-song.mp3");
      original.currentTime = 19;
      original.paused = false;
      engine.setEqualizer({ enabled: true, gains: [3, 0, 0, 0, 0, 0], loudness: false });
      await vi.waitFor(() => expect(mock.context.createMediaElementSource).toHaveBeenCalledTimes(2));

      engine.setEqualizer({ enabled: false, gains: [0, 0, 0, 0, 0, 0], loudness: false });
      const ordinary = engine.element as unknown as FakeAudio;
      engine.pause();
      ordinary.fire("loadedmetadata");

      expect(ordinary.currentTime).toBe(19);
      expect(ordinary.play).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("publishes paused state when pausing an already-paused replacement before metadata", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 206 }));
    const mock = fakeAudioContext();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("AudioContext", mock.AudioContext);

    try {
      const { engine, events, elements } = harness();
      const original = elements[0] as FakeAudio;
      engine.setSource("file:///kept-song.mp3");
      original.paused = false;
      engine.setEqualizer({ enabled: true, gains: [3, 0, 0, 0, 0, 0], loudness: false });
      await vi.waitFor(() => expect(mock.context.createMediaElementSource).toHaveBeenCalledTimes(2));

      engine.setEqualizer({ enabled: false, gains: [0, 0, 0, 0, 0, 0], loudness: false });
      const replacement = engine.element as unknown as FakeAudio;
      replacement.load.mockImplementation(() => { replacement.paused = true; });
      engine.pause();
      replacement.fire("loadedmetadata");

      expect(events.playing).toHaveBeenLastCalledWith(false);
      expect(replacement.play).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("preserves the pre-reload playhead when bypass follows an unfinished EQ load", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 206 }));
    const mock = fakeAudioContext();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("AudioContext", mock.AudioContext);

    try {
      const { engine, elements } = harness();
      const original = elements[0] as FakeAudio;
      engine.setSource("file:///kept-song.mp3");
      original.currentTime = 42;
      original.paused = false;
      // Browser load() resets a media element's playhead and pauses it before new metadata.
      original.load.mockImplementation(() => { original.currentTime = 0; original.paused = true; });
      engine.setEqualizer({ enabled: true, gains: [3, 0, 0, 0, 0, 0], loudness: false });
      await vi.waitFor(() => expect(mock.context.createMediaElementSource).toHaveBeenCalledTimes(2));
      expect(original.currentTime).toBe(0);

      engine.setEqualizer({ enabled: false, gains: [0, 0, 0, 0, 0, 0], loudness: false });
      const ordinary = engine.element as unknown as FakeAudio;
      ordinary.fire("loadedmetadata");

      expect(ordinary.currentTime).toBe(42);
      expect(ordinary.play).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("ignores a pending play rejection superseded by the EQ media reload", async () => {
    let rejectPlay: ((error: Error) => void) | null = null;
    const fetchMock = vi.fn(async () => new Response(null, { status: 206 }));
    const mock = fakeAudioContext();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("AudioContext", mock.AudioContext);

    try {
      const { engine, events, elements } = harness();
      const active = elements[0] as FakeAudio;
      active.load.mockImplementation(() => {
        if (rejectPlay) {
          const reject = rejectPlay;
          rejectPlay = null;
          reject(Object.assign(new Error("load superseded play"), { name: "AbortError" }));
        }
        active.currentTime = 0;
        active.paused = true;
      });
      engine.setSource("https://music.example.com/rest/stream?id=one");
      active.currentTime = 31;
      active.play.mockImplementationOnce(() => new Promise((_, reject) => { rejectPlay = reject; }));
      engine.play();
      engine.setEqualizer({ enabled: true, gains: [4, 0, 0, 0, 0, 0], loudness: false });
      await vi.waitFor(() => expect(mock.context.createMediaElementSource).toHaveBeenCalledTimes(2));

      await Promise.resolve();
      await Promise.resolve();
      active.fire("loadedmetadata");

      expect(active.currentTime).toBe(31);
      expect(active.play).toHaveBeenCalledTimes(2);
      expect(events.error).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the pending ordinary playhead when EQ is re-enabled before metadata", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 206 }));
    const mock = fakeAudioContext();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("AudioContext", mock.AudioContext);

    try {
      const { engine, elements } = harness(true);
      const original = elements[0] as FakeAudio;
      engine.setSource("file:///kept-song.mp3");
      original.currentTime = 42;
      original.paused = false;
      engine.setEqualizer({ enabled: true, gains: [3, 0, 0, 0, 0, 0], loudness: false });
      await vi.waitFor(() => expect(mock.context.createMediaElementSource).toHaveBeenCalledTimes(2));

      engine.setEqualizer({ enabled: false, gains: [0, 0, 0, 0, 0, 0], loudness: false });
      const ordinary = engine.element as unknown as FakeAudio;
      expect(ordinary.currentTime).toBe(0);
      engine.setEqualizer({ enabled: true, gains: [5, 0, 0, 0, 0, 0], loudness: false });
      await vi.waitFor(() => expect(mock.context.createMediaElementSource).toHaveBeenCalledTimes(4));

      ordinary.fire("loadedmetadata");
      expect(ordinary.currentTime).toBe(42);
      expect(ordinary.play).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("recreates ordinary elements before probing a new source while EQ is active", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 206 }))
      .mockRejectedValueOnce(new Error("CORS unavailable"));
    const mock = fakeAudioContext();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("AudioContext", mock.AudioContext);

    try {
      const { engine, events } = harness();
      engine.setSource("file:///kept-song.mp3");
      engine.setEqualizer({ enabled: true, gains: [3, 0, 0, 0, 0, 0], loudness: false });
      await vi.waitFor(() => expect(mock.context.createMediaElementSource).toHaveBeenCalledTimes(2));

      engine.setSource("https://music.example.com/rest/stream?id=remote");
      const ordinary = engine.element as unknown as FakeAudio;
      expect(ordinary.crossOrigin).toBe("");
      expect(ordinary.src).toBe("https://music.example.com/rest/stream?id=remote");

      engine.setEqualizer({ enabled: true, gains: [3, 0, 0, 0, 0, 0], loudness: false });
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(events.error).toHaveBeenCalledWith(
        "This server does not allow equalizer access; playback continues without EQ", "equalizer",
      ));

      expect(engine.element).toBe(ordinary as unknown as HTMLAudioElement);
      expect(ordinary.crossOrigin).toBe("");
      engine.play();
      expect(ordinary.play).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the element that is playing", () => {
  it("marks programmatic and system seeks before a time update can count them", () => {
    const { engine, events, elements } = harness();
    const active = elements[0]!;
    engine.setSource("https://music.example.com/rest/stream?id=one");
    active.duration = 200;
    engine.seekFraction(0.75);
    expect(events.time).toHaveBeenLastCalledWith(150, 200, true);
    active.currentTime = 190;
    active.seeking = true;
    active.fire("timeupdate");
    expect(events.time).toHaveBeenLastCalledWith(190, 200, true);
    active.seeking = false;
    active.fire("seeked");
    expect(events.time).toHaveBeenLastCalledWith(190, 200, true);
    active.currentTime = 191;
    active.fire("timeupdate");
    expect(events.time).toHaveBeenLastCalledWith(191, 200);
  });

  it("is the only one whose events reach the store", () => {
    const { engine, events, elements } = harness();
    const [first, second] = elements as [FakeAudio, FakeAudio];
    engine.setSource("https://music.example.com/rest/stream?id=one");
    engine.preload("https://music.example.com/rest/stream?id=two");
    events.time.mockClear();
    events.ended.mockClear();
    events.error.mockClear();

    second.currentTime = 12;
    second.fire("timeupdate");
    second.fire("ended");
    second.fire("error");

    expect(events.time).not.toHaveBeenCalled();
    expect(events.ended).not.toHaveBeenCalled();
    expect(events.error).not.toHaveBeenCalled();

    first.currentTime = 7;
    first.fire("timeupdate");
    expect(events.time).toHaveBeenCalledWith(7, 0);
  });

  it("reports media milestones from the active element only, never from the standby or a spent one", () => {
    /* The lock screen tag is re-published on every load milestone because WebKit drops it when
       the element detaches a resource. The standby element loading ahead or the spent element
       being unloaded after a swap must not re-tag the current song. */
    const { engine, events, elements } = harness();
    const [first, second] = elements as [FakeAudio, FakeAudio];
    engine.setSource("https://music.example.com/rest/stream?id=one");
    engine.preload("https://music.example.com/rest/stream?id=two");

    first.fire("loadedmetadata");
    first.fire("canplay");
    first.fire("playing");
    first.fire("emptied");
    expect(events.milestone.mock.calls.map(([kind]) => kind)).toEqual([
      "loadedmetadata", "canplay", "playing", "emptied",
    ]);

    events.milestone.mockClear();
    second.fire("loadedmetadata");
    second.fire("canplay");
    second.fire("playing");
    second.fire("emptied");
    expect(events.milestone).not.toHaveBeenCalled();

    second.readyState = 3;
    engine.setSource("https://music.example.com/rest/stream?id=two");
    first.fire("emptied");
    first.fire("loadedmetadata");
    expect(events.milestone).not.toHaveBeenCalled();

    second.fire("loadedmetadata");
    expect(events.milestone.mock.calls.map(([kind]) => kind)).toEqual(["loadedmetadata"]);
  });

  it("keeps the level across a swap", () => {
    const { engine, elements } = harness();
    const [first, second] = elements as [FakeAudio, FakeAudio];
    engine.setSource("https://music.example.com/rest/stream?id=one");
    engine.setVolume(0.4);
    engine.setMuted(true);
    engine.preload("https://music.example.com/rest/stream?id=two");
    second.readyState = 3;

    engine.setSource("https://music.example.com/rest/stream?id=two");

    expect(engine.element).toBe(second as unknown as HTMLAudioElement);
    expect(second.volume).toBeCloseTo(0.4);
    expect(second.muted).toBe(true);
    expect(first.volume).toBeCloseTo(0.4);
  });

  it("keeps sequential iOS playback on one media element for car Bluetooth", () => {
    const { engine, elements } = harness(false, true);
    const [active, standby] = elements as [FakeAudio, FakeAudio];
    engine.setSource("https://music.example.com/rest/stream?id=one");
    engine.preload("https://music.example.com/rest/stream?id=two");

    expect(standby.src).toBe("");
    engine.setSource("https://music.example.com/rest/stream?id=two");
    engine.play();

    expect(engine.element).toBe(active as unknown as HTMLAudioElement);
    expect(active.src).toBe("https://music.example.com/rest/stream?id=two");
    expect(active.play).toHaveBeenCalledTimes(1);
  });

  it("hands the next song over on the iOS element without forcing a redundant load", () => {
    /* Assigning `src` already starts the media element's load algorithm. Calling load() again
       immediately after a track ends aborts that load on WebKit, which can cost the car/Bluetooth
       audio session before the next play() gets a chance. */
    const { engine, elements } = harness(false, true);
    const [active] = elements as [FakeAudio];
    engine.setSource("https://music.example.com/rest/stream?id=one");
    const loadsBefore = active.load.mock.calls.length;

    engine.setSource("https://music.example.com/rest/stream?id=two");

    expect(active.src).toBe("https://music.example.com/rest/stream?id=two");
    expect(active.load.mock.calls.length).toBe(loadsBefore);
  });
});

describe("taking over from another app on the car audio route", () => {
  it("declares a playback audio session before calling play", () => {
    /* iOS picks the web audio session category when playback starts. Without an explicit
       playback type, a session launched while Apple Music holds the car route can stay
       ambient/mixed: play() runs but no sound takes over the head unit. */
    const session = fakeAudioSession("ambient");
    try {
      const { engine, elements } = harness(false, true);
      const [active] = elements as [FakeAudio];
      let typeAtPlay = "";
      active.play.mockImplementation(async () => {
        typeAtPlay = session.type;
        active.paused = false;
        active.ended = false;
        active.fire("play");
        active.fire("playing");
      });

      engine.setSource("https://music.example.com/rest/stream?id=one");
      engine.play();

      expect(session.type).toBe("playback");
      expect(typeAtPlay).toBe("playback");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("resumes an interrupted play when the platform audio session becomes active again", () => {
    const session = fakeAudioSession();
    try {
      const { engine, elements } = harness(false, true);
      const [active] = elements as [FakeAudio];
      engine.setSource("https://music.example.com/rest/stream?id=one");
      engine.play();
      session.state = "interrupted";
      active.pause(); // Apple Music or the car route takes the session

      session.state = "active";
      session.fire("statechange");

      expect(active.play).toHaveBeenCalledTimes(2);
      expect(active.paused).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not resume after the listener deliberately paused", () => {
    const session = fakeAudioSession();
    try {
      const { engine, elements } = harness(false, true);
      const [active] = elements as [FakeAudio];
      engine.setSource("https://music.example.com/rest/stream?id=one");
      engine.play();
      engine.pause();

      session.state = "active";
      session.fire("statechange");

      expect(active.play).toHaveBeenCalledTimes(1);
      expect(active.paused).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("a Bluetooth route that disappears", () => {
  it("pauses when the platform does not report an interruption, and never resumes on the speaker", () => {
    const session = fakeAudioSession();
    try {
      const { engine, events, elements } = harness();
      const [first] = elements as [FakeAudio];
      engine.setSource("https://music.example.com/rest/stream?id=one");
      engine.play();
      events.playing.mockClear();

      session.state = "active";
      first.currentTime = 32;
      first.pause(); // WebKit pauses the element when the Bluetooth route goes away

      expect(events.playing).toHaveBeenLastCalledWith(false);
      expect(first.paused).toBe(true);

      engine.recover();
      session.fire("statechange");

      expect(first.play).toHaveBeenCalledTimes(1);
      expect(first.paused).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("leaves a pause the listener asked for paused", () => {
    const { engine, elements } = harness();
    const [first] = elements as [FakeAudio];
    engine.setSource("https://music.example.com/rest/stream?id=one");
    engine.play();
    engine.pause();
    const playsBefore = first.play.mock.calls.length;

    engine.recover();

    expect(first.play).toHaveBeenCalledTimes(playsBefore);
    expect(first.paused).toBe(true);
  });

  it("restarts an ended track from zero when play is pressed after the queue ends", () => {
    const { engine, elements } = harness();
    const [first] = elements as [FakeAudio];
    engine.setSource("https://music.example.com/rest/stream?id=one");
    engine.play();
    first.currentTime = 200;
    first.duration = 200;
    first.ended = true;
    engine.pause();

    engine.play();

    expect(first.currentTime).toBe(0);
    expect(first.play).toHaveBeenCalledTimes(2);
  });

  it("keeps the intent through a platform refusal, and a later signal asks again", async () => {
    const { engine, events, elements } = harness();
    const [first] = elements as [FakeAudio];
    first.play.mockRejectedValue(
      Object.assign(new Error("no gesture while the car session deactivates"), { name: "NotAllowedError" }),
    );
    engine.setSource("https://music.example.com/rest/stream?id=one");
    engine.play();
    await Promise.resolve();
    await Promise.resolve();
    expect(events.playing).toHaveBeenLastCalledWith(false);
    expect(events.error).toHaveBeenCalledWith("The app was not allowed to start the sound");

    first.play.mockImplementation(async () => {
      first.paused = false;
      first.ended = false;
      first.fire("play");
      first.fire("playing");
    });
    const playsBefore = first.play.mock.calls.length;
    engine.recover();

    expect(first.play.mock.calls.length).toBeGreaterThan(playsBefore);
    expect(first.paused).toBe(false);
  });
});

describe("a refusal to start", () => {
  /* The defect this pins: `play()` rejects for reasons that are not "the file is broken", and a
     silent catch made all of them look the same — the button went back to play and nothing said
     why, which on a phone reads as the app pausing a song in the middle of a queue. WebKit names
     the policy (`NotAllowedError`) separately from the file, so the message can too. */
  it("names the media policy instead of saying nothing", async () => {
    const { engine, events, elements } = harness();
    const [first] = elements as [FakeAudio];
    first.play.mockRejectedValueOnce(
      Object.assign(new Error("no gesture"), { name: "NotAllowedError" }),
    );

    engine.setSource("https://music.example.com/rest/stream?id=one");
    engine.play();
    await Promise.resolve();
    await Promise.resolve();

    expect(events.playing).toHaveBeenCalledWith(false);
    expect(events.error).toHaveBeenCalledWith("The app was not allowed to start the sound");
  });

  it("says the file cannot be played when that is the reason", async () => {
    const { engine, events, elements } = harness();
    const [first] = elements as [FakeAudio];
    first.play.mockRejectedValueOnce(
      Object.assign(new Error("bad codec"), { name: "NotSupportedError" }),
    );

    engine.setSource("https://music.example.com/rest/stream?id=one");
    engine.play();
    await Promise.resolve();
    await Promise.resolve();

    expect(events.error).toHaveBeenCalledWith("This file cannot be played in this app");
  });

  it("ignores an aborted play instead of calling the sound broken", async () => {
    const { engine, events, elements } = harness();
    const [first] = elements as [FakeAudio];
    first.play.mockRejectedValueOnce(
      Object.assign(new Error("load interrupted playback"), { name: "AbortError" }),
    );

    engine.setSource("https://music.example.com/rest/stream?id=one");
    engine.play();
    await Promise.resolve();
    await Promise.resolve();

    expect(events.error).not.toHaveBeenCalled();
  });
});

describe("a phone's stream format", () => {
  it("asks the server to transcode only when playback is single-element iPhone WebKit", () => {
    const desktop = harness(false, false).engine;
    const phone = harness(false, true).engine;

    expect(desktop.streamOptions).toBeUndefined();
    // Stored .m4a files can carry an attached cover video that iOS refuses; MP3 strips it.
    expect(phone.streamOptions).toEqual({ format: "mp3" });
  });
});

describe("failed media requests", () => {
  it("stops on a mid-song network failure and retries only on Play, at the same position", () => {
    const { engine, elements, events } = harness(true, true);
    const audio = elements[0]!;
    engine.setSource("https://server.test/one");
    engine.play();
    audio.currentTime = 53;
    audio.error = { code: 2 };
    audio.fire("error");
    expect(events.playing).toHaveBeenLastCalledWith(false);
    expect(events.loading).toHaveBeenLastCalledWith(false);
    engine.recover();
    expect(audio.play).toHaveBeenCalledTimes(1);
    engine.play();
    expect(audio.load).toHaveBeenCalledTimes(1);
    expect(audio.play).toHaveBeenCalledTimes(2);
    expect(engine.element).toBe(audio);
    audio.error = null;
    audio.fire("loadedmetadata");
    expect(audio.currentTime).toBe(53);
    engine.pause();
    engine.play();
    expect(audio.load).toHaveBeenCalledTimes(1);
  });

  it("keeps the original position across retries and respects pause before metadata", () => {
    const { engine, elements } = harness(true, true);
    const audio = elements[0]!;
    engine.setSource("https://server.test/one");
    audio.currentTime = 42;
    for (let attempt = 0; attempt < 2; attempt++) {
      audio.error = { code: 2 };
      audio.fire("error");
      engine.play();
      expect(audio.currentTime).toBe(0);
    }
    engine.pause();
    audio.error = null;
    audio.fire("loadedmetadata");
    engine.recover();
    expect(audio.currentTime).toBe(42);
    expect(audio.paused).toBe(true);
    expect(audio.play).toHaveBeenCalledTimes(2);
  });

  it("never seeks the next track to a failed song's retry position", () => {
    const { engine, elements } = harness(true, true);
    const audio = elements[0]!;
    engine.setSource("https://server.test/one");
    audio.currentTime = 53;
    audio.error = { code: 2 };
    audio.fire("error");
    engine.play();
    engine.setSource("https://server.test/two");
    audio.error = null;
    audio.fire("loadedmetadata");
    expect(audio.currentTime).toBe(0);
  });

  it("does not promote a partially buffered standby with a failed request", () => {
    const { engine, elements, events } = harness();
    engine.setSource("https://server.test/one");
    engine.preload("https://server.test/two");
    const standby = elements[1]!;
    standby.readyState = 2;
    standby.error = { code: 2 };
    standby.fire("error");
    expect(events.error).not.toHaveBeenCalled();
    engine.setSource("https://server.test/two");
    expect(engine.element).toBe(elements[0]);
    expect(elements[0]!.src).toBe("https://server.test/two");
  });
});
