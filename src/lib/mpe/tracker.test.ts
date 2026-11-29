import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { synthesize } from '../testing/synth';
import type { Calibration } from './model';
import { JitMpeStream, type MpeFrame } from './stream';
import { NoteTracker, type TrackedNote } from './tracker';

function stream() {
  return JitMpeStream.fromFiles(
    readFileSync(new URL('../../../public/models/jit-mpe/S-s1.safetensors', import.meta.url)),
    JSON.parse(readFileSync(new URL('../../../public/models/jit-mpe/S-s1.calibration.json', import.meta.url), 'utf8')) as Calibration,
  );
}

function track(frames: MpeFrame[], tracker = new NoteTracker()): TrackedNote[] {
  const done: TrackedNote[] = [];
  for (const f of frames) for (const e of tracker.push(f)) if (e.type === 'off') done.push(e.note);
  for (const e of tracker.flush(frames[frames.length - 1].time)) done.push(e.note);
  return done.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

describe('NoteTracker', () => {
  it('debounces flickering frames', () => {
    const frame = (i: number, notes: number[]): MpeFrame => ({ frame: i, time: (i + 1) * 0.02, notes, probability: new Float32Array(88), onset: new Float32Array(88).fill(-5), levelDb: -20 });
    const pattern = [[60], [], [60], [60], [60], [], [60], [60], [], [], [], [], []];
    const notes = track(pattern.map((n, i) => frame(i, n)));
    expect(notes).toHaveLength(1);
    expect(notes[0].pitch).toBe(60);
  });

  it('hears a melody with repeated notes over left-hand chords (synthesized piano tones)', () => {
    // E5 E5 F5 G5 | G5 F5 E5 D5 in quarters at 100 BPM, over C3–E3–G3 then G2–B2–D3.
    const q = 0.6;
    const melody = [76, 76, 77, 79, 79, 77, 76, 74];
    const tones = melody.map((pitch, i) => ({ pitch, start: 0.3 + i * q, end: 0.3 + i * q + q * 0.92, gain: 0.16 }));
    for (const pitch of [48, 52, 55]) tones.push({ pitch, start: 0.3, end: 0.3 + 4 * q - 0.05, gain: 0.08 });
    for (const pitch of [43, 47, 50]) tones.push({ pitch, start: 0.3 + 4 * q, end: 0.3 + 8 * q - 0.05, gain: 0.08 });
    const audio = synthesize(tones, 44100, 0.3 + 8 * q + 0.6);
    const notes = track(stream().push(audio));
    const upper = notes.filter((n) => n.pitch >= 60);
    expect(upper.map((n) => n.pitch)).toEqual(melody);
    upper.forEach((n, i) => expect(Math.abs(n.start - (0.3 + i * q))).toBeLessThan(0.08));
    const lower = new Set(notes.filter((n) => n.pitch < 60 && n.start < 0.5).map((n) => n.pitch));
    expect(lower).toEqual(new Set([48, 52, 55]));
  });
});
