/**
 * A played melody as notation: one line of notes (the top or bottom of what was played), on a grid of steps
 * (16th notes) from a downbeat at a known tempo.
 */
import type { PianoNote } from '../transcription/types';

/** Steps (16th notes) per quarter-note beat. */
export const STEPS_PER_BEAT = 4;

export interface Meter {
  /** Quarter-note beats per bar (2, 3 or 4). */
  beats: number;
}

/** A note on the step grid. Pitches sound together when they share start and length (a chord). */
export interface GridNote {
  pitch: number;
  /** Steps from the first downbeat. */
  start: number;
  length: number;
  velocity: number;
}

export interface ExtractOptions {
  /** Which line: the highest notes (a right-hand melody) or the lowest (left hand). */
  voice?: 'top' | 'bottom';
  /** Notes starting this close together are one onset (s). */
  onsetWindow?: number;
  /** Shorter notes are dropped (s). */
  minDuration?: number;
  /** Notes quieter than this, relative to the loudest, are dropped (velocity ratio). */
  minRelativeVelocity?: number;
}

/**
 * The melody line of a transcription: at each onset the top (or bottom) note, each note cut where the next
 * begins. Very short and very soft notes (often ghost notes from the piano's harmonics) go first.
 */
export function extractMelody(notes: PianoNote[], options: ExtractOptions = {}): PianoNote[] {
  const window = options.onsetWindow ?? 0.05;
  const minDuration = options.minDuration ?? 0.06;
  const loudest = notes.reduce((m, n) => Math.max(m, n.velocity), 0);
  const floor = loudest * (options.minRelativeVelocity ?? 0.3);
  const kept = notes
    .filter((n) => n.endTime - n.startTime >= minDuration && n.velocity >= floor)
    .sort((a, b) => a.startTime - b.startTime || b.pitch - a.pitch);
  const top = (options.voice ?? 'top') === 'top';
  const line: PianoNote[] = [];
  let i = 0;
  while (i < kept.length) {
    const t0 = kept[i].startTime;
    let j = i;
    while (j < kept.length && kept[j].startTime - t0 <= window) j++;
    const cluster = withoutOvertones(kept.slice(i, j));
    let pick = cluster[0];
    for (const n of cluster) if (top ? n.pitch > pick.pitch : n.pitch < pick.pitch) pick = n;
    // A note sounding on from the previous onset above (below) it hides this one: it is the inner voice.
    const prev = line[line.length - 1];
    const hidden = prev && prev.endTime > pick.startTime + 0.08 && (top ? prev.pitch > pick.pitch + 2 : prev.pitch < pick.pitch - 2) && pick.startTime - prev.startTime < 0.25;
    if (!hidden) line.push({ ...pick });
    i = j;
  }
  for (let k = 0; k < line.length - 1; k++) {
    line[k].endTime = Math.min(line[k].endTime, line[k + 1].startTime);
  }
  return line.filter((n) => n.endTime - n.startTime >= minDuration * 0.5);
}

/** Octave, octave and a fifth, two octaves: where a note's strong overtones land. */
const OVERTONES = [12, 19, 24];

/**
 * Notes struck together, without the ones that are only an overtone of another (a transcription often reports the
 * octave above a note, quieter): a note at an overtone of a louder note in the same onset goes.
 */
export function withoutOvertones(cluster: PianoNote[]): PianoNote[] {
  const kept = cluster.filter((n) => !cluster.some((m) => m !== n && OVERTONES.includes(n.pitch - m.pitch) && n.velocity < 0.75 * m.velocity));
  return kept.length ? kept : cluster;
}

/**
 * The downbeat moved by up to half a beat so that most notes start on beats or half beats (the input's latency,
 * or a player a little behind the click, shifts them all alike). Shifts are tried every 1/16 of a beat; the
 * smallest wins a tie.
 */
export function refineDownbeat(notes: PianoNote[], bpm: number, downbeat: number): number {
  if (notes.length < 3) return downbeat;
  const beat = 60 / bpm;
  const fit = (shift: number) => {
    let score = 0;
    for (const n of notes) {
      const pos = (n.startTime - downbeat - shift) / beat;
      const toBeat = Math.abs(pos - Math.round(pos));
      const toHalf = Math.abs(pos * 2 - Math.round(pos * 2)) / 2;
      score += Math.max(0, 1 - toBeat / 0.12) + 0.5 * Math.max(0, 1 - toHalf / 0.08);
    }
    return score;
  };
  let best = 0;
  let bestScore = fit(0) + 0.25;
  for (let k = -8; k < 8; k++) {
    if (k === 0) continue;
    const shift = (k / 16) * beat;
    const score = fit(shift) - Math.abs(k) * 0.01;
    if (score > bestScore) {
      bestScore = score;
      best = shift;
    }
  }
  return downbeat + best;
}

export interface QuantizeOptions {
  bpm: number;
  /** Seconds at which bar 1 beat 1 falls. */
  downbeat: number;
  meter: Meter;
  /** Grid in steps: 1 (16ths) or 2 (8ths). */
  grid?: number;
}

export interface QuantizedMelody {
  notes: GridNote[];
  /** Whole bars covering the notes. */
  bars: number;
}

/**
 * Snap notes to the grid. Starts go to the nearest grid line; ends too, at least one grid step after the start
 * and never past the next note. Notes before the downbeat start a pickup bar; empty bars at the start are dropped.
 */
export function quantizeMelody(notes: PianoNote[], options: QuantizeOptions): QuantizedMelody {
  const grid = options.grid ?? 2;
  const stepSeconds = 60 / options.bpm / STEPS_PER_BEAT;
  const barSteps = options.meter.beats * STEPS_PER_BEAT;
  const snap = (t: number) => Math.round((t - options.downbeat) / stepSeconds / grid) * grid;
  const sorted = [...notes].sort((a, b) => a.startTime - b.startTime);
  let out: GridNote[] = [];
  for (const n of sorted) {
    const start = snap(n.startTime);
    let end = snap(n.endTime);
    if (end <= start) end = start + grid;
    const last = out[out.length - 1];
    if (last && last.start === start) {
      // Two notes on one grid line: keep the louder (longer on a tie).
      if (n.velocity > last.velocity || (n.velocity === last.velocity && end - start > last.length)) {
        out[out.length - 1] = { pitch: n.pitch, start, length: end - start, velocity: n.velocity };
      }
      continue;
    }
    if (last && last.start + last.length > start) last.length = start - last.start;
    out.push({ pitch: n.pitch, start, length: end - start, velocity: Math.round(n.velocity) });
  }
  if (out.length === 0) return { notes: [], bars: 1 };
  // A pickup (notes before the downbeat): start one bar earlier. Empty bars before the first note: drop them.
  const first = out[0].start;
  const shift = first < 0 ? Math.ceil(-first / barSteps) * barSteps : -Math.floor(first / barSteps) * barSteps;
  out = out.map((n) => ({ ...n, start: n.start + shift }));
  const end = out.reduce((m, n) => Math.max(m, n.start + n.length), 0);
  return { notes: out, bars: Math.max(1, Math.ceil(end / barSteps)) };
}

/** Notes of the grid back in seconds (for playback). */
export function gridToNotes(notes: GridNote[], bpm: number, offset = 0): PianoNote[] {
  const step = 60 / bpm / STEPS_PER_BEAT;
  return notes.map((n) => ({
    pitch: n.pitch,
    startTime: offset + n.start * step,
    endTime: offset + (n.start + n.length) * step,
    velocity: n.velocity,
  }));
}
