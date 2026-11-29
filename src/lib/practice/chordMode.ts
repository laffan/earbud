/**
 * Chord mode's logic, apart from audio and drawing: the chord sounding now, kept on screen until another is
 * played. Keys come from JIT-MPE's tracker. A chord replaces the one shown only when
 * - its keys name a chord (with *possible chords* on, two keys or keys that are no named chord count too),
 * - it contains a key struck after the shown chord was (letting keys go never changes the chord), and
 * - it has stayed the same for a moment (so a chord rolled or struck a little unevenly is named once, whole).
 * Keys still ringing from before (a held pedal) are left out when the keys struck last make a chord on their own.
 * The chords shown are kept as a short history, written as a bar each on a grand staff.
 */
import type { PianoNote } from '../transcription/types';
import { chordLabel, readChord, type ChordReading } from '../music/chordId';
import type { Key } from '../music/key';
import { scoreToAbc } from '../music/notation';
import type { GridNote } from '../music/quantize';
import { KeyFollower } from './keyFollower';

export interface ChordModeOptions {
  /** Also show two keys and keys that are no named chord, and what they could become. */
  possible: boolean;
  /** Keys from here up go on the treble staff (and are fingered by the right hand). */
  split: number;
  /** The key, or null to find it from what is played. */
  key: Key | null;
  /** Chords the score shows. */
  historyShown: number;
}

export const DEFAULT_CHORD_MODE: ChordModeOptions = { possible: false, split: 60, key: null, historyShown: 4 };

export interface Shown {
  reading: ChordReading;
  /** When it was named. */
  since: number;
  /** The latest strike among its keys. */
  struck: number;
}

export interface ChordModeState {
  shown: Shown | null;
  /** Keys sounding now. */
  sounding: number[];
  key: Key | null;
  keyFound: boolean;
  /** The chords shown, oldest first (the last is the one shown now). */
  history: Shown[];
  abc: string;
}

interface Held {
  pitch: number;
  start: number;
  end: number | null;
}

/** A chord must stay the same this long before it is named (s). */
const SETTLE = 0.1;

export class ChordFollower {
  options: ChordModeOptions;
  private notes: Held[] = [];
  private shown: Shown | null = null;
  private history: Shown[] = [];
  private pending: { id: string; since: number; reading: ChordReading; struck: number } | null = null;
  private readonly keys = new KeyFollower({ minNotes: 12 });
  private started = 0;

  constructor(options: Partial<ChordModeOptions> = {}) {
    this.options = { ...DEFAULT_CHORD_MODE, ...options };
  }

  setOptions(patch: Partial<ChordModeOptions>) {
    this.options = { ...this.options, ...patch };
  }

  reset() {
    this.notes = [];
    this.shown = null;
    this.history = [];
    this.pending = null;
    this.keys.reset();
    this.started = 0;
  }

  noteOn(pitch: number, time: number) {
    this.notes.push({ pitch, start: time, end: null });
    this.started++;
    if (this.notes.length > 400) this.notes = this.notes.slice(-300);
  }

  noteOff(pitch: number, time: number) {
    for (let i = this.notes.length - 1; i >= 0; i--) {
      const n = this.notes[i];
      if (n.pitch === pitch && n.end === null) {
        n.end = time;
        return;
      }
    }
  }

  private id(r: ChordReading): string {
    return r.chord ? `${r.chord.root}:${r.chord.quality}:${r.chord.bass}` : `keys:${r.pcs.join(',')}:${r.bass}`;
  }

  private acceptable(r: ChordReading): boolean {
    return r.chord !== null || (this.options.possible && r.pcs.length >= 2);
  }

  update(now: number): ChordModeState {
    const held = this.notes.filter((n) => n.end === null && n.start <= now);
    let keysNow = held;
    let reading = readChord(held.map((n) => n.pitch));
    if (this.shown) {
      // Keys of the chord shown still ringing (a held pedal) under keys struck since: when the new keys make a
      // chord on their own, that is the chord played.
      const after = this.shown.struck + 0.005;
      const fresh = held.filter((n) => n.start > after);
      if (fresh.length >= 2 && fresh.length < held.length) {
        const alone = readChord(fresh.map((n) => n.pitch));
        if (alone.chord) {
          reading = alone;
          keysNow = fresh;
        }
      }
    }
    const struck = keysNow.length ? Math.max(...keysNow.map((n) => n.start)) : -Infinity;
    const id = this.id(reading);
    if (keysNow.length && this.acceptable(reading)) {
      if (this.shown && id === this.id(this.shown.reading)) {
        // The same chord: keep the fuller voicing.
        if (reading.pitches.length >= this.shown.reading.pitches.length) this.shown.reading = reading;
        this.pending = null;
      } else if (!this.shown || struck > this.shown.struck + 0.005) {
        if (this.pending && this.pending.id === id) {
          this.pending.reading = reading;
          this.pending.struck = struck;
          if (now - this.pending.since >= SETTLE) {
            this.shown = { reading, since: now, struck };
            this.history.push(this.shown);
            if (this.history.length > 32) this.history.shift();
            this.pending = null;
          }
        } else {
          this.pending = { id, since: now, reading, struck };
        }
      }
    } else {
      this.pending = null;
    }

    let key = this.options.key;
    let keyFound = false;
    if (!key) {
      const all: PianoNote[] = this.notes.map((n) => ({ pitch: n.pitch, startTime: n.start, endTime: n.end ?? now, velocity: 90 }));
      key = this.keys.update(all, this.started);
      keyFound = key !== null;
    }
    return { shown: this.shown, sounding: held.map((n) => n.pitch).sort((a, b) => a - b), key, keyFound, history: this.history, abc: this.abc(key) };
  }

  /** The last chords shown, a bar each: the keys from the split up on the treble staff, the rest on the bass. */
  private abc(key: Key | null): string {
    const shown = this.history.slice(-this.options.historyShown);
    if (shown.length === 0) return '';
    const treble: GridNote[] = [];
    const bass: GridNote[] = [];
    const chords: { start: number; symbol: string }[] = [];
    shown.forEach((s, i) => {
      const start = i * 16;
      for (const pitch of s.reading.pitches) (pitch >= this.options.split ? treble : bass).push({ pitch, start, length: 16, velocity: 80 });
      if (s.reading.chord) chords.push({ start, symbol: chordLabel(s.reading.chord, key) });
    });
    return scoreToAbc({ meter: { beats: 4 }, key: key ?? { tonic: 0, mode: 'major' }, bars: shown.length, treble, bass, chords, barsPerLine: shown.length });
  }
}

/**
 * Where the missing notes of a possible chord go on the keyboard: each in the octave nearest the keys played,
 * not on a key already played.
 */
export function placeMissing(pitches: number[], missing: number[]): number[] {
  if (pitches.length === 0) return missing.map((pc) => 60 + pc);
  const low = Math.min(...pitches);
  const high = Math.max(...pitches);
  return missing.map((pc) => {
    let best = low + ((pc - low + 120) % 12);
    let bestDistance = Infinity;
    for (let p = low - 12 + ((pc - low + 120) % 12); p <= high + 12; p += 12) {
      if (pitches.includes(p)) continue;
      const distance = Math.min(...pitches.map((q) => Math.abs(p - q))) + (p < low ? 3 : 0);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = p;
      }
    }
    return best;
  });
}
