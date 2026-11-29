/**
 * Live JIT-MPE on the microphone: the input's worklet sends its blocks straight to the worker (a MessageChannel),
 * the worker sends frames back. `start()` must be called inside the tap that starts listening.
 */
import { LiveInput } from '../practice/liveInput';
import type { LiveFrame, WorkerIn, WorkerOut } from './jitMpe.worker';

export type { LiveFrame } from './jitMpe.worker';
import type { MpeFrame } from './stream';

/** A frame from the worker as the tracker reads it (onsets of the notes that are not active are not needed). */
export function trackerFrame(f: LiveFrame): MpeFrame {
  const onset = new Float32Array(88).fill(-10);
  f.notes.forEach((p, i) => (onset[p - 21] = f.onsets[i]));
  return { frame: f.frame, time: f.time, notes: f.notes, probability: new Float32Array(0), onset, levelDb: f.levelDb };
}

export interface LiveMpeOptions {
  deviceId?: string;
  onFrames: (frames: LiveFrame[]) => void;
  onReady?: (msPerFrame: number) => void;
  onError?: (message: string) => void;
  /** Share of real time the worker spends (1 = just keeping up), and blocks it had to skip. */
  onLoad?: (load: number, skipped: number) => void;
  log?: (message: string) => void;
}

export class LiveMpe {
  private worker: Worker | null = null;
  private input: LiveInput | null = null;

  constructor(private readonly options: LiveMpeOptions) {}

  get running(): boolean {
    return this.input !== null;
  }

  get levelDb(): number {
    return this.input?.levelDb ?? -120;
  }

  /** The input's audio context (for clicks on the same clock). */
  get context(): AudioContext | null {
    return this.input?.context ?? null;
  }

  /** Audio-clock time of a frame's `time` (seconds since the first input sample), once the input has started. */
  clockTime(frameTime: number): number | null {
    const start = this.input?.startTime;
    return start === null || start === undefined ? null : start + frameTime;
  }

  async start(): Promise<void> {
    this.stop();
    const channel = new MessageChannel();
    const input = new LiveInput({ deviceId: this.options.deviceId, port: channel.port1, log: this.options.log });
    this.input = input;
    // The audio context is made synchronously in here (inside the gesture); its rate is known at once.
    const started = input.start();
    const worker = new Worker(new URL('./jitMpe.worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    worker.onmessage = (e: MessageEvent<WorkerOut>) => {
      const data = e.data;
      if (data.type === 'frames') {
        this.options.onFrames(data.frames);
        this.options.onLoad?.(data.load, data.skipped);
      } else if (data.type === 'ready') this.options.onReady?.(data.msPerFrame);
      else if (data.type === 'error') this.options.onError?.(data.message);
    };
    worker.onerror = (e) => this.options.onError?.(e.message || 'The pitch worker stopped');
    const init: WorkerIn = { type: 'init', base: document.baseURI, inputRate: input.sampleRate, delay: 4 };
    worker.postMessage(init);
    const port: WorkerIn = { type: 'port', port: channel.port2 };
    worker.postMessage(port, [channel.port2]);
    try {
      await started;
    } catch (error) {
      this.stop();
      throw error;
    }
  }

  reset() {
    const message: WorkerIn = { type: 'reset' };
    this.worker?.postMessage(message);
  }

  stop() {
    this.input?.stop();
    this.input = null;
    this.worker?.terminate();
    this.worker = null;
  }
}
