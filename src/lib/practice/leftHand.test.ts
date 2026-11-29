import { describe, expect, it } from 'vitest';
import { LeftHandCoach } from './leftHand';

const C = { tonic: 0, mode: 'major' as const };

/** Play notes: [pitch, start beat, length beats] at 60 BPM (a beat is a second), downbeat at 10 s. */
function play(notes: [number, number, number][], downbeat = 10) {
  const events: { t: number; on: boolean; pitch: number }[] = [];
  for (const [pitch, beat, len] of notes) {
    events.push({ t: downbeat + beat, on: true, pitch });
    events.push({ t: downbeat + beat + len - 0.05, on: false, pitch });
  }
  return events.sort((a, b) => a.t - b.t || (a.on ? 1 : -1));
}

describe('LeftHandCoach, with a beat', () => {
  it('suggests a chord per bar from the melody, and keeps the ones played', () => {
    const coach = new LeftHandCoach({ mode: 'beat', key: C, bpm: 60, meter: { beats: 4 } });
    coach.start(10);
    // Bar 1: E G E C (C); bar 2: D F B D (G)... wait for the second bar.
    const melody: [number, number, number][] = [
      [64, 0, 1], [67, 1, 1], [64, 2, 1], [72, 3, 1],
      [71, 4, 1], [74, 5, 1], [67, 6, 1], [71, 7, 1],
    ];
    const events = play(melody);
    const states: string[] = [];
    for (let t = 9.5; t < 18; t += 0.1) {
      for (const e of events.filter((x) => x.t <= t && x.t > t - 0.1)) e.on ? coach.noteOn(e.pitch, e.t) : coach.noteOff(e.pitch, e.t);
      const s = coach.update(t);
      if (Math.abs(t - 13.5) < 0.05 || Math.abs(t - 17.5) < 0.05) states.push(s.current?.symbol ?? '-');
    }
    expect(states).toEqual(['C', 'G']);
    const end = coach.update(18.2);
    expect(end.bar).toBe(2);
    expect(end.abc).toContain('"C"');
    expect(end.abc).toContain('"G"');
  });

  it('gives left-hand fingers and notices the chord being played', () => {
    const coach = new LeftHandCoach({ mode: 'beat', key: C, bpm: 60, rootPosition: true });
    coach.start(0);
    coach.noteOn(76, 0.01);
    coach.noteOn(48, 0.02);
    coach.noteOn(52, 0.02);
    coach.noteOn(55, 0.02);
    const s = coach.update(0.5);
    expect(s.current?.symbol).toBe('C');
    expect(s.current?.keys).toEqual([48, 52, 55]);
    expect(s.current?.fingering.fingers).toEqual([5, 3, 1]);
    expect(s.current?.matched).toBe(3);
    expect(s.leftHeld).toEqual([48, 52, 55]);
    expect(s.rightHeld).toEqual([76]);
  });

  it('shows what is likely first during the count-in', () => {
    const coach = new LeftHandCoach({ mode: 'beat', key: C });
    coach.start(5);
    const s = coach.update(3);
    expect(s.bar).toBeLessThan(0);
    expect(s.current).toBeNull();
    expect(s.next?.symbol).toBe('C');
  });
});

describe('LeftHandCoach, free', () => {
  it('follows the melody and changes chord only when another fits clearly better', () => {
    const coach = new LeftHandCoach({ mode: 'free', key: C });
    coach.start(null);
    const tune: [number, number][] = [
      [72, 0], [76, 0.5], [79, 1], [76, 1.5], // C E G E
      [77, 2], [81, 2.5], [84, 3], [81, 3.5], // F A C A
      [79, 4], [83, 4.5], [86, 5], [83, 5.5], // G B D B
    ];
    const seen: string[] = [];
    for (const [pitch, t] of tune) {
      coach.noteOn(pitch, t);
      coach.noteOff(pitch, t + 0.45);
      const s = coach.update(t + 0.46);
      const symbol = s.current?.symbol ?? '-';
      if (seen[seen.length - 1] !== symbol) seen.push(symbol);
    }
    expect(seen).toEqual(['C', 'F', 'G']);
    expect(coach.update(6).abc).toContain('"F"');
  });
});

describe('LeftHandCoach, finding the key', () => {
  it('finds the key from the melody and keeps it through a passing chromatic turn', () => {
    const coach = new LeftHandCoach({ mode: 'free', key: null });
    coach.start(null);
    // G major: G A B C D E F♯ G, then a turn through C♯ (one note), then G major again.
    const tune = [67, 69, 71, 72, 74, 76, 78, 79, 74, 73, 74, 71, 67];
    const keys: string[] = [];
    tune.forEach((pitch, i) => {
      coach.noteOn(pitch, i * 0.5);
      coach.noteOff(pitch, i * 0.5 + 0.45);
      const s = coach.update(i * 0.5 + 0.46);
      if (s.keyFound) keys.push(`${s.key.tonic}:${s.key.mode}`);
    });
    expect(new Set(keys)).toEqual(new Set(['7:major']));
  });
});
