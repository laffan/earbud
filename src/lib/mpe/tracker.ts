/**
 * Notes from JIT-MPE's frames: a pitch starts after it has been active for `onFrames` frames in a row and ends
 * after `offFrames` inactive frames, so a frame that flickers does not split or start a note. A note struck again
 * while it still sounds shows up as a rise of the onset head for that pitch; past `retrigger`, the note ends and
 * a new one starts.
 */
import type { MpeFrame } from './stream';

export interface TrackedNote {
  pitch: number;
  start: number;
  /** null while it sounds. */
  end: number | null;
}

export interface TrackerOptions {
  onFrames?: number;
  offFrames?: number;
  /** Onset logit above which a sounding note is taken as struck again (null: never). */
  retrigger?: number | null;
  /** A note must have sounded this long before it can be struck again (s). */
  minRetriggerGap?: number;
}

export type TrackerEvent = { type: 'on'; note: TrackedNote } | { type: 'off'; note: TrackedNote };

export class NoteTracker {
  private readonly onFrames: number;
  private readonly offFrames: number;
  private readonly retrigger: number | null;
  private readonly minGap: number;
  private readonly activeRun = new Map<number, number>();
  private readonly inactiveRun = new Map<number, number>();
  private readonly sounding = new Map<number, TrackedNote>();
  private readonly lastOnset = new Map<number, number>();

  constructor(options: TrackerOptions = {}) {
    this.onFrames = options.onFrames ?? 2;
    this.offFrames = options.offFrames ?? 3;
    this.retrigger = options.retrigger === undefined ? 0.8 : options.retrigger;
    this.minGap = options.minRetriggerGap ?? 0.12;
  }

  /** Notes sounding now, by pitch. */
  get current(): TrackedNote[] {
    return [...this.sounding.values()].sort((a, b) => a.pitch - b.pitch);
  }

  push(frame: MpeFrame): TrackerEvent[] {
    const events: TrackerEvent[] = [];
    const active = new Set(frame.notes);
    // The frame covers audio up to `time`; a note found in it began about one frame earlier.
    const at = frame.time - 0.02;
    for (const pitch of active) {
      this.inactiveRun.delete(pitch);
      const run = (this.activeRun.get(pitch) ?? 0) + 1;
      this.activeRun.set(pitch, run);
      const note = this.sounding.get(pitch);
      const onset = frame.onset[pitch - 21] ?? -Infinity;
      if (!note) {
        if (run >= this.onFrames) {
          const started: TrackedNote = { pitch, start: at - (this.onFrames - 1) * 0.02, end: null };
          this.sounding.set(pitch, started);
          events.push({ type: 'on', note: started });
        }
      } else if (this.retrigger !== null && onset > this.retrigger && (this.lastOnset.get(pitch) ?? -Infinity) <= this.retrigger && at - note.start >= this.minGap) {
        note.end = at;
        events.push({ type: 'off', note });
        const again: TrackedNote = { pitch, start: at, end: null };
        this.sounding.set(pitch, again);
        events.push({ type: 'on', note: again });
      }
      this.lastOnset.set(pitch, onset);
    }
    for (const [pitch, note] of [...this.sounding]) {
      if (active.has(pitch)) continue;
      this.activeRun.delete(pitch);
      this.lastOnset.delete(pitch);
      const run = (this.inactiveRun.get(pitch) ?? 0) + 1;
      this.inactiveRun.set(pitch, run);
      if (run >= this.offFrames) {
        note.end = frame.time - this.offFrames * 0.02;
        this.sounding.delete(pitch);
        this.inactiveRun.delete(pitch);
        events.push({ type: 'off', note });
      }
    }
    for (const pitch of [...this.activeRun.keys()]) if (!active.has(pitch) && !this.sounding.has(pitch)) this.activeRun.delete(pitch);
    return events;
  }

  /** End every sounding note (the stream stopped). */
  flush(time: number): TrackerEvent[] {
    const events: TrackerEvent[] = [];
    for (const note of this.sounding.values()) {
      note.end = time;
      events.push({ type: 'off', note });
    }
    this.sounding.clear();
    this.activeRun.clear();
    this.inactiveRun.clear();
    return events;
  }
}
