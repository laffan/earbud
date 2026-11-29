/**
 * Metronome clicks on any audio context: short bursts of band-passed noise, like the count-in's (unpitched and
 * far shorter than a note, so neither Basic Pitch nor JIT-MPE hears them as one). `ClickTrack` keeps scheduling
 * them a little ahead on a beat grid until stopped.
 */
const buffers = new WeakMap<BaseAudioContext, AudioBuffer>();

export function scheduleClick(ctx: AudioContext, when: number, accent = false, volume = 1) {
  let noise = buffers.get(ctx);
  if (!noise) {
    const length = Math.round(ctx.sampleRate * 0.03);
    noise = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    buffers.set(ctx, noise);
  }
  const source = ctx.createBufferSource();
  source.buffer = noise;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = accent ? 4200 : 3000;
  filter.Q.value = 1.2;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime((accent ? 1 : 0.7) * volume, when);
  gain.gain.exponentialRampToValueAtTime(0.001, when + 0.025);
  source.connect(filter).connect(gain).connect(ctx.destination);
  source.start(when);
  source.stop(when + 0.03);
}

export class ClickTrack {
  private timer: ReturnType<typeof setInterval> | null = null;
  private next = 0;

  /**
   * @param start audio-clock time of beat 0
   * @param audible false: keep time without sound (for the beat display)
   */
  constructor(
    private readonly ctx: AudioContext,
    private readonly bpm: number,
    private readonly beatsPerBar: number,
    private readonly start: number,
    private audible = true,
  ) {}

  get period(): number {
    return 60 / this.bpm;
  }

  /** The beat sounding at audio time `t` (0-based, can be negative before the start). */
  beatAt(t: number): number {
    return (t - this.start) / this.period;
  }

  setAudible(on: boolean) {
    this.audible = on;
  }

  run() {
    this.stop();
    this.next = Math.max(0, Math.ceil(this.beatAt(this.ctx.currentTime)));
    const tick = () => {
      const horizon = this.ctx.currentTime + 0.25;
      while (this.start + this.next * this.period < horizon) {
        const when = this.start + this.next * this.period;
        if (this.audible && when >= this.ctx.currentTime - 0.01) scheduleClick(this.ctx, when, this.next % this.beatsPerBar === 0, 0.8);
        this.next++;
      }
    };
    tick();
    this.timer = setInterval(tick, 60);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
