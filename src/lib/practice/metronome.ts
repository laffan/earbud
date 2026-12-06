/**
 * The metronome behind the overlay (the button beside Settings): a beat grid on an audio context of its own,
 * clicks scheduled a little ahead of the clock (or none, when it is silent), and the beat position for the
 * swinging wand. It keeps running while the app moves between screens; only its own stop button stops it.
 *
 * Its context is a `LiveContext`, renewed in the tap that starts it when the old one may be stuck (the app was in
 * the background, a recording took the audio).
 */
import { LiveContext } from '../audio/liveContext';
import { scheduleClick } from './click';

export const MIN_BPM = 30;
export const MAX_BPM = 250;
/** Taps further apart than this start a new count. */
export const TAP_RESET = 2;
/** Seconds of clicks scheduled ahead of the clock. */
const LOOKAHEAD = 0.15;

export function clampBpm(bpm: number): number {
  if (!Number.isFinite(bpm)) return 100;
  return Math.round(Math.min(MAX_BPM, Math.max(MIN_BPM, bpm)));
}

/** The tempo of a run of taps (seconds, ascending): the median gap of the last eight. Null under two taps. */
export function tempoFromTaps(taps: readonly number[]): number | null {
  const recent = taps.slice(-8);
  if (recent.length < 2) return null;
  const gaps = recent
    .slice(1)
    .map((t, i) => t - recent[i])
    .filter((g) => g > 0)
    .sort((a, b) => a - b);
  if (gaps.length === 0) return null;
  const mid = gaps.length >> 1;
  const median = gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
  return clampBpm(60 / median);
}

/** Collects taps; a pause longer than `TAP_RESET` starts again. */
export class TapTempo {
  private taps: number[] = [];

  /** A tap at `time` seconds: the tempo so far, or null after the first tap. */
  tap(time: number): number | null {
    const last = this.taps[this.taps.length - 1];
    if (last !== undefined && (time - last > TAP_RESET || time <= last)) this.taps = [];
    this.taps.push(time);
    if (this.taps.length > 8) this.taps.shift();
    return tempoFromTaps(this.taps);
  }

  get count(): number {
    return this.taps.length;
  }

  reset() {
    this.taps = [];
  }
}

/**
 * The wand's angle (degrees, 0 = upright, positive to the right) `beats` into the run: like a clockwork
 * metronome it reaches the end of a swing on every beat, right on even beats and left on odd ones.
 */
export function wandAngle(beats: number | null, swing = 28): number {
  if (beats === null || beats < 0) return 0;
  return swing * Math.cos(Math.PI * beats);
}

/** The dial: a sweep of 300°, from 210° (MIN_BPM, lower left) clockwise to 150° (MAX_BPM, lower right). */
export const DIAL_SWEEP = 300;

/** The dial's angle (degrees clockwise from 12 o'clock) for a tempo. */
export function dialAngle(bpm: number): number {
  const f = (clampBpm(bpm) - MIN_BPM) / (MAX_BPM - MIN_BPM);
  return -DIAL_SWEEP / 2 + f * DIAL_SWEEP;
}

/** The tempo at a dial angle (degrees clockwise from 12 o'clock, any turn). Beyond the ends: the nearer end. */
export function bpmAtDialAngle(angle: number): number {
  let a = ((angle % 360) + 540) % 360 - 180;
  if (a < -DIAL_SWEEP / 2 || a > DIAL_SWEEP / 2) a = a < 0 ? -DIAL_SWEEP / 2 : DIAL_SWEEP / 2;
  return clampBpm(MIN_BPM + ((a + DIAL_SWEEP / 2) / DIAL_SWEEP) * (MAX_BPM - MIN_BPM));
}

export interface MetronomeSettings {
  bpm: number;
  /** Beats in a bar; the first is accented. 1: no accent. */
  beats: number;
  /** False: silent (the wand still swings). */
  sound: boolean;
}

export const DEFAULT_METRONOME: MetronomeSettings = { bpm: 100, beats: 4, sound: true };

export interface MetronomeOptions {
  /** Creates the audio context (tests). */
  create?: () => AudioContext;
  log?: (message: string) => void;
  /** setInterval stand-in (tests). */
  every?: (fn: () => void, ms: number) => () => void;
}

export class Metronome {
  settings: MetronomeSettings;
  private readonly live: LiveContext;
  private origin = 0;
  private next = 0;
  private cancel: (() => void) | null = null;

  constructor(
    settings: Partial<MetronomeSettings> = {},
    private readonly options: MetronomeOptions = {},
  ) {
    this.settings = { ...DEFAULT_METRONOME, ...settings, bpm: clampBpm(settings.bpm ?? DEFAULT_METRONOME.bpm) };
    this.live = new LiveContext({ create: options.create, log: options.log, latencyHint: 'interactive' });
  }

  get running(): boolean {
    return this.cancel !== null;
  }

  private get period(): number {
    return 60 / this.settings.bpm;
  }

  /** Start, inside a tap (the audio context starts in it). The first beat is 0.1 s away. */
  start() {
    this.stop();
    const ctx = this.live.wake();
    this.origin = ctx.currentTime + 0.1;
    this.next = 0;
    this.tick();
    const every = this.options.every ?? ((fn: () => void, ms: number) => {
      const id = setInterval(fn, ms);
      return () => clearInterval(id);
    });
    this.cancel = every(() => this.tick(), 25);
  }

  stop() {
    this.cancel?.();
    this.cancel = null;
  }

  /** Beats since the first (fractional; negative before it), or null when stopped. */
  beats(): number | null {
    if (!this.running) return null;
    return (this.live.context.currentTime - this.origin) / this.period;
  }

  /** A new tempo; while running, the beat carries on from where it is (no jump in the wand). */
  setBpm(bpm: number) {
    const next = clampBpm(bpm);
    if (next === this.settings.bpm) return;
    if (this.running) {
      const now = this.live.context.currentTime;
      const at = Math.max(0, (now - this.origin) / this.period);
      this.settings = { ...this.settings, bpm: next };
      this.origin = now - at * this.period;
      // Clicks already scheduled (within the lookahead) stay; the grid goes on from the next beat.
      this.next = Math.max(Math.floor(at) + 1, 0);
    } else {
      this.settings = { ...this.settings, bpm: next };
    }
  }

  setBeats(beats: number) {
    this.settings = { ...this.settings, beats: Math.max(1, Math.min(12, Math.round(beats))) };
  }

  setSound(on: boolean) {
    this.settings = { ...this.settings, sound: on };
  }

  dispose() {
    this.stop();
    this.live.dispose();
  }

  private tick() {
    const ctx = this.live.context;
    const horizon = ctx.currentTime + LOOKAHEAD;
    while (this.origin + this.next * this.period < horizon) {
      const when = this.origin + this.next * this.period;
      if (this.settings.sound && when >= ctx.currentTime - 0.01) {
        const accent = this.settings.beats > 1 && this.next % this.settings.beats === 0;
        scheduleClick(ctx, when, accent, 0.9);
      }
      this.next++;
    }
  }
}
