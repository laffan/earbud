import { describe, expect, it } from 'vitest';
import { chordLabel } from '../music/chordId';
import { ChordFollower, placeMissing } from './chordMode';

const C = { tonic: 0, mode: 'major' as const };

/** Strike keys at `t` (a little apart, like a hand), and update every 20 ms until `until`. */
function strike(f: ChordFollower, keys: number[], t: number, spread = 0.015) {
  keys.forEach((k, i) => f.noteOn(k, t + i * spread));
}
function release(f: ChordFollower, keys: number[], t: number) {
  keys.forEach((k) => f.noteOff(k, t));
}
function run(f: ChordFollower, from: number, to: number) {
  let s = f.update(from);
  for (let t = from; t <= to; t += 0.02) s = f.update(t);
  return s;
}
const name = (s: ReturnType<ChordFollower['update']>) => (s.shown?.reading.chord ? chordLabel(s.shown.reading.chord, C) : null);

describe('ChordFollower', () => {
  it('names the chord played and keeps it after the keys are let go', () => {
    const f = new ChordFollower({ key: C });
    strike(f, [48, 52, 55], 0);
    expect(name(run(f, 0, 0.3))).toBe('C');
    release(f, [48, 52, 55], 0.5);
    const after = run(f, 0.3, 1.5);
    expect(name(after)).toBe('C');
    expect(after.sounding).toEqual([]);
  });

  it('does not rename the chord as its keys are let go one by one', () => {
    const f = new ChordFollower({ key: C });
    strike(f, [48, 52, 55, 59], 0); // Cmaj7
    run(f, 0, 0.3);
    release(f, [48], 0.4); // E G B (Em) is left, but nothing new was struck
    const s = run(f, 0.3, 0.8);
    expect(name(s)).toBe('Cmaj7');
    expect(s.history).toHaveLength(1);
  });

  it('follows a progression and writes it as a bar a chord', () => {
    const f = new ChordFollower({ key: C });
    const chords = [
      [48, 52, 55, 64],
      [45, 48, 52, 60],
      [41, 45, 48, 57],
      [43, 47, 50, 53, 59],
    ];
    let s = f.update(0);
    chords.forEach((keys, i) => {
      strike(f, keys, i);
      s = run(f, i, i + 0.8);
      release(f, keys, i + 0.85);
      s = run(f, i + 0.8, i + 0.95);
    });
    expect(s.history.map((h) => chordLabel(h.reading.chord!, C))).toEqual(['C', 'Am', 'F', 'G7']);
    expect(s.abc).toContain('"C"');
    expect(s.abc).toContain('"G7"');
    expect(s.abc.split('\n').find((l) => l.startsWith('[V:RH]'))).toContain('|');
  });

  it('names a rolled chord once, when it is complete', () => {
    const f = new ChordFollower({ key: C });
    strike(f, [43, 47, 50, 53], 0, 0.06); // G B D F, rolled
    const s = run(f, 0, 0.6);
    expect(s.history.map((h) => chordLabel(h.reading.chord!, C))).toEqual(['G7']);
  });

  it('follows a slow roll to the whole chord', () => {
    const f = new ChordFollower({ key: C });
    strike(f, [43, 47, 50, 53], 0, 0.2); // G, B, D, then F a fifth of a second apart
    expect(name(run(f, 0, 1))).toBe('G7');
  });

  it('reads the keys struck last when the pedal holds the chord before', () => {
    const f = new ChordFollower({ key: C });
    strike(f, [48, 52, 55], 0);
    run(f, 0, 0.5);
    strike(f, [53, 57, 60], 1); // F A C over C E G still ringing
    expect(name(run(f, 0.5, 1.5))).toBe('F');
  });

  it('shows two keys and keys that are no named chord only with possible chords on', () => {
    const off = new ChordFollower({ key: C, possible: false });
    strike(off, [60, 64], 0);
    expect(run(off, 0, 0.4).shown).toBeNull();
    const on = new ChordFollower({ key: C, possible: true });
    strike(on, [60, 64], 0);
    const s = run(on, 0, 0.4);
    expect(s.shown?.reading.interval).toBe('major third');
    expect(s.shown?.reading.possible.length).toBeGreaterThan(2);
  });

  it('finds the key from the chords played', () => {
    const f = new ChordFollower();
    const progression = [
      [55, 59, 62],
      [52, 55, 59],
      [48, 52, 55],
      [50, 54, 57],
      [55, 59, 62],
    ];
    let s = f.update(0);
    progression.forEach((keys, i) => {
      strike(f, keys, i);
      s = run(f, i, i + 0.8);
      release(f, keys, i + 0.85);
    });
    expect(s.keyFound).toBe(true);
    expect(s.key).toEqual({ tonic: 7, mode: 'major' });
  });
});

describe('placeMissing', () => {
  it('puts a missing note in the octave nearest the keys played', () => {
    expect(placeMissing([48, 52, 55], [10])).toEqual([58]); // B♭ above C E G
    expect(placeMissing([52, 55, 59], [0])).toEqual([60]); // C above E G B
  });
});
