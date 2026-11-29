/**
 * Test audio for the practice modes, played as a fake microphone (piano-like tones as in
 * src/lib/testing/synth.ts, 44.1 kHz mono 16-bit WAV):
 * - twinkle-rh.wav: "Twinkle, twinkle" in C at 80 BPM in the right hand, after `lead` seconds (default 3.4).
 * - lefthand.wav: a melody over C, F, G, C at 72 BPM (a bar each, after 4 s), the left hand playing each chord
 *   softly from its second beat.
 * - chords.wav: block chords two seconds apart from 2 s: C, Am7, F/A, G7, then the interval C–E.
 *
 *   node scripts/make-practice-audio.mjs <dir> [lead] [lead-left-hand]
 */
import { writeFileSync } from 'node:fs';
const RATE = 44100;
function synthesize(tones, seconds) {
  const out = new Float32Array(Math.ceil(RATE * seconds));
  for (const tone of tones) {
    const f0 = 440 * 2 ** ((tone.pitch - 69) / 12);
    const gain = tone.gain ?? 0.12;
    const from = Math.floor(tone.start * RATE);
    const to = Math.min(out.length, Math.floor(tone.end * RATE));
    for (let i = from; i < to; i++) {
      const t = (i - from) / RATE;
      const release = Math.min(1, (to - i) / (0.03 * RATE));
      const env = Math.min(1, t * 300) * Math.exp(-t * 2.2) * release;
      let s = 0;
      for (let h = 1; h <= 6; h++) s += Math.sin(2 * Math.PI * f0 * h * t) / (h * h);
      out[i] += gain * env * s;
    }
  }
  return out;
}
function wav(samples) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + samples.length * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(RATE, 24); buf.writeUInt32LE(RATE * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  return buf;
}
const [, , outDir, lead] = process.argv;
const offset = Number(lead ?? 3.4);
// Twinkle twinkle in C at 80 BPM (quarter = 0.75 s), right hand.
const q = 0.75;
const tune = [72, 72, 79, 79, 81, 81, 79, -1, 77, 77, 76, 76, 74, 74, 72, -1];
const melody = [];
tune.forEach((p, i) => {
  if (p < 0) melody[melody.length - 1].end += q;
  else melody.push({ pitch: p, start: offset + i * q, end: offset + i * q + q * 0.9, gain: 0.18 });
});
writeFileSync(`${outDir}/twinkle-rh.wav`, wav(synthesize(melody, offset + tune.length * q + 1.5)));
// Left hand mode at 72 BPM: melody over C, F, G, C (one bar each), the left hand playing them softly.
const q2 = 60 / 72;
const off2 = Number(process.argv[4] ?? 4.0);
const bars = [[76, 79, 76, 72], [77, 81, 77, 72], [74, 79, 77, 71], [72, 76, 79, 84]];
const lh = [[48, 52, 55], [48, 53, 57], [47, 50, 55], [48, 52, 55]];
const tones = [];
bars.forEach((bar, b) => {
  bar.forEach((p, i) => tones.push({ pitch: p, start: off2 + (b * 4 + i) * q2, end: off2 + (b * 4 + i + 0.9) * q2, gain: 0.18 }));
  for (const p of lh[b]) tones.push({ pitch: p, start: off2 + (b * 4 + 1) * q2, end: off2 + (b * 4 + 3.9) * q2, gain: 0.07 });
});
writeFileSync(`${outDir}/lefthand.wav`, wav(synthesize(tones, off2 + 16 * q2 + 1.5)));
// Chord mode: each held 1.6 s, struck 2 s apart.
const chordList = [
  [48, 52, 55, 60],
  [45, 48, 52, 55],
  [45, 53, 60],
  [43, 47, 50, 53],
  [60, 64],
];
const chordTones = [];
chordList.forEach((keys, i) => keys.forEach((pitch, j) => chordTones.push({ pitch, start: 2 + i * 2 + j * 0.01, end: 3.6 + i * 2, gain: 0.11 })));
writeFileSync(`${outDir}/chords.wav`, wav(synthesize(chordTones, 2 + chordList.length * 2 + 1)));
console.log('written');
