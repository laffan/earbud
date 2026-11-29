/**
 * The key of what is being played, followed live: found once enough notes give it with some confidence, then
 * changed only when another key has won several checks in a row clearly, so a passing chromatic note or chord
 * does not move it. Checks run when the notes change (not every frame).
 */
import type { PianoNote } from '../transcription/types';
import { detectKey, type Key } from '../music/key';

export interface KeyFollowerOptions {
  /** Notes needed before a first key is named. */
  minNotes?: number;
  /** Confidence (see detectKey) for the first key, and for a change. */
  firstConfidence?: number;
  changeConfidence?: number;
  /** Checks in a row another key must win to replace the one found. */
  wins?: number;
  /** Only the most recent notes count. */
  window?: number;
}

export class KeyFollower {
  private found: Key | null = null;
  private challenger: { key: Key; wins: number } | null = null;
  private checkedAt = -1;
  private readonly options: Required<KeyFollowerOptions>;

  constructor(options: KeyFollowerOptions = {}) {
    this.options = { minNotes: 8, firstConfidence: 0.25, changeConfidence: 0.3, wins: 3, window: 48, ...options };
  }

  get key(): Key | null {
    return this.found;
  }

  reset() {
    this.found = null;
    this.challenger = null;
    this.checkedAt = -1;
  }

  /** Check again with the notes so far (`version` changes when they do; the same version is not checked twice). */
  update(notes: PianoNote[], version = notes.length): Key | null {
    if (version === this.checkedAt || notes.length < this.options.minNotes) return this.found;
    this.checkedAt = version;
    const est = detectKey(notes.slice(-this.options.window));
    if (!est) return this.found;
    const key: Key = { tonic: est.tonic, mode: est.mode };
    if (!this.found) {
      if (est.confidence > this.options.firstConfidence) this.found = key;
      return this.found;
    }
    if (key.tonic === this.found.tonic && key.mode === this.found.mode) {
      this.challenger = null;
      return this.found;
    }
    const same = this.challenger && this.challenger.key.tonic === key.tonic && this.challenger.key.mode === key.mode;
    this.challenger = { key, wins: same ? this.challenger!.wins + 1 : 1 };
    if (this.challenger.wins >= this.options.wins && est.confidence > this.options.changeConfidence) {
      this.found = key;
      this.challenger = null;
    }
    return this.found;
  }
}
