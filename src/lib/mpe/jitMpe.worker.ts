/**
 * Runs JIT-MPE on live audio off the main thread. Audio chunks arrive on a MessagePort straight from the audio
 * worklet (so a busy page does not hold them up); frames go back to the page in batches. When the device cannot
 * keep up, whole chunks are skipped until it can, and the page is told.
 */
/// <reference lib="webworker" />
import type { Calibration } from './model';
import { StreamResampler } from './resampler';
import { JitMpeStream, type MpeFrame } from './stream';
import { RATE } from './frontend';

export type WorkerIn =
  | { type: 'init'; base: string; inputRate: number; delay?: 0 | 1 | 2 | 4 | 8 }
  | { type: 'port'; port: MessagePort }
  | { type: 'audio'; samples: Float32Array }
  | { type: 'reset' };

/** A frame without the per-note arrays the page does not need. */
export interface LiveFrame {
  frame: number;
  /** Seconds since the first input sample at the frame's end (dropped and skipped audio counted). */
  time: number;
  notes: number[];
  /** Onset logits of the active notes (same order as `notes`). */
  onsets: number[];
  levelDb: number;
}

export type WorkerOut =
  | { type: 'ready'; msPerFrame: number }
  | { type: 'error'; message: string }
  | { type: 'frames'; frames: LiveFrame[]; skipped: number; load: number };

let stream: JitMpeStream | null = null;
let resampler: StreamResampler | null = null;
/** Processing time beyond real time (ms); past the limit, chunks are skipped. */
let debt = 0;
const DEBT_LIMIT = 600;
let skipped = 0;
let busyMs = 0;
let audioMs = 0;
/** Input audio not fed to the stream (before it was ready, or skipped), seconds: stream time + this = input time. */
let offset = 0;
/** All input received (s). */
let inputSeconds = 0;

const post = (message: WorkerOut) => (self as unknown as Worker).postMessage(message);

let inputRate = 44100;

function slim(f: MpeFrame): LiveFrame {
  return { frame: f.frame, time: f.time + offset, notes: f.notes, onsets: f.notes.map((p) => f.onset[p - 21]), levelDb: f.levelDb };
}

function onAudio(samples: Float32Array) {
  inputSeconds += samples.length / inputRate;
  if (!stream || !resampler) {
    offset += samples.length / inputRate;
    return;
  }
  const chunkMs = (samples.length / resampler.fromRate) * 1000;
  if (debt > DEBT_LIMIT) {
    debt = Math.max(0, debt - chunkMs);
    skipped++;
    offset += chunkMs / 1000;
    return;
  }
  const t0 = performance.now();
  const frames = stream.push(resampler.push(samples));
  const spent = performance.now() - t0;
  debt = Math.max(0, debt + spent - chunkMs);
  busyMs += spent;
  audioMs += chunkMs;
  if (frames.length) {
    post({ type: 'frames', frames: frames.map(slim), skipped, load: audioMs > 0 ? busyMs / audioMs : 0 });
    skipped = 0;
    if (audioMs > 4000) {
      busyMs *= 0.5;
      audioMs *= 0.5;
    }
  }
}

self.onmessage = async (event: MessageEvent<WorkerIn>) => {
  const data = event.data;
  try {
    if (data.type === 'init') {
      inputRate = data.inputRate;
      const base = new URL('models/jit-mpe/', data.base);
      const [weights, calibration] = await Promise.all([
        fetch(new URL('S-s1.safetensors', base)).then((r) => {
          if (!r.ok) throw new Error(`Could not load the JIT-MPE weights (${r.status})`);
          return r.arrayBuffer();
        }),
        fetch(new URL('S-s1.calibration.json', base)).then((r) => {
          if (!r.ok) throw new Error(`Could not load the JIT-MPE calibration (${r.status})`);
          return r.json() as Promise<Calibration>;
        }),
      ]);
      stream = JitMpeStream.fromFiles(weights, calibration, { delay: data.delay ?? 4 });
      resampler = new StreamResampler(data.inputRate, RATE);
      // Warm up the JIT and measure one frame.
      const t0 = performance.now();
      stream.push(new Float32Array(882 * 10));
      const msPerFrame = (performance.now() - t0) / 10;
      stream.reset();
      post({ type: 'ready', msPerFrame });
    } else if (data.type === 'port') {
      data.port.onmessage = (e: MessageEvent<Float32Array>) => onAudio(e.data);
    } else if (data.type === 'audio') {
      onAudio(data.samples);
    } else if (data.type === 'reset') {
      stream?.reset();
      // The stream starts again at 0 from here.
      offset = inputSeconds;
      if (resampler) resampler = new StreamResampler(resampler.fromRate, RATE);
      debt = 0;
    }
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
