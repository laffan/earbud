/**
 * Streaming JIT-MPE: 44.1 kHz audio in, one frame of note activity out every 20 ms. Each hop appends 882
 * samples to the audio history, computes the frontend row ending there, advances the network one frame and
 * thresholds the chosen delay head with the released calibration biases. Rows whose short window is below the
 * paper's silence floor (−96 dBFS) are empty, as in `jit_mpe/eval/deadline.py`.
 */
import { BANDS, Frontend, HOP, RATE } from './frontend';
import { DELAYS, JitMpeModel, LOWEST_NOTE, NOTES, ONSET_DELAYS, biasMatrix, type Calibration } from './model';
import { readSafetensors } from './safetensors';

/** Short-window variance of silence (−96 dBFS). */
export const SILENCE_FLOOR = 2.511886431509582e-10;

export interface MpeFrame {
  /** Index of the frame the estimate is for (frame t covers audio up to (t + 1) · 20 ms). */
  frame: number;
  /** Stream time (s) of that frame's end. */
  time: number;
  /** Active MIDI notes, ascending. */
  notes: number[];
  /** Probability (sigmoid of the calibrated logit) per note, MIDI 21–108. */
  probability: Float32Array;
  /**
   * Onset logits for the same frame (the onset head with the same delay where there is one, else delay 1), per
   * note: an uncalibrated hint of a new strike (the paper trains it as an auxiliary loss only).
   */
  onset: Float32Array;
  /** Short-window level of the estimated frame (dBFS, RMS). */
  levelDb: number;
}

export interface MpeStreamOptions {
  /** Delay head to publish (0, 1, 2, 4 or 8 frames; default 4 = 80 ms, the paper's choice for a 100 ms deadline). */
  delay?: (typeof DELAYS)[number];
}

export class JitMpeStream {
  readonly frontend = new Frontend();
  readonly delay: number;
  private readonly head: number;
  private readonly model: JitMpeModel;
  private readonly bias: Float64Array;
  private readonly history: Float32Array;
  private readonly features = new Float32Array(2 * BANDS);
  private pending = new Float32Array(HOP);
  private pendingCount = 0;
  private frameIndex = 0;
  /** Silence flags and levels of the last frames (ring of 16). */
  private readonly silent = new Uint8Array(16);
  private readonly levels = new Float32Array(16);
  private readonly shortLength: number;

  constructor(model: JitMpeModel, calibration: Calibration, options: MpeStreamOptions = {}) {
    this.model = model;
    this.delay = options.delay ?? 4;
    this.head = DELAYS.indexOf(this.delay as (typeof DELAYS)[number]);
    if (this.head < 0) throw new Error(`No head with delay ${this.delay}`);
    if (calibration.delays.join() !== DELAYS.join()) throw new Error('Calibration does not match the model delays');
    this.bias = biasMatrix(calibration);
    this.history = new Float32Array(this.frontend.maxLength);
    this.shortLength = this.frontend.windows[0].length;
  }

  static fromFiles(weights: ArrayBuffer | Uint8Array, calibration: Calibration, options?: MpeStreamOptions) {
    return new JitMpeStream(new JitMpeModel(readSafetensors(weights)), calibration, options);
  }

  reset() {
    this.model.reset();
    this.history.fill(0);
    this.pendingCount = 0;
    this.frameIndex = 0;
    this.silent.fill(0);
  }

  /** Audio at 44.1 kHz; returns the frames completed by it (one per 882 samples, after the first `delay`). */
  push(samples: Float32Array): MpeFrame[] {
    const out: MpeFrame[] = [];
    let i = 0;
    while (i < samples.length) {
      const take = Math.min(HOP - this.pendingCount, samples.length - i);
      this.pending.set(samples.subarray(i, i + take), this.pendingCount);
      this.pendingCount += take;
      i += take;
      if (this.pendingCount === HOP) {
        const frame = this.hop(this.pending);
        if (frame) out.push(frame);
        this.pendingCount = 0;
      }
    }
    return out;
  }

  /** Raw presence logits of one hop (for tests); advances the stream. */
  stepRaw(hop: Float32Array) {
    this.advanceHistory(hop);
    this.frontend.row(this.history, this.features);
    return { features: this.features.slice(), ...this.model.step(this.features) };
  }

  private advanceHistory(hop: Float32Array) {
    const h = this.history;
    h.copyWithin(0, HOP);
    h.set(hop, h.length - HOP);
  }

  private hop(hop: Float32Array): MpeFrame | null {
    this.advanceHistory(hop);
    const t = this.frameIndex++;
    // Silence and level of this row's short window.
    const short = this.history.subarray(this.history.length - this.shortLength);
    let mean = 0;
    for (let k = 0; k < short.length; k++) mean += short[k];
    mean /= short.length;
    let variance = 0;
    for (let k = 0; k < short.length; k++) variance += (short[k] - mean) ** 2;
    variance /= short.length;
    this.silent[t % 16] = variance < SILENCE_FLOOR ? 1 : 0;
    this.levels[t % 16] = 10 * Math.log10(variance + 1e-20);

    this.frontend.row(this.history, this.features);
    const { presence, onset } = this.model.step(this.features);
    // Head j at row t estimates row t − delay: nothing to publish for the first `delay` rows.
    const row = t - this.delay;
    if (row < 0) return null;
    const head = this.head;
    const silent = this.silent[row % 16] === 1;
    const k = DELAYS.length;
    const probability = new Float32Array(NOTES);
    const notes: number[] = [];
    for (let p = 0; p < NOTES; p++) {
      const logit = presence[p * k + head] + this.bias[p * k + head];
      probability[p] = silent ? 0 : 1 / (1 + Math.exp(-logit));
      if (!silent && logit >= 0) notes.push(LOWEST_NOTE + p);
    }
    const onsetHead = Math.max(0, (ONSET_DELAYS as readonly number[]).indexOf(this.delay));
    const onsets = new Float32Array(NOTES);
    for (let p = 0; p < NOTES; p++) onsets[p] = onset[p * ONSET_DELAYS.length + onsetHead];
    return {
      frame: row,
      time: ((row + 1) * HOP) / RATE,
      notes,
      probability,
      onset: onsets,
      levelDb: this.levels[row % 16],
    };
  }
}
