import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { RealFft } from './fft';
import { HOP, RATE } from './frontend';
import type { Calibration } from './model';
import { JitMpeStream } from './stream';

/**
 * Outputs of the released PyTorch system S (seed 1) for a synthesized signal, written by a script run against
 * https://github.com/Frieve-A/jit-mpe at 08bbd5a (streaming loop as in its bench/cpu.py).
 */
interface Fixture {
  seconds: number;
  harmonics: number;
  notes: [number, number, number, number][];
  frames: number;
  sample: number[];
  presence: number[][];
  onset: number[][];
  features: Record<string, number[]>;
  silent: number[];
  active4: number[][];
  audio_check: { sum: number; sumsq: number };
}

const fixture = JSON.parse(
  gunzipSync(readFileSync(new URL('./fixtures/jit-s1.reference.json.gz', import.meta.url))).toString('utf8'),
) as Fixture;

/** The reference script's synth: harmonic tones with a 5 ms attack, exponential decay and a 30 ms release. */
function synth(f: Fixture): Float32Array {
  const n = Math.round(f.seconds * RATE);
  const out = new Float64Array(n);
  for (const [midi, s, e, amp] of f.notes) {
    const freq = 440 * 2 ** ((midi - 69) / 12);
    const rel = 0.03;
    for (let i = 0; i < n; i++) {
      const t = i / RATE;
      if (t < s || t >= e + rel) continue;
      const dt = t - s;
      let env = Math.min(1, dt / 0.005) * Math.exp(-dt * 1.5);
      const after = t - e;
      if (after > 0) env *= Math.max(0, 1 - after / rel);
      let tone = 0;
      for (let h = 1; h <= f.harmonics; h++) tone += 0.6 ** (h - 1) * Math.sin(2 * Math.PI * freq * h * dt);
      out[i] += amp * env * tone;
    }
  }
  return Float32Array.from(out);
}

function load(delay: 0 | 1 | 2 | 4 | 8 = 4) {
  const weights = readFileSync(new URL('../../../public/models/jit-mpe/S-s1.safetensors', import.meta.url));
  const calibration = JSON.parse(
    readFileSync(new URL('../../../public/models/jit-mpe/S-s1.calibration.json', import.meta.url), 'utf8'),
  ) as Calibration;
  return JitMpeStream.fromFiles(weights, calibration, { delay });
}

describe('RealFft', () => {
  it('matches a direct DFT', () => {
    const n = 64;
    const x = Array.from({ length: 50 }, (_, i) => Math.sin(i * 0.7) + 0.3 * Math.cos(i * 2.1) + (i % 5) * 0.1);
    const w = new Array(50).fill(1);
    const out = new Float64Array(n / 2 + 1);
    new RealFft(n).magnitudes(x, w, out, n / 2);
    for (let k = 0; k <= n / 2; k++) {
      let re = 0;
      let im = 0;
      for (let i = 0; i < x.length; i++) {
        re += x[i] * Math.cos((2 * Math.PI * k * i) / n);
        im -= x[i] * Math.sin((2 * Math.PI * k * i) / n);
      }
      expect(out[k]).toBeCloseTo(Math.hypot(re, im), 9);
    }
  });
});

describe('JIT-MPE port', () => {
  const audio = synth(fixture);

  it('regenerates the reference signal', () => {
    let sum = 0;
    let sumsq = 0;
    for (const v of audio) {
      sum += v;
      sumsq += v * v;
    }
    expect(sum).toBeCloseTo(fixture.audio_check.sum, 3);
    expect(sumsq / fixture.audio_check.sumsq).toBeCloseTo(1, 6);
  });

  it('matches the PyTorch features, presence and onset logits frame by frame', () => {
    const stream = load();
    const sampled = new Map(fixture.sample.map((t, i) => [t, i]));
    let worstPresence = 0;
    let worstOnset = 0;
    let worstFeature = 0;
    for (let t = 0; t < fixture.frames; t++) {
      const out = stream.stepRaw(audio.subarray(t * HOP, (t + 1) * HOP));
      const ref = fixture.features[String(t)];
      if (ref) for (let i = 0; i < ref.length; i++) worstFeature = Math.max(worstFeature, Math.abs(out.features[i] - ref[i]));
      const k = sampled.get(t);
      if (k === undefined) continue;
      fixture.presence[k].forEach((v, i) => (worstPresence = Math.max(worstPresence, Math.abs(out.presence[i] - v))));
      fixture.onset[k].forEach((v, i) => (worstOnset = Math.max(worstOnset, Math.abs(out.onset[i] - v))));
    }
    // The fixture is rounded to 1e-4 (logits) and 1e-5 (features); the port accumulates in float64.
    expect(worstFeature).toBeLessThan(2e-4);
    expect(worstPresence).toBeLessThan(2e-3);
    expect(worstOnset).toBeLessThan(2e-3);
  });

  it('publishes the same active notes as the calibrated PyTorch head (delay 8)', () => {
    // `active4` in the fixture is head index 4 of (0, 1, 2, 4, 8): the 8-frame (160 ms) head.
    const stream = load(8);
    const frames = stream.push(audio);
    // Nothing is published for the first 8 rows: frame k is published at row k + 8.
    expect(frames.length).toBe(fixture.frames - 8);
    let mismatched = 0;
    let compared = 0;
    for (let t = 8; t < fixture.frames; t++) {
      // Published at row t: the head's estimate of row t − 8 (fixture.active4[t]), empty when that row is silent.
      const f = frames[t - 8];
      expect(f.frame).toBe(t - 8);
      const expected = fixture.silent[t - 8] ? [] : fixture.active4[t];
      if (f.notes.join() !== expected.join()) mismatched++;
      compared++;
    }
    expect(compared).toBeGreaterThan(100);
    expect(frames.some((f) => f.notes.length >= 3)).toBe(true);
    // Decisions on logits within rounding of the threshold may flip; none do on this signal.
    expect(mismatched).toBe(0);
  });

  it('is quiet in silence', () => {
    const stream = load();
    const frames = stream.push(new Float32Array(HOP * 30));
    expect(frames.every((f) => f.notes.length === 0)).toBe(true);
  });
});
