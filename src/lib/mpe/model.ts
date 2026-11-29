/**
 * JIT-MPE system S in plain TypeScript (port of `jit_mpe/models.py`, MIT, © Yoshiyuki Kobayashi), streaming one
 * 20 ms frame at a time: the harmonic encoder (an eight-layer causal convolution stem, a harmonic gather to 64
 * features per note, an interval aggregation and LayerNorm), a GRU per note with weights shared across notes, and
 * the presence heads for delays of 0, 1, 2, 4 and 8 frames (and the onset heads for 1, 2 and 4).
 */
import { BANDS as FRONTEND_BANDS } from './frontend';
import type { Tensor } from './safetensors';

/** A local binding: inner loops read it on every iteration, and some module loaders turn imports into getters. */
const BANDS: number = FRONTEND_BANDS;
export const NOTES = 88;
export const LOWEST_NOTE = 21;
export const DELAYS = [0, 1, 2, 4, 8] as const;
export const ONSET_DELAYS = [1, 2, 4] as const;
const C = 24;
const D = 64;
const RANK = 16;
const DILATIONS = [1, 1, 2, 4, 8, 16, 32, 64];
const HARMONICS = [0.5, 1, 1.5, ...Array.from({ length: 15 }, (_, i) => i + 2)];
const OFFSETS = [0, 1, -1, 2, -2, 5, -5, 7, -7, 12, -12, 19, -19, 24, -24];
/** Note p reads band 3p + this for each harmonic. */
const HARMONIC_BANDS = HARMONICS.map((h) => 1 + Math.floor(36 * Math.log2(h) + 0.5));
const H = 64;

export interface Calibration {
  delays: number[];
  global: number[];
  registers: Record<string, number[]>;
}

/** Note indices of each calibration register (MIDI 21–47, 48–71, 72–91); MIDI 92–108 use the global biases. */
const REGISTERS: Record<string, [number, number]> = { '21-47': [0, 27], '48-71': [27, 51], '72-91': [51, 71] };

/** Decision biases [88 × delays]: a note is active when its presence logit + bias ≥ 0. */
export function biasMatrix(calibration: Calibration): Float64Array {
  const k = calibration.delays.length;
  const out = new Float64Array(NOTES * k);
  for (let p = 0; p < NOTES; p++) for (let j = 0; j < k; j++) out[p * k + j] = calibration.global[j];
  for (const [name, [lo, hi]] of Object.entries(REGISTERS)) {
    const values = calibration.registers[name];
    if (!values) continue;
    for (let p = lo; p < hi; p++) for (let j = 0; j < k; j++) out[p * k + j] = values[j];
  }
  return out;
}

export interface StepOutput {
  /** Presence logits [88 × 5] (note-major): head j at this frame estimates the frame DELAYS[j] earlier. */
  presence: Float32Array;
  /** Onset logits [88 × 3] (an auxiliary training head; not calibrated). */
  onset: Float32Array;
}

