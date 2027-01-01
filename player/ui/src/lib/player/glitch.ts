/* Maps the track's normalized RMS envelopes (same 0..1 values that drive the compact wave) to
 * the glitch strength. Louder, bass-heavy and treble-heavy moments each push it further; the
 * result stays in 0..1 so the shader keeps its reference split/shift ceiling. */
import type { TrackAnalysis } from "./envelope";

function sample(band: Float32Array, progress: number): number {
  if (!band.length) return 0;
  const at = Math.min(1, Math.max(0, progress)) * (band.length - 1);
  const low = Math.floor(at);
  const high = Math.min(band.length - 1, low + 1);
  const mix = at - low;
  return (band[low] ?? 0) * (1 - mix) + (band[high] ?? 0) * mix;
}

export function glitchAmount(analysis: TrackAnalysis | null, progress: number): number {
  if (!analysis) return 0;
  const loudness = sample(analysis.envelope, progress);
  const heavy = sample(analysis.bass, progress);
  const treble = sample(analysis.treble, progress);
  const raw = loudness * 0.55 + heavy * 0.25 + treble * 0.2;
  return Math.max(0, Math.min(1, Math.pow(Math.max(0, raw), 0.85)));
}
