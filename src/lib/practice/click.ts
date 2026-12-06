/**
 * Metronome clicks on any audio context: short bursts of band-passed noise, like the count-in's (unpitched and
 * far shorter than a note, so neither Basic Pitch nor JIT-MPE hears them as one). The metronome overlay
 * (`metronome.ts`) schedules them on its beat grid.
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