function weight(tensors: Map<string, Tensor>, name: string, shape: number[]): Float32Array {
  const t = tensors.get(name);
  if (!t) throw new Error(`JIT-MPE weights: ${name} is missing`);
  if (t.shape.length !== shape.length || t.shape.some((v, i) => v !== shape[i]))
    throw new Error(`JIT-MPE weights: ${name} is [${t.shape}], expected [${shape}]`);
  return t.data;
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** out[f] += w · src[base + f + shift] for the bands f where f + shift lies inside [0, BANDS). */
function accumulateShifted(out: Float64Array, src: Float32Array, base: number, shift: number, w: number) {
  if (w === 0) return;
  const lo = shift < 0 ? -shift : 0;
  const hi = shift > 0 ? BANDS - shift : BANDS;
  const offset = base + shift;
  for (let f = lo; f < hi; f++) out[f] += w * src[offset + f];
}

export class JitMpeModel {
  private readonly mean: Float32Array;
  private readonly std: Float32Array;
  private readonly w0: Float32Array;
  private readonly b0: Float32Array;
  private readonly dw: Float32Array[] = [];
  private readonly dwb: Float32Array[] = [];
  private readonly pw: Float32Array[] = [];
  private readonly pwb: Float32Array[] = [];
  private readonly gatherWeight: Float32Array;
  private readonly gatherBias: Float32Array;
  private readonly noteBias: Float32Array;
  private readonly intervalWeight: Float32Array;
  private readonly intervalBias: Float32Array;
  private readonly intervalOutW: Float32Array;
  private readonly intervalOutB: Float32Array;
  private readonly normW: Float32Array;
  private readonly normB: Float32Array;
  private readonly wih: Float32Array;
  private readonly whh: Float32Array;
  private readonly bih: Float32Array;
  private readonly bhh: Float32Array;
  private readonly presenceW: Float32Array;
  private readonly presenceB: Float32Array;
  private readonly presenceNoteBias: Float32Array;
  private readonly onsetW: Float32Array;
  private readonly onsetB: Float32Array;

  /** Each layer's last three inputs [frame][channels × BANDS], oldest first (the causal convolution caches). */
  private inputs: Float32Array[][];
  /** GRU state [88 × 64]. */
  private h = new Float32Array(NOTES * H);

  // Scratch.
  private readonly layerOut = new Float32Array(C * BANDS);
  private readonly dwOut = new Float32Array(C * BANDS);
  private readonly u = new Float32Array(BANDS * C);
  private readonly v = new Float32Array(NOTES * D);
  private readonly m = new Float32Array(NOTES * RANK);
  private readonly gates = new Float64Array(3 * H);
  private readonly hiddenGates = new Float64Array(3 * H);
  private readonly acc = new Float64Array(D);
  private readonly rowAcc = new Float64Array(BANDS);
  private readonly rank = new Float64Array(RANK);

  constructor(tensors: Map<string, Tensor>) {
    const t = (name: string, shape: number[]) => weight(tensors, name, shape);
    this.mean = t('encoder.affine.mean', [2, BANDS]);
    this.std = t('encoder.affine.std', [2, BANDS]);
    this.w0 = t('encoder.layers.0.weight', [C, 2, 3, 7]);
    this.b0 = t('encoder.layers.0.bias', [C]);
    for (let i = 1; i < DILATIONS.length; i++) {
      this.dw.push(t(`encoder.layers.${i}.dw.weight`, [C, 1, 3, 7]));
      this.dwb.push(t(`encoder.layers.${i}.dw.bias`, [C]));
      this.pw.push(t(`encoder.layers.${i}.pw.weight`, [C, C, 1, 1]));
      this.pwb.push(t(`encoder.layers.${i}.pw.bias`, [C]));
    }
    this.gatherWeight = t('encoder.gather_weight', [HARMONICS.length, C, D]);
    this.gatherBias = t('encoder.gather_bias', [D]);
    this.noteBias = t('encoder.note_bias', [NOTES, D]);
    this.intervalWeight = t('encoder.interval_weight', [OFFSETS.length, D, RANK]);
    this.intervalBias = t('encoder.interval_bias', [RANK]);
    this.intervalOutW = t('encoder.interval_out.weight', [D, RANK]);
    this.intervalOutB = t('encoder.interval_out.bias', [D]);
    this.normW = t('encoder.norm.weight', [D]);
    this.normB = t('encoder.norm.bias', [D]);
    this.wih = t('gru.weight_ih_l0', [3 * H, D]);
    this.whh = t('gru.weight_hh_l0', [3 * H, H]);
    this.bih = t('gru.bias_ih_l0', [3 * H]);
    this.bhh = t('gru.bias_hh_l0', [3 * H]);
    this.presenceW = t('presence.weight', [DELAYS.length, H]);
    this.presenceB = t('presence.bias', [DELAYS.length]);
    this.presenceNoteBias = t('presence_bias', [NOTES, DELAYS.length]);
    this.onsetW = t('onset_weight', [NOTES, H, ONSET_DELAYS.length]);
    this.onsetB = t('onset_bias', [NOTES, ONSET_DELAYS.length]);
    this.inputs = this.freshCaches();
  }

  private freshCaches(): Float32Array[][] {
    return DILATIONS.map((_, i) => [0, 1, 2].map(() => new Float32Array((i === 0 ? 2 : C) * BANDS)));
  }

  /** Back to the start of a stream (zero caches and GRU state). */
  reset() {
    this.inputs = this.freshCaches();
    this.h = new Float32Array(NOTES * H);
  }

  /** The oldest input slot of a layer, moved to the newest place (its cache keeps the previous two). */
  private rotate(i: number): Float32Array {
    const slots = this.inputs[i];
    const oldest = slots.shift()!;
    slots.push(oldest);
    return oldest;
  }

  /** Advance one frame: `features` is the frontend row [2 × 300] of the two asymmetric windows. */
  step(features: Float32Array): StepOutput {
    const x0 = this.rotate(0);
    standardise(features, this.mean, this.std, x0);
    const [a0, b0, c0] = this.inputs[0];
    conv0(a0, b0, c0, this.w0, this.b0, this.rowAcc, this.layerOut);
    for (let i = 1; i < DILATIONS.length; i++) {
      const cur = this.rotate(i);
      cur.set(this.layerOut);
      const [a, b, c] = this.inputs[i];
      depthwise(a, b, c, this.dw[i - 1], this.dwb[i - 1], DILATIONS[i], this.rowAcc, this.dwOut);
      pointwise(this.dwOut, this.pw[i - 1], this.pwb[i - 1], cur, this.rowAcc, this.layerOut);
    }
    transpose(this.layerOut, this.u);
    gather(this.u, this.gatherWeight, this.gatherBias, this.noteBias, this.acc, this.v);
    interval(this.v, this.intervalWeight, this.intervalBias, this.rank, this.m);
    const z = new Float32Array(NOTES * D);
    intervalOut(this.v, this.m, this.intervalOutW, this.intervalOutB, this.normW, this.normB, this.acc, z);
    const presence = new Float32Array(NOTES * DELAYS.length);
    const onset = new Float32Array(NOTES * ONSET_DELAYS.length);
    gru(z, this.h, this.wih, this.whh, this.bih, this.bhh, this.gates, this.hiddenGates);
    heads(this.h, this.presenceW, this.presenceB, this.presenceNoteBias, this.onsetW, this.onsetB, presence, onset);
    return { presence, onset };
  }
}

// Each stage is a function of its own over typed arrays, so the JIT optimises it on its own.

function standardise(x: Float32Array, mean: Float32Array, std: Float32Array, out: Float32Array) {
  for (let i = 0; i < 2 * BANDS; i++) out[i] = (x[i] - mean[i]) / std[i];
}

/** Layer 0: Conv2d(2 → 24, 3 × 7) over frames a (t − 2), b, c (t), ReLU. */
function conv0(a: Float32Array, b: Float32Array, c: Float32Array, w: Float32Array, bias: Float32Array, row: Float64Array, out: Float32Array) {
  const frames = [a, b, c];
  for (let o = 0; o < C; o++) {
    row.fill(bias[o]);
    for (let ch = 0; ch < 2; ch++) {
      for (let kt = 0; kt < 3; kt++) {
        const src = frames[kt];
        const wb = ((o * 2 + ch) * 3 + kt) * 7;
        for (let kf = 0; kf < 7; kf++) accumulateShifted(row, src, ch * BANDS, kf - 3, w[wb + kf]);
      }
    }
    const ob = o * BANDS;
    for (let f = 0; f < BANDS; f++) {
      const v = row[f];
      out[ob + f] = v > 0 ? v : 0;
    }
  }
}

/** Depthwise 3 × 7 convolution with frequency dilation d. */
function depthwise(a: Float32Array, b: Float32Array, c: Float32Array, w: Float32Array, bias: Float32Array, d: number, row: Float64Array, out: Float32Array) {
  const frames = [a, b, c];
  for (let ch = 0; ch < C; ch++) {
    const base = ch * BANDS;
    row.fill(bias[ch]);
    for (let kt = 0; kt < 3; kt++) {
      const src = frames[kt];
      const wb = (ch * 3 + kt) * 7;
      for (let kf = 0; kf < 7; kf++) accumulateShifted(row, src, base, (kf - 3) * d, w[wb + kf]);
    }
    for (let f = 0; f < BANDS; f++) out[base + f] = row[f];
  }
}

/** Pointwise 24 → 24, then out = residual + ReLU(·). */
function pointwise(x: Float32Array, w: Float32Array, bias: Float32Array, residual: Float32Array, row: Float64Array, out: Float32Array) {
  for (let o = 0; o < C; o++) {
    row.fill(bias[o]);
    for (let ch = 0; ch < C; ch++) {
      const k = w[o * C + ch];
      const base = ch * BANDS;
      for (let f = 0; f < BANDS; f++) row[f] += k * x[base + f];
    }
    const ob = o * BANDS;
    for (let f = 0; f < BANDS; f++) {
      const v = row[f];
      out[ob + f] = residual[ob + f] + (v > 0 ? v : 0);
    }
  }
}

/** [channel][band] → [band][channel]. */
function transpose(x: Float32Array, out: Float32Array) {
  for (let ch = 0; ch < C; ch++) for (let f = 0; f < BANDS; f++) out[f * C + ch] = x[ch * BANDS + f];
}

/** Harmonic gather: note p reads band 3p + HARMONIC_BANDS[k] of each channel; ReLU. */
function gather(u: Float32Array, w: Float32Array, bias: Float32Array, noteBias: Float32Array, acc: Float64Array, out: Float32Array) {
  for (let p = 0; p < NOTES; p++) {
    for (let j = 0; j < D; j++) acc[j] = bias[j] + noteBias[p * D + j];
    for (let k = 0; k < HARMONIC_BANDS.length; k++) {
      const band = 3 * p + HARMONIC_BANDS[k];
      if (band < 0 || band >= BANDS) continue;
      for (let ch = 0; ch < C; ch++) {
        const x = u[band * C + ch];
        if (x === 0) continue;
        const wb = (k * C + ch) * D;
        for (let j = 0; j < D; j++) acc[j] += x * w[wb + j];
      }
    }
    for (let j = 0; j < D; j++) {
      const v = acc[j];
      out[p * D + j] = v > 0 ? v : 0;
    }
  }
}

/** Interval aggregation over fixed pitch offsets to rank 16; ReLU. */
function interval(v: Float32Array, w: Float32Array, bias: Float32Array, r: Float64Array, out: Float32Array) {
  for (let p = 0; p < NOTES; p++) {
    for (let q = 0; q < RANK; q++) r[q] = bias[q];
    for (let k = 0; k < OFFSETS.length; k++) {
      const n = p + OFFSETS[k];
      if (n < 0 || n >= NOTES) continue;
      for (let j = 0; j < D; j++) {
        const x = v[n * D + j];
        if (x === 0) continue;
        const wb = (k * D + j) * RANK;
        for (let q = 0; q < RANK; q++) r[q] += x * w[wb + q];
      }
    }
    for (let q = 0; q < RANK; q++) out[p * RANK + q] = r[q] > 0 ? r[q] : 0;
  }
}

/** LayerNorm(v + Linear(m)) per note. */
function intervalOut(v: Float32Array, m: Float32Array, w: Float32Array, bias: Float32Array, normW: Float32Array, normB: Float32Array, acc: Float64Array, out: Float32Array) {
  for (let p = 0; p < NOTES; p++) {
    let mean = 0;
    for (let j = 0; j < D; j++) {
      let s = v[p * D + j] + bias[j];
      for (let q = 0; q < RANK; q++) s += w[j * RANK + q] * m[p * RANK + q];
      acc[j] = s;
      mean += s;
    }
    mean /= D;
    let variance = 0;
    for (let j = 0; j < D; j++) variance += (acc[j] - mean) ** 2;
    const inv = 1 / Math.sqrt(variance / D + 1e-5);
    for (let j = 0; j < D; j++) out[p * D + j] = (acc[j] - mean) * inv * normW[j] + normB[j];
  }
}

/** One GRU step per note (PyTorch gate order r, z, n), updating h in place. */
function gru(x: Float32Array, h: Float32Array, wih: Float32Array, whh: Float32Array, bih: Float32Array, bhh: Float32Array, gi: Float64Array, gh: Float64Array) {
  for (let p = 0; p < NOTES; p++) {
    const xb = p * D;
    const hb = p * H;
    for (let g = 0; g < 3 * H; g++) {
      let a = bih[g];
      let b = bhh[g];
      const wi = g * D;
      const wh = g * H;
      for (let j = 0; j < D; j++) a += wih[wi + j] * x[xb + j];
      for (let j = 0; j < H; j++) b += whh[wh + j] * h[hb + j];
      gi[g] = a;
      gh[g] = b;
    }
    for (let j = 0; j < H; j++) {
      const r = sigmoid(gi[j] + gh[j]);
      const u = sigmoid(gi[H + j] + gh[H + j]);
      const n = Math.tanh(gi[2 * H + j] + r * gh[2 * H + j]);
      h[hb + j] = (1 - u) * n + u * h[hb + j];
    }
  }
}

function heads(h: Float32Array, pw: Float32Array, pb: Float32Array, noteBias: Float32Array, ow: Float32Array, ob: Float32Array, presence: Float32Array, onset: Float32Array) {
  const K = DELAYS.length;
  const J = ONSET_DELAYS.length;
  for (let p = 0; p < NOTES; p++) {
    const hb = p * H;
    for (let k = 0; k < K; k++) {
      let s = pb[k] + noteBias[p * K + k];
      for (let j = 0; j < H; j++) s += pw[k * H + j] * h[hb + j];
      presence[p * K + k] = s;
    }
    for (let k = 0; k < J; k++) {
      let s = ob[p * J + k];
      for (let j = 0; j < H; j++) s += h[hb + j] * ow[(p * H + j) * J + k];
      onset[p * J + k] = s;
    }
  }
}
