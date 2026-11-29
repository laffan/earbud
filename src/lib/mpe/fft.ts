/**
 * Magnitude spectrum of a real frame: an iterative radix-2 FFT of half the length on the even and odd samples
 * packed as one complex sequence, then the usual split into the real transform's bins.
 */
export class RealFft {
  readonly size: number;
  private readonly half: number;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  /** exp(-2πik/size) for the split, k < half. */
  private readonly splitCos: Float64Array;
  private readonly splitSin: Float64Array;
  private readonly reverse: Uint32Array;

  constructor(size: number) {
    if (size < 4 || (size & (size - 1)) !== 0) throw new Error('FFT size must be a power of two ≥ 4');
    this.size = size;
    const half = (this.half = size >> 1);
    this.re = new Float64Array(half);
    this.im = new Float64Array(half);
    this.cos = new Float64Array(half >> 1);
    this.sin = new Float64Array(half >> 1);
    for (let k = 0; k < half >> 1; k++) {
      this.cos[k] = Math.cos((2 * Math.PI * k) / half);
      this.sin[k] = -Math.sin((2 * Math.PI * k) / half);
    }
    this.splitCos = new Float64Array(half);
    this.splitSin = new Float64Array(half);
    for (let k = 0; k < half; k++) {
      this.splitCos[k] = Math.cos((2 * Math.PI * k) / size);
      this.splitSin[k] = -Math.sin((2 * Math.PI * k) / size);
    }
    this.reverse = new Uint32Array(half);
    const bits = Math.log2(half);
    for (let i = 0; i < half; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.reverse[i] = r;
    }
  }

  /**
   * |X[k]| for k ≤ maxBin of `input` (length ≤ size, zero-padded at the end), written to `out`.
   * `scale` multiplies each input sample by a window first (same length as the input).
   */
  magnitudes(input: ArrayLike<number>, window: ArrayLike<number>, out: Float64Array, maxBin: number) {
    const { half, re, im, reverse } = this;
    const n = input.length;
    for (let i = 0; i < half; i++) {
      const a = 2 * i;
      const j = reverse[i];
      re[j] = a < n ? input[a] * window[a] : 0;
      im[j] = a + 1 < n ? input[a + 1] * window[a + 1] : 0;
    }
    for (let len = 2; len <= half; len <<= 1) {
      const step = half / len;
      const h = len >> 1;
      for (let start = 0; start < half; start += len) {
        for (let k = 0; k < h; k++) {
          const wr = this.cos[k * step];
          const wi = this.sin[k * step];
          const i0 = start + k;
          const i1 = i0 + h;
          const xr = re[i1] * wr - im[i1] * wi;
          const xi = re[i1] * wi + im[i1] * wr;
          re[i1] = re[i0] - xr;
          im[i1] = im[i0] - xi;
          re[i0] += xr;
          im[i0] += xi;
        }
      }
    }
    // Z = FFT(even + i·odd) of length half. E[k] = (Z[k] + conj(Z[half-k]))/2, O[k] = (Z[k] − conj(Z[half-k]))/(2i),
    // X[k] = E[k] + W^k O[k].
    const last = Math.min(maxBin, half);
    for (let k = 0; k <= last; k++) {
      if (k === 0 || k === half) {
        const v = k === 0 ? re[0] + im[0] : re[0] - im[0];
        out[k] = Math.abs(v);
        continue;
      }
      const zr = re[k];
      const zi = im[k];
      const cr = re[half - k];
      const ci = -im[half - k];
      const er = 0.5 * (zr + cr);
      const ei = 0.5 * (zi + ci);
      // (Z − conj Z')/(2i) = ((zi − ci) − i(zr − cr)) / 2
      const or = 0.5 * (zi - ci);
      const oi = -0.5 * (zr - cr);
      const wr = this.splitCos[k];
      const wi = this.splitSin[k];
      const xr = er + or * wr - oi * wi;
      const xi = ei + or * wi + oi * wr;
      out[k] = Math.sqrt(xr * xr + xi * xi);
    }
  }
}
