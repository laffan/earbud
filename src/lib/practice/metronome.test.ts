// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { FakeAudioContext } from '../testing/fakeAudioContext';
import { bpmAtDialAngle, clampBpm, dialAngle, MAX_BPM, Metronome, MIN_BPM, TapTempo, tempoFromTaps, wandAngle } from './metronome';

function harness(settings = {}) {
  const made: FakeAudioContext[] = [];
  let tick: (() => void) | null = null;
  const metronome = new Metronome(settings, {
    create: () => {
      const ctx = new FakeAudioContext();
      made.push(ctx);
      return ctx as unknown as AudioContext;
    },
    every: (fn) => {
      tick = fn;
      return () => (tick = null);
    },
  });
  const advance = (seconds: number) => {
    const ctx = made[made.length - 1];
    for (let t = 0; t < seconds; t += 0.025) {
      ctx.currentTime += 0.025;
      tick?.();
    }
  };
  return { metronome, made, advance };
}

describe('tap tempo', () => {
  it('is the median gap of the taps', () => {
    expect(tempoFromTaps([0])).toBeNull();
    expect(tempoFromTaps([0, 0.5, 1, 1.5])).toBe(120);
    // One late tap does not move it.
    expect(tempoFromTaps([0, 0.5, 1, 1.62, 2.1, 2.6])).toBe(120);
  });

  it('starts again after a pause', () => {
    const taps = new TapTempo();
    expect(taps.tap(0)).toBeNull();
    expect(taps.tap(0.6)).toBe(100);
    expect(taps.tap(5)).toBeNull();
    expect(taps.tap(5.75)).toBe(80);
  });

  it('stays in range', () => {
    expect(clampBpm(10)).toBe(MIN_BPM);
    expect(clampBpm(999)).toBe(MAX_BPM);
    expect(tempoFromTaps([0, 0.05, 0.1])).toBe(MAX_BPM);
  });
});

describe('dial and wand', () => {
  it('maps the dial both ways', () => {
    for (const bpm of [MIN_BPM, 60, 100, 180, MAX_BPM]) expect(bpmAtDialAngle(dialAngle(bpm))).toBe(bpm);
    expect(dialAngle(MIN_BPM)).toBe(-150);
    expect(dialAngle(MAX_BPM)).toBe(150);
    // The gap at the bottom of the dial snaps to the nearer end.
    expect(bpmAtDialAngle(170)).toBe(MAX_BPM);
    expect(bpmAtDialAngle(-170)).toBe(MIN_BPM);
  });

  it('swings to an end on every beat', () => {
    expect(wandAngle(0)).toBeCloseTo(28);
    expect(wandAngle(1)).toBeCloseTo(-28);
    expect(wandAngle(0.5)).toBeCloseTo(0);
    expect(wandAngle(null)).toBe(0);
  });
});

describe('Metronome', () => {
  it('clicks on the beat, the first of each bar accented', () => {
    const { metronome, made, advance } = harness({ bpm: 120, beats: 3 });
    metronome.start();
    advance(2.05);
    const ctx = made[0];
    const times = ctx.sources.map((s) => Math.round(s.when * 1000) / 1000);
    expect(times.slice(0, 5)).toEqual([0.1, 0.6, 1.1, 1.6, 2.1]);
    metronome.stop();
    const count = ctx.sources.length;
    advance(1);
    expect(ctx.sources.length).toBe(count);
  });

  it('keeps time without a sound when silent', () => {
    const { metronome, made, advance } = harness({ bpm: 60, sound: false });
    metronome.start();
    advance(1.6);
    expect(made[0].sources).toHaveLength(0);
    expect(metronome.beats()).toBeCloseTo(1.5, 1);
  });

  it('carries on from the same place in the beat when the tempo changes', () => {
    const { metronome, advance } = harness({ bpm: 60 });
    metronome.start();
    advance(1.35);
    const before = metronome.beats()!;
    metronome.setBpm(120);
    expect(metronome.beats()).toBeCloseTo(before, 6);
    advance(0.5);
    expect(metronome.beats()! - before).toBeCloseTo(1, 1);
  });
});
