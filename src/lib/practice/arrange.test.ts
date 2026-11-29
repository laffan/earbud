import { describe, expect, it } from 'vitest';
import type { PianoNote } from '../transcription/types';
import { arrange, arrangementAbc, arrangementNotes, progressionText } from './arrange';

const ODE = [
  [71, 71, 72, 74],
  [74, 72, 71, 69],
  [67, 67, 69, 71],
  [71, 69, 69, 69],
];
const G_SCALE = [
  [67, 69, 71, 72],
  [74, 76, 78, 79],
  [79, 78, 76, 74],
  [72, 71, 69, 67],
];

/** A tune in quarters at 100 BPM from 1 s, played a little loosely, with a ghost note. */
function played(bars = ODE): PianoNote[] {
  const beat = 0.6;
  const notes: PianoNote[] = [];
  bars.flat().forEach((pitch, i) => {
    const jitter = ((i * 37) % 7) / 100 - 0.03;
    notes.push({ pitch, startTime: 1 + i * beat + jitter, endTime: 1 + (i + 1) * beat - 0.05, velocity: 90 });
  });
  notes.push({ pitch: 55, startTime: 1.01, endTime: 1.03, velocity: 20 });
  return notes;
}

describe('arrange', () => {
  const G = { tonic: 7, mode: 'major' as const };
  const base = { bpm: 100, downbeat: 1, meter: { beats: 4 }, grid: 2 as const, hand: 'right' as const, style: 'block' as const, palette: 'diatonic' as const, perBar: 1 as const, key: G };

  it('finds the key from the melody', () => {
    const a = arrange(played(G_SCALE), { ...base, key: null });
    expect(a.key).toEqual(G);
    expect(a.keyFound).toBe(true);
  });

  it('finds the chords and a left-hand accompaniment', () => {
    const a = arrange(played(), base);
    expect(a.keyFound).toBe(false);
    expect(a.bars).toBe(4);
    expect(a.melody.map((n) => n.start)).toEqual(Array.from({ length: 16 }, (_, i) => i * 4));
    expect(progressionText(a)).toBe('G – D – G – D');
    expect(a.accompaniment.every((n) => n.pitch < 71)).toBe(true);
  });

  it('writes the score with the melody on the treble staff, and plays both parts', () => {
    const a = arrange(played(), { ...base, style: 'oompah' });
    const abc = arrangementAbc(a, { meter: { beats: 4 }, bpm: 100, hand: 'right', barsPerLine: 2 });
    expect(abc).toContain('K:G');
    expect(abc.split('\n').filter((l) => l.startsWith('[V:RH]'))).toHaveLength(2);
    expect(abc).toMatch(/\[V:RH\] "G"B4 B4 c4 d4/);
    const notes = arrangementNotes(a, 100, { melody: true, accompaniment: true });
    expect(notes.length).toBeGreaterThan(a.melody.length);
    expect(arrangementNotes(a, 100, { melody: false, accompaniment: true }).every((n) => n.pitch < 71)).toBe(true);
  });

  it('puts a left-hand melody on the bass staff with the accompaniment above it', () => {
    const low = played().map((n) => ({ ...n, pitch: n.pitch - 24 }));
    const a = arrange(low, { ...base, hand: 'left' });
    expect(Math.min(...a.accompaniment.map((n) => n.pitch))).toBeGreaterThan(Math.max(...a.melody.map((n) => n.pitch)));
    const abc = arrangementAbc(a, { meter: { beats: 4 }, bpm: 100, hand: 'left', barsPerLine: 4 });
    expect(abc).toMatch(/\[V:LH\] B,,4 B,,4 C,4 D,4/);
  });
});
