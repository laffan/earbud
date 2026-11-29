/**
 * JIT-MPE's causal log-frequency features (port of `jit_mpe/frontend.py`, MIT, © Yoshiyuki Kobayashi): for each
 * analysis window ending at the current hop, the magnitude spectrum (window normalised by its sum) projected onto
 * 300 bands a third of a semitone apart from MIDI 20⅔, compressed as log(1 + 10⁴·a).
 */
import { RealFft } from './fft';

export const RATE = 44100;
/** 20 ms. */
export const HOP = 882;
export const GAIN = 1e4;
export const LOWEST_MIDI = 21;
export const HIGHEST_MIDI = 120;
export const BINS_PER_SEMITONE = 3;
export const BANDS = (HIGHEST_MIDI - LOWEST_MIDI + 1) * BINS_PER_SEMITONE;

export type WindowSpec = readonly ['hann' | 'asym', number, number | null];

/** The four windows of the paper's frontend; system S reads the two asymmetric ones (2 and 3). */
export const WINDOWS: readonly WindowSpec[] = [
  ['hann', 4096 / 48, null],
  ['hann', 16384 / 48, null],
  ['asym', 4096 / 48, 10],
  ['asym', 16384 / 48, 20],
];

/** Window samples, oldest first (see `window` in frontend.py). */
export function windowSamples(kind: 'hann' | 'asym', ms: number, fallMs: number | null, rate = RATE): Float64Array {
  const n = Math.round((ms * rate) / 1000);
  const out = new Float64Array(n);
  if (kind === 'hann') {
    for (let i = 0; i < n; i++) out[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / n));
    return out;
  }
  const nf = Math.round(((fallMs ?? 0) * rate) / 1000);
  const nr = n - nf;
  for (let i = 0; i < nr; i++) out[i] = 0.5 * (1 - Math.cos((Math.PI * (i + 0.5)) / nr));
  for (let i = 0; i < nf; i++) out[nr + i] = 0.5 * (1 + Math.cos((Math.PI * (i + 0.5)) / nf));
  return out;
}

const midiHz = (m: number) => 440 * 2 ** ((m - 69) / 12);

/** One band's weights over a contiguous run of FFT bins. */
interface Band {
  first: number;
  weights: Float32Array;
}

/** Sparse form of `logfreq_matrix(nfft)`: per band, the FFT bins it reads and their weights. */
export function logFrequencyBands(nfft: number, rate = RATE): Band[] {
  const df = rate / nfft;
  const bins = nfft / 2 + 1;
  const bands: Band[] = [];
  for (let k = 0; k < BANDS; k++) {
    const centre = LOWEST_MIDI + (k - (BINS_PER_SEMITONE - 1) / 2) / BINS_PER_SEMITONE;
    const fc = midiHz(centre);
    const fl = midiHz(centre - 1 / BINS_PER_SEMITONE);
    const fh = midiHz(centre + 1 / BINS_PER_SEMITONE);
    const lo = Math.max(0, Math.floor(fl / df));
    const hi = Math.min(bins - 1, Math.ceil(fh / df));
    const tri = new Float64Array(hi - lo + 1);
    let sum = 0;
    for (let b = lo; b <= hi; b++) {
      const f = b * df;
      const v = Math.max(0, Math.min((f - fl) / (fc - fl), (fh - f) / (fh - fc)));
      tri[b - lo] = v;
      sum += v;
    }
    if ((fh - fl) / 2 > df && sum > 0) {
      bands.push({ first: lo, weights: Float32Array.from(tri, (v) => v / sum) });
    } else {
      const j = fc / df;
      const j0 = Math.floor(j);
      bands.push({ first: j0, weights: Float32Array.from([1 - (j - j0), j - j0]) });
    }
  }
  return bands;
}

/** Features of one window: its normalised window, FFT and bands. */
class WindowFeatures {
  readonly length: number;
  private readonly window: Float64Array;
  private readonly fft: RealFft;
  private readonly bands: Band[];
  private readonly mag: Float64Array;
  private readonly maxBin: number;

  constructor(spec: WindowSpec, rate = RATE) {
    const w = windowSamples(spec[0], spec[1], spec[2], rate);
    let sum = 0;
    for (const v of w) sum += v;
    // Stored as float32 in PyTorch.
    this.window = Float64Array.from(w, (v) => Math.fround(v / sum));
    this.length = w.length;
    let nfft = 1;
    while (nfft < w.length) nfft <<= 1;
    this.fft = new RealFft(nfft);
    this.bands = logFrequencyBands(nfft, rate);
    let maxBin = 0;
    for (const b of this.bands) maxBin = Math.max(maxBin, b.first + b.weights.length - 1);
    this.maxBin = maxBin;
    this.mag = new Float64Array(nfft / 2 + 1);
  }

  /** The window's 300 features over the last `length` samples of `frame`, written to out[offset…]. */
  compute(history: Float32Array, out: Float32Array, offset: number) {
    const frame = history.subarray(history.length - this.length);
    this.fft.magnitudes(frame, this.window, this.mag, this.maxBin);
    for (let k = 0; k < BANDS; k++) {
      const { first, weights } = this.bands[k];
      let a = 0;
      for (let i = 0; i < weights.length; i++) a += this.mag[first + i] * weights[i];
      out[offset + k] = Math.log1p(GAIN * a);
    }
  }
}

/** The frontend rows of a list of windows (system S: the two asymmetric ones) for a running audio history. */
export class Frontend {
  readonly windows: WindowFeatures[];
  /** Samples of history needed (the longest window). */
  readonly maxLength: number;

  constructor(specs: readonly WindowSpec[] = [WINDOWS[2], WINDOWS[3]], rate = RATE) {
    this.windows = specs.map((s) => new WindowFeatures(s, rate));
    this.maxLength = Math.max(...this.windows.map((w) => w.length));
  }

  /** Features [windows × BANDS] of the row ending at the end of `history` (≥ maxLength samples). */
  row(history: Float32Array, out = new Float32Array(this.windows.length * BANDS)): Float32Array {
    this.windows.forEach((w, i) => w.compute(history, out, i * BANDS));
    return out;
  }
}
