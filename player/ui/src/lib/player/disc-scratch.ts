/** The fullscreen record's own sound. One short-lived, decoded copy, separate from the
 * media element so the hand can read the music forwards or backwards while it is paused.
 *
 * Same model as the site: the decoded copy is read continuously at the hand's measured speed,
 * the voice is re-anchored only when it drifts far enough to be heard, and band-passed noise
 * answers instantly until the decode lands (or when the track cannot be decoded at all).
 */
const MAX_BYTES = 32 * 1024 * 1024;
const SAMPLE_RATE = 22050;
/** Seconds of music per full turn of the record. */
export const DISC_TURN_SECONDS = 12;

async function readAudio(url: string, signal: AbortSignal): Promise<ArrayBuffer | null> {
  const response = await fetch(url, { signal });
  if (!response.ok || Number(response.headers.get("content-length")) > MAX_BYTES) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  if (signal.aborted) return null;
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes.buffer;
}

export class DiscScratch {
  #context: AudioContext | null = null;
  #buffer: AudioBuffer | null = null;
  #reverse: AudioBuffer | null = null;
  #noise: AudioBuffer | null = null;
  #wantedUrl: string | null = null;
  #url: string | null = null;
  #loading = false;
  #attempt: AbortController | null = null;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #voice: {
    source: AudioBufferSourceNode;
    gain: GainNode;
    ctx: AudioContext;
    anchorPos: number;
    anchorAt: number;
    rate: number;
    dir: number;
  } | null = null;
  #noiseVoice: {
    source: AudioBufferSourceNode;
    gain: GainNode;
    ctx: AudioContext;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  #raf = 0;
  #target = 0;
  #omega = 0;
  #lastStamp = 0;
  #volume = 0;

  get ready(): boolean {
    return this.#buffer !== null;
  }

  /**
   * Start decoding the current track. Already claimed (loading, loaded, or holding a short
   * retry pause after a failed decode) is a no-op, as on the site.
   */
  async prepare(url: string): Promise<void> {
    if (!url) return;
    this.#wantedUrl = url;
    if (this.#url === url) return;
    this.#attempt?.abort();
    clearTimeout(this.#retry);
    const attempt = new AbortController();
    this.#attempt = attempt;
    this.#url = url;
    this.#buffer = null;
    this.#reverse = null;
    this.#loading = true;
    try {
      const bytes = await readAudio(url, attempt.signal);
      if (!bytes) throw new Error("scratch fetch failed");
      // Decode without activating an output device while the real player is running.
      const decoder = new OfflineAudioContext(1, 1, SAMPLE_RATE);
      const buffer = await decoder.decodeAudioData(bytes);
      if (attempt.signal.aborted || this.#attempt !== attempt) return;
      this.#buffer = buffer;
    } catch {
      // No scratch sound is a loss of polish, never of playback. Forget the failed claim
      // after a pause so a broken file cannot fetch on every animation frame, and a later
      // spin can try again.
      if (attempt.signal.aborted || this.#attempt !== attempt) return;
      this.#retry = setTimeout(() => {
        if (this.#attempt === attempt && !this.#buffer) this.#url = null;
      }, 5000);
    } finally {
      if (this.#attempt === attempt) this.#loading = false;
    }
  }

  /** Called from the pointer gesture, where WebKit permits starting an audio context. */
  unlock(): void {
    try {
      if (!this.#context) {
        const Context = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Context) return;
        try { this.#context = new Context({ sampleRate: SAMPLE_RATE }); }
        catch { this.#context = new Context(); }
      }
      if (this.#context.state !== "running") void this.#context.resume().catch(() => {});
    } catch {
      // The record still seeks on a device that does not expose Web Audio.
    }
  }

  #rate(omega: number): number {
    return omega * DISC_TURN_SECONDS / (2 * Math.PI);
  }

  #reversed(context: AudioContext, source: AudioBuffer): AudioBuffer {
    if (this.#reverse) return this.#reverse;
    const buffer = context.createBuffer(source.numberOfChannels, source.length, source.sampleRate);
    for (let channel = 0; channel < source.numberOfChannels; channel++) {
      const from = source.getChannelData(channel);
      const to = buffer.getChannelData(channel);
      for (let i = 0; i < from.length; i++) to[i] = from[from.length - 1 - i]!;
    }
    this.#reverse = buffer;
    return buffer;
  }

  /** Follow the hand: position in seconds and angular speed in radians/second. */
  move(position: number, omega: number, volume: number): void {
    this.#target = position;
    this.#omega = omega;
    this.#volume = volume;
    this.#lastStamp = performance.now();
    if (!this.#raf) this.#raf = requestAnimationFrame(() => this.#tick());
  }

  #tick(): void {
    this.#raf = 0;
    // A hand that stopped moving is a record that stopped: no pointermove has arrived, so
    // the last measured speed is stale and must not keep the sound running.
    const omega = performance.now() - this.#lastStamp > 160 ? 0 : this.#omega;
    if (Math.abs(omega) < .25) {
      this.#silenceVoice();
      this.#silenceNoise();
    } else {
      const context = this.#context;
      if (context) {
        if (!this.#buffer) {
          if (!this.#loading && this.#wantedUrl && this.#url !== this.#wantedUrl) {
            void this.prepare(this.#wantedUrl);
          }
          this.#noisePlay(Math.min(3, Math.max(.4, this.#rate(omega))), omega < 0 ? -1 : 1);
        } else {
          this.#silenceNoise();
          const speed = Math.min(4, Math.max(.0625, this.#rate(omega)));
          const direction = omega < 0 ? -1 : 1;
          const voice = this.#voice;
          const predicted = voice
            ? voice.anchorPos + voice.dir * voice.rate * (context.currentTime - voice.anchorAt)
            : NaN;
          if (!voice || voice.dir !== direction || Math.abs(predicted - this.#target) > .35
              || Math.abs(voice.rate - speed) > voice.rate * .4) {
            this.#play(this.#target, speed, direction);
          } else {
            voice.source.playbackRate.setTargetAtTime(speed, context.currentTime, .04);
          }
        }
      }
    }
    this.#raf = requestAnimationFrame(() => this.#tick());
  }

  #play(position: number, rate: number, direction: number): void {
    const context = this.#context;
    if (!context || !this.#buffer) return;
    const buffer = direction < 0 ? this.#reversed(context, this.#buffer) : this.#buffer;
    this.#silenceVoice();
    const span = buffer.duration;
    // A reversed buffer reads original time p at (span - p), so one mapping covers both.
    const offset = Math.max(0, Math.min(span - .05, direction < 0 ? span - position : position));
    try {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = rate;
      const gain = context.createGain();
      gain.gain.value = 0;
      source.connect(gain);
      gain.connect(context.destination);
      const now = context.currentTime;
      const level = Math.max(0, Math.min(1, this.#volume));
      gain.gain.setTargetAtTime(level, now, .008);
      source.start(now, offset);
      this.#voice = {
        source, gain, ctx: context,
        anchorPos: position, anchorAt: now, rate, dir: direction,
      };
    } catch {
      // The record still seeks.
    }
  }

  #noisePlay(speed: number, direction: number): void {
    const context = this.#context;
    if (!context) return;
    if (!this.#noise) {
      const length = Math.floor(context.sampleRate * .5);
      const noise = context.createBuffer(1, length, context.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * .7;
      this.#noise = noise;
    }
    const armedWatchdog = () => setTimeout(() => this.#silenceNoise(), 420);
    if (this.#noiseVoice) {
      this.#noiseVoice.source.playbackRate.setTargetAtTime(speed, context.currentTime, .05);
      clearTimeout(this.#noiseVoice.timer);
      this.#noiseVoice.timer = armedWatchdog();
      return;
    }
    try {
      const source = context.createBufferSource();
      source.buffer = this.#noise;
      source.loop = true;
      source.playbackRate.value = speed;
      const band = context.createBiquadFilter();
      band.type = "bandpass";
      band.frequency.value = 1100 + 900 * Math.min(1, speed);
      band.Q.value = .9;
      const gain = context.createGain();
      gain.gain.value = 0;
      source.connect(band);
      band.connect(gain);
      gain.connect(context.destination);
      const level = this.#volume <= 0 ? 0 : Math.max(.25, Math.min(1, this.#volume || .85));
      const now = context.currentTime;
      gain.gain.setTargetAtTime(level * .22, now, .012);
      source.start(now);
      this.#noiseVoice = { source, gain, ctx: context, timer: armedWatchdog() };
      void direction;
    } catch {
      // The record still seeks.
    }
  }

  #silenceVoice(): void {
    const voice = this.#voice;
    if (!voice) return;
    this.#voice = null;
    try {
      const now = voice.ctx.currentTime;
      voice.gain.gain.setTargetAtTime(0, now, .015);
      voice.source.stop(now + .08);
    } catch { /* already stopped */ }
  }

  #silenceNoise(): void {
    const voice = this.#noiseVoice;
    if (!voice) return;
    clearTimeout(voice.timer);
    this.#noiseVoice = null;
    try {
      const now = voice.ctx.currentTime;
      voice.gain.gain.setTargetAtTime(0, now, .02);
      voice.source.stop(now + .1);
    } catch { /* already stopped */ }
  }

  silence(): void {
    this.#silenceVoice();
    this.#silenceNoise();
  }

  end(): void {
    if (this.#raf) {
      cancelAnimationFrame(this.#raf);
      this.#raf = 0;
    }
    this.#omega = 0;
    this.#lastStamp = 0;
    this.silence();
  }

  release(): void {
    this.end();
    this.#attempt?.abort();
    this.#attempt = null;
    clearTimeout(this.#retry);
    this.#retry = undefined;
    this.#wantedUrl = null;
    this.#url = null;
    this.#loading = false;
    this.#buffer = this.#reverse = this.#noise = null;
    if (this.#context) void this.#context.close().catch(() => {});
    this.#context = null;
  }
}
