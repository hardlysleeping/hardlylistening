const FRAMES = 512;

function normalizeEnvelope(out: Float32Array): Float32Array {
  let max = 0;
  for (const value of out) if (value > max) max = value;
  if (max > 0.0001) {
    for (let i = 0; i < out.length; i += 1) out[i] = Math.pow(out[i]! / max, 1.4);
  }
  return out;
}

/** Same RMS envelope as the website, decoded off the output device at a phone-friendly rate. */
export function audioEnvelope(buffer: AudioBuffer): Float32Array {
  const out = new Float32Array(FRAMES);
  const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) => buffer.getChannelData(i));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * buffer.length / out.length), b = Math.floor((i + 1) * buffer.length / out.length);
    let sum = 0, count = 0;
    for (let j = a; j < b; j++) for (const channel of channels) { sum += channel[j]! ** 2; count++; }
    out[i] = count ? Math.sqrt(sum / count) : 0;
  }
  return normalizeEnvelope(out);
}

/** The track's loudness, bass weight and treble energy, each on the envelope's 0..1 scale. */
export interface TrackAnalysis {
  envelope: Float32Array;
  bass: Float32Array;
  treble: Float32Array;
}

export function audioBands(buffer: AudioBuffer): TrackAnalysis {
  const channel = buffer.getChannelData(0);
  const length = buffer.length;
  const envelope = audioEnvelope(buffer);
  const bass = new Float32Array(FRAMES);
  const treble = new Float32Array(FRAMES);
  const sumBass = new Float64Array(FRAMES);
  const sumTreble = new Float64Array(FRAMES);
  const counts = new Uint32Array(FRAMES);
  const sampleRate = buffer.sampleRate || 8000;
  const bassAlpha = 1 - Math.exp(-2 * Math.PI * 180 / sampleRate);
  const trebleAlpha = 1 - Math.exp(-2 * Math.PI * 2200 / sampleRate);
  let low = 0, highPass = 0;
  for (let i = 0; i < length; i += 1) {
    const sample = channel[i] ?? 0;
    low += bassAlpha * (sample - low);
    highPass += trebleAlpha * (sample - highPass);
    const high = sample - highPass;
    const frame = Math.min(FRAMES - 1, Math.floor(i * FRAMES / length));
    sumBass[frame]! += low * low;
    sumTreble[frame]! += high * high;
    counts[frame]! += 1;
  }
  for (let i = 0; i < FRAMES; i += 1) {
    const count = counts[i]! || 1;
    bass[i] = Math.sqrt(sumBass[i]! / count);
    treble[i] = Math.sqrt(sumTreble[i]! / count);
  }
  return { envelope, bass: normalizeEnvelope(bass), treble: normalizeEnvelope(treble) };
}

async function readAudioBuffer(url: string, signal: AbortSignal): Promise<AudioBuffer | null> {
  if (signal.aborted) return null;
  const response = await fetch(url, { signal });
  if (!response.ok) return null;
  const limit = 32 * 1024 * 1024;
  if (Number(response.headers.get('content-length')) > limit) { await response.body?.cancel(); return null; }
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  if (signal.aborted) return null;
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
  const context = new OfflineAudioContext(1, 1, 8000);
  return context.decodeAudioData(bytes.buffer);
}

let decoding: Promise<unknown> = Promise.resolve();
/** Serialized decodes bound peak memory; aborts stop stale network work. No output AudioContext. */
export function loadAnalysis(url: string, signal: AbortSignal): Promise<TrackAnalysis | null> {
  const task = decoding.catch(() => {}).then(async () => {
    const buffer = await readAudioBuffer(url, signal);
    return buffer && !signal.aborted ? audioBands(buffer) : null;
  }).catch(() => null);
  decoding = task;
  return task;
}

/** The wave envelope alone (the original entry point). */
export function loadEnvelope(url: string, signal: AbortSignal): Promise<Float32Array | null> {
  return loadAnalysis(url, signal).then((analysis) => analysis?.envelope ?? null);
}
