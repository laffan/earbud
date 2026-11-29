/**
 * The microphone as a stream of samples, for the practice modes: getUserMedia with the speech processing off
 * (echo cancellation, noise suppression and gain control damage piano sound), an audio worklet that passes the
 * samples on in blocks of 1024, and a fallback to a ScriptProcessorNode where worklets are missing. The blocks go
 * to a MessagePort (a worker reads them there, off the page's thread) and/or to `onChunk` on the page.
 *
 * `start()` must be called inside the tap that starts listening: WebKit only lets audio start during a gesture.
 */
const WORKLET = `
class EarbudTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(1024);
    this.n = 0;
    this.target = null;
    this.copy = false;
    this.started = false;
    this.port.onmessage = (e) => {
      if (e.data && e.data.port) this.target = e.data.port;
      if (e.data && 'copy' in e.data) this.copy = e.data.copy;
    };
  }
  process(inputs) {
    const input = inputs[0];
    if (input && input.length) {
      if (!this.started) {
        // The audio clock at the first sample: where the recording starts on it.
        this.started = true;
        this.port.postMessage({ start: currentTime });
      }
      const a = input[0];
      const b = input.length > 1 ? input[1] : null;
      for (let i = 0; i < a.length; i++) {
        this.buf[this.n++] = b ? 0.5 * (a[i] + b[i]) : a[i];
        if (this.n === this.buf.length) {
          const out = this.buf;
          if (this.target) {
            if (this.copy) this.port.postMessage(out.slice());
            this.target.postMessage(out, [out.buffer]);
          } else {
            this.port.postMessage(out, [out.buffer]);
          }
          this.buf = new Float32Array(1024);
          this.n = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('earbud-tap', EarbudTap);
`;

export interface LiveInputOptions {
  /** Microphone device id ('' = the system's). */
  deviceId?: string;
  /** Blocks of samples on the page (in order). */
  onChunk?: (samples: Float32Array) => void;
  /** Where blocks also go (a worker's port). */
  port?: MessagePort;
  log?: (message: string) => void;
}

function contextClass(): typeof AudioContext {
  return window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
}

export class LiveInput {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private nodes: AudioNode[] = [];
  private stopped = false;
  /** Rough input level (dBFS RMS of the last block). */
  levelDb = -120;
  /** The audio clock (s) at the first sample passed on, once known. */
  startTime: number | null = null;

  constructor(private readonly options: LiveInputOptions = {}) {}

  get sampleRate(): number {
    return this.ctx?.sampleRate ?? 44100;
  }

  get context(): AudioContext | null {
    return this.ctx;
  }

  /**
   * Ask for the microphone and start passing on samples. The audio context is made synchronously first (inside
   * the gesture); 44.1 kHz is asked for, so the browser resamples, but another rate may come back.
   */
  async start(): Promise<void> {
    const Ctx = contextClass();
    let ctx: AudioContext;
    try {
      ctx = new Ctx({ sampleRate: 44100, latencyHint: 'interactive' });
    } catch {
      ctx = new Ctx({ latencyHint: 'interactive' });
    }
    this.ctx = ctx;
    void ctx.resume().catch(() => {});
    const deviceId = this.options.deviceId;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
      });
    } catch (error) {
      if (deviceId && error instanceof DOMException && error.name === 'OverconstrainedError') {
        this.options.log?.('the chosen microphone is not connected; using the default');
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      } else {
        void ctx.close().catch(() => {});
        this.ctx = null;
        throw error;
      }
    }
    if (this.stopped) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = stream;
    const source = ctx.createMediaStreamSource(stream);
    const silent = ctx.createGain();
    silent.gain.value = 0;
    silent.connect(ctx.destination);
    const onBlock = (samples: Float32Array) => {
      let sum = 0;
      for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
      this.levelDb = 10 * Math.log10(sum / samples.length + 1e-12);
      this.options.onChunk?.(samples);
    };
    if (ctx.audioWorklet) {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      try {
        await ctx.audioWorklet.addModule(url);
      } finally {
        URL.revokeObjectURL(url);
      }
      const node = new AudioWorkletNode(ctx, 'earbud-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      if (this.options.port) {
        node.port.postMessage({ port: this.options.port, copy: !!this.options.onChunk }, [this.options.port]);
      }
      node.port.onmessage = (e: MessageEvent<Float32Array | { start: number }>) => {
        if (e.data instanceof Float32Array) onBlock(e.data);
        else if (typeof e.data?.start === 'number') this.startTime = e.data.start;
      };
      source.connect(node).connect(silent);
      this.nodes = [source, node, silent];
    } else {
      const node = ctx.createScriptProcessor(2048, 1, 1);
      const port = this.options.port;
      node.onaudioprocess = (e) => {
        if (this.startTime === null) this.startTime = e.playbackTime - e.inputBuffer.duration;
        const samples = e.inputBuffer.getChannelData(0).slice();
        if (port) {
          const copy = samples.slice();
          port.postMessage(copy, [copy.buffer]);
        }
        onBlock(samples);
      };
      source.connect(node).connect(silent);
      this.nodes = [source, node, silent];
    }
    this.options.log?.(`listening at ${ctx.sampleRate} Hz (${stream.getAudioTracks()[0]?.label || 'microphone'})`);
  }

  stop() {
    this.stopped = true;
    for (const n of this.nodes) {
      try {
        n.disconnect();
      } catch {
        // already disconnected
      }
    }
    this.nodes = [];
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}
