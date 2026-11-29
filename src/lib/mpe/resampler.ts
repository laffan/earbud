/**
 * Streaming resampler for live input (e.g. a 48 kHz microphone to JIT-MPE's 44.1 kHz): a short windowed-sinc
 * kernel evaluated at each output instant, with the input's tail kept between chunks. Good enough for pitch
 * estimation, which reads nothing above 8.4 kHz.
 */
export class StreamResampler {
  private readonly ratio: number;
  private readonly cutoff: number;
  private readonly half = 8;
  /** Input samples kept from earlier chunks (the kernel reaches back `half` samples). */
  private tail = new Float32Array(0);
  /** Position of the next output sample, in input samples relative to the start of `tail`. */
  private position = 0;

  constructor(readonly fromRate: number, readonly toRate: number) {
    this.ratio = fromRate / toRate;
    this.cutoff = Math.min(1, toRate / fromRate) * 0.92;
  }

  get identity(): boolean {
    return this.fromRate === this.toRate;
  }

  push(input: Float32Array): Float32Array {
    if (this.identity) return input;
    const buf = new Float32Array(this.tail.length + input.length);
    buf.set(this.tail);
    buf.set(input, this.tail.length);
    const out: number[] = [];
    const h = this.half;
    while (this.position + h < buf.length) {
      const centre = this.position;
      const start = Math.max(0, Math.ceil(centre - h));
      const end = Math.min(buf.length - 1, Math.floor(centre + h));
      let acc = 0;
      let wsum = 0;
      for (let j = start; j <= end; j++) {
        const d = j - centre;
        const x = d * this.cutoff;
        const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
        const w = 0.5 + 0.5 * Math.cos((Math.PI * d) / (h + 1));
        acc += buf[j] * sinc * w;
        wsum += sinc * w;
      }
      out.push(wsum !== 0 ? acc / wsum : 0);
      this.position += this.ratio;
    }
    // Keep what the next outputs still need.
    const keepFrom = Math.max(0, Math.floor(this.position - h) - 1);
    this.tail = buf.slice(keepFrom);
    this.position -= keepFrom;
    return Float32Array.from(out);
  }
}
