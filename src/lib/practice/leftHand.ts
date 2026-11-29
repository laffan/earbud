/**
 * Left hand mode's logic, apart from audio and drawing. Notes heard (from JIT-MPE's tracker) are split at a key:
 * above it the right hand's melody, below it what the left hand plays. A chord for the left hand is suggested
 * from the melody, in the key and palette chosen, and voiced in a style with fingers for each key.
 *
 * - With a beat: a chord per bar (or half bar) from a downbeat. While a segment is played, its chord is the best
 *   for its melody so far (the likeliest after the chord before until a note is heard); at its end it is kept.
 *   The score shows the last few bars: the melody snapped to eighths, the left hand in the style, chord symbols.
 * - Free: the chord follows the last few melody notes, and changes only when another chord fits them clearly
 *   better and the current one has lasted a moment; the score shows each chord with the melody heard over it.
 */
import type { PianoNote } from '../transcription/types';
import { accompany, voiceLead, handRanges, type AccompanimentStyle } from '../music/accompany';
import { chordTones } from '../music/chords';
import { fingerChord, type Fingering } from '../music/fingering';
import {
  chordSymbol,
  likelyNext,
  segmentFit,
  suggestChord,
  suggestKeyless,
  transitionScore,
  type HarmonizeOptions,
  type HarmonyChord,
  type MelodyNote,
  type Palette,
  type Segment,
  type Suggestion,
} from '../music/harmony';
import { detectKey, type Key } from '../music/key';
import { scoreToAbc } from '../music/notation';
import { extractMelody, STEPS_PER_BEAT, type GridNote, type Meter } from '../music/quantize';

export interface CoachOptions {
  mode: 'beat' | 'free';
  /** The key, or null to find it from the melody. */
  key: Key | null;
  palette: Palette;
  style: AccompanimentStyle;
  rootPosition: boolean;
  /** Notes at or above this are the right hand's. */
  split: number;
  bpm: number;
  meter: Meter;
  perBar: 1 | 2;
  /** Bars the beat-mode score shows. */
  barsShown: number;
}

export const DEFAULT_COACH: CoachOptions = {
  mode: 'beat',
  key: null,
  palette: 'diatonic',
  style: 'block',
  rootPosition: false,
  split: 60,
  bpm: 72,
  meter: { beats: 4 },
  perBar: 1,
  barsShown: 4,
};

export interface HeldNote {
  pitch: number;
  start: number;
  /** null while it sounds. */
  end: number | null;
}

export interface Suggested {
  chord: HarmonyChord;
  symbol: string;
  /** The left hand's keys in the style (every key of the hand position) and fingers for them. */
  keys: number[];
  fingering: Fingering;
  /** Chord tones the left hand is playing now / of all of them. */
  matched: number;
  needed: number;
}

export interface CoachState {
  key: Key;
  keyFound: boolean;
  current: Suggested | null;
  next: { chord: HarmonyChord; symbol: string } | null;
  /** Keys heard now, each hand. */
  rightHeld: number[];
  leftHeld: number[];
  /** Beat mode: bar and beat now (0-based; bar < 0 during the count-in). */
  bar: number;
  beat: number;
  abc: string;
}

interface Committed {
  start: number;
  length: number;
  chord: HarmonyChord;
}

interface FreeGroup {
  chord: HarmonyChord;
  pitches: number[];
}

const C_MAJOR: Key = { tonic: 0, mode: 'major' };
/** Free mode: melody notes the chord is judged on, how much better another chord must fit, and how long one lasts at least. */
const FREE_WINDOW = 4;
const FREE_MARGIN = 0.6;
const FREE_MIN_SECONDS = 0.7;

export class LeftHandCoach {
  options: CoachOptions;
  private notes: HeldNote[] = [];
  /** Beat mode: the downbeat of bar 1 (seconds on the notes' clock). */
  private downbeat: number | null = null;
  private committed: Committed[] = [];
  private free: { chord: HarmonyChord; since: number } | null = null;
  private freeGroups: { chord: HarmonyChord; since: number; until: number }[] = [];
  private foundKey: Key | null = null;
  private keyChallenger: { key: Key; wins: number } | null = null;
  private keyCheckedAt = 0;
  private lastVoicing: number[] | null = null;

  constructor(options: Partial<CoachOptions> = {}) {
    this.options = { ...DEFAULT_COACH, ...options };
  }

  setOptions(patch: Partial<CoachOptions>) {
    this.options = { ...this.options, ...patch };
    // A different key, palette or rhythm starts the chords again.
    if ('key' in patch || 'palette' in patch || 'perBar' in patch || 'meter' in patch || 'bpm' in patch || 'mode' in patch) {
      this.committed = [];
      this.free = null;
      this.freeGroups = [];
    }
  }

  /** Begin: in beat mode, bar 1 starts at `downbeat`. */
  start(downbeat: number | null) {
    this.notes = [];
    this.committed = [];
    this.free = null;
    this.freeGroups = [];
    this.foundKey = null;
    this.keyChallenger = null;
    this.keyCheckedAt = 0;
    this.lastVoicing = null;
    this.downbeat = downbeat;
  }

  noteOn(pitch: number, time: number) {
    this.notes.push({ pitch, start: time, end: null });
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

  private get period(): number {
    return 60 / this.options.bpm;
  }

  private get segmentSteps(): number {
    const bar = this.options.meter.beats * STEPS_PER_BEAT;
    return this.options.meter.beats % this.options.perBar === 0 ? bar / this.options.perBar : bar;
  }

  /** The right hand's melody line up to `now`, as notes (sounding ones end now). */
  private melody(now: number): PianoNote[] {
    const right = this.notes
      .filter((n) => n.pitch >= this.options.split && n.start <= now)
      .map((n) => ({ pitch: n.pitch, startTime: n.start, endTime: n.end ?? now, velocity: 90 }));
    return extractMelody(right, { minDuration: 0.05 });
  }

  /**
   * The key chosen, or found from the melody: first once eight notes say it with some confidence (until then
   * chords are chosen without a key), then changed only when another key has won the last three checks (one per
   * new melody note) clearly.
   */
  private key(melody: PianoNote[]): { key: Key; found: boolean } {
    if (this.options.key) return { key: this.options.key, found: false };
    if (melody.length !== this.keyCheckedAt && melody.length >= 8) {
      this.keyCheckedAt = melody.length;
      const est = detectKey(melody.slice(-48));
      if (est) {
        const same = this.foundKey && est.tonic === this.foundKey.tonic && est.mode === this.foundKey.mode;
        if (!this.foundKey) {
          if (est.confidence > 0.25) this.foundKey = { tonic: est.tonic, mode: est.mode };
        } else if (same) {
          this.keyChallenger = null;
        } else {
          const challenger = this.keyChallenger;
          const wins = challenger && challenger.key.tonic === est.tonic && challenger.key.mode === est.mode ? challenger.wins + 1 : 1;
          this.keyChallenger = { key: { tonic: est.tonic, mode: est.mode }, wins };
          if (wins >= 3 && est.confidence > 0.3) {
            this.foundKey = this.keyChallenger.key;
            this.keyChallenger = null;
          }
        }
      }
    }
    return { key: this.foundKey ?? C_MAJOR, found: this.foundKey !== null };
  }

  /** The best chord for a segment: in the key once it is known, else among all major and minor triads. */
  private suggest(notes: MelodyNote[], segment: Segment, prev: HarmonyChord | null, key: Key, found: boolean, options: HarmonizeOptions): Suggestion {
    if (!found && !this.options.key) return suggestKeyless(notes, segment, prev, options);
    return suggestChord(notes, segment, prev, key, options);
  }

  private suggested(chord: HarmonyChord, key: Key, held: number[]): Suggested {
    const ranges = handRanges('left', null);
    const top = Math.min(ranges.chord[1], this.options.split - 1);
    const voicing = voiceLead(chord, Math.min(ranges.chord[0], top - 9), top, this.lastVoicing, this.options.rootPosition);
    this.lastVoicing = voicing;
    // The hand position over one bar of the style.
    const { shapes } = accompany([{ start: 0, length: this.options.meter.beats * STEPS_PER_BEAT, chord }], {
      meter: this.options.meter,
      style: this.options.style,
      hand: 'left',
      bars: 1,
      melodyRange: [this.options.split, this.options.split + 12],
      rootPosition: this.options.rootPosition,
    });
    const keys = this.options.style === 'block' || this.options.style === 'pulse' ? voicing : (shapes[0]?.pitches ?? voicing);
    const tones = new Set(chordTones(chord));
    const heldPcs = new Set(held.map((p) => p % 12));
    return {
      chord,
      symbol: chordSymbol(chord, key),
      keys,
      fingering: fingerChord(keys, 'left'),
      matched: [...tones].filter((pc) => heldPcs.has(pc)).length,
      needed: tones.size,
    };
  }

  update(now: number): CoachState {
    const melody = this.melody(now);
    const { key, found } = this.key(melody);
    const sounding = this.notes.filter((n) => n.end === null && n.start <= now);
    const rightHeld = sounding.filter((n) => n.pitch >= this.options.split).map((n) => n.pitch);
    const leftHeld = sounding.filter((n) => n.pitch < this.options.split).map((n) => n.pitch);
    return this.options.mode === 'beat'
      ? this.updateBeat(now, melody, key, found, rightHeld, leftHeld)
      : this.updateFree(now, melody, key, found, rightHeld, leftHeld);
  }

  private toSteps(t: number): number {
    return ((t - (this.downbeat ?? 0)) / this.period) * STEPS_PER_BEAT;
  }

  private updateBeat(now: number, melody: PianoNote[], key: Key, found: boolean, rightHeld: number[], leftHeld: number[]): CoachState {
    const segSteps = this.segmentSteps;
    const barSteps = this.options.meter.beats * STEPS_PER_BEAT;
    const nowStep = this.toSteps(now);
    const seg = Math.floor(nowStep / segSteps);
    const inSteps: MelodyNote[] = melody.map((n) => ({ pitch: n.pitch, start: this.toSteps(n.startTime), end: this.toSteps(n.endTime) }));
    // Keep the chord of every segment that has ended.
    const last = this.committed[this.committed.length - 1];
    let from = last ? last.start / segSteps + 1 : 0;
    if (seg - from > 64) from = seg - 64;
    for (let i = Math.max(0, from); i < seg; i++) {
      const start = i * segSteps;
      const prev = this.committed[this.committed.length - 1]?.chord ?? null;
      const s = this.suggest(inSteps, { start, end: start + segSteps, barStart: start % barSteps === 0 }, prev, key, found, { palette: this.options.palette, beat: STEPS_PER_BEAT });
      this.committed.push({ start, length: segSteps, chord: s.chord });
    }
    let current: Suggested | null = null;
    let next: CoachState['next'] = null;
    if (seg >= 0) {
      const start = seg * segSteps;
      const prev = this.committed[this.committed.length - 1]?.chord ?? null;
      const heard = inSteps.filter((n) => n.end > start && n.start < start + segSteps);
      const keyed = found || !!this.options.key;
      const chord = heard.length
        ? this.suggest(heard, { start, end: start + segSteps, barStart: start % barSteps === 0 }, prev, key, found, { palette: this.options.palette, beat: STEPS_PER_BEAT }).chord
        : (prev && !keyed ? prev : (likelyNext(prev, key, this.options.palette, 1)[0] ?? suggestChord([], { start, end: start + segSteps }, prev, key).chord));
      current = this.suggested(chord, key, leftHeld);
      const after = keyed ? likelyNext(chord, key, this.options.palette, 1)[0] : null;
      if (after) next = { chord: after, symbol: chordSymbol(after, key) };
    } else if (found || this.options.key) {
      // Count-in: what the first chord will likely be.
      const first = likelyNext(null, key, this.options.palette, 1)[0];
      if (first) next = { chord: first, symbol: chordSymbol(first, key) };
    }
    const bar = Math.floor(nowStep / barSteps);
    const beat = Math.floor((nowStep - bar * barSteps) / STEPS_PER_BEAT);
    return { key, keyFound: found, current, next, rightHeld, leftHeld, bar, beat, abc: this.beatAbc(nowStep, inSteps, key, current) };
  }

  private beatAbc(nowStep: number, melody: MelodyNote[], key: Key, current: Suggested | null): string {
    const barSteps = this.options.meter.beats * STEPS_PER_BEAT;
    const shown = this.options.barsShown;
    const bar = Math.max(0, Math.floor(nowStep / barSteps));
    // The current bar is the last of the window, until the window fills.
    const fromBar = Math.max(0, bar - shown + 1);
    const windowStart = fromBar * barSteps;
    const windowEnd = windowStart + shown * barSteps;
    const grid = 2;
    const snapped: GridNote[] = [];
    for (const n of melody) {
      if (n.start >= nowStep + 0.5 || n.end <= windowStart) continue;
      const start = Math.max(windowStart, Math.round(n.start / grid) * grid);
      const end = Math.min(windowEnd, Math.max(start + grid, Math.round(Math.min(n.end, nowStep) / grid) * grid));
      const prev = snapped[snapped.length - 1];
      if (prev && prev.start === start) continue;
      if (prev && prev.start + prev.length > start) prev.length = start - prev.start;
      if (end > start) snapped.push({ pitch: n.pitch, start, length: end - start, velocity: 90 });
    }
    const segSteps = this.segmentSteps;
    const spans = this.committed.filter((c) => c.start + c.length > windowStart && c.start < windowEnd).map((c) => ({ ...c }));
    const curSeg = Math.floor(nowStep / segSteps) * segSteps;
    if (current && curSeg >= 0) spans.push({ start: curSeg, length: segSteps, chord: current.chord });
    const left = accompany(spans, {
      meter: this.options.meter,
      style: this.options.style,
      hand: 'left',
      bars: fromBar + shown,
      melodyRange: [this.options.split, this.options.split + 12],
      rootPosition: this.options.rootPosition,
    }).notes.filter((n) => n.start >= windowStart && n.start < Math.min(windowEnd, curSeg + segSteps) && n.start <= nowStep + segSteps);
    const chords: { start: number; symbol: string }[] = [];
    let lastSymbol = '';
    for (const s of spans.sort((a, b) => a.start - b.start)) {
      const symbol = chordSymbol(s.chord, key);
      if (symbol !== lastSymbol || s.start === windowStart) chords.push({ start: Math.max(windowStart, s.start), symbol });
      lastSymbol = symbol;
    }
    return scoreToAbc({ meter: this.options.meter, key, bars: shown, fromBar, treble: snapped, bass: left, chords, barsPerLine: shown });
  }

  private updateFree(now: number, melody: PianoNote[], key: Key, found: boolean, rightHeld: number[], leftHeld: number[]): CoachState {
    const opts = { palette: this.options.palette, beat: 0.5, metric: false };
    const keyed = found || !!this.options.key;
    const recent = melody.slice(-FREE_WINDOW).map((n) => ({ pitch: n.pitch, start: n.startTime, end: n.endTime }));
    const prevChord = this.freeGroups[this.freeGroups.length - 1]?.chord ?? null;
    if (recent.length > 0) {
      const segment = { start: recent[0].start, end: now + 0.01 };
      const best = this.suggest(recent, segment, this.free ? prevChord : null, key, found, opts).chord;
      if (!this.free) {
        this.free = { chord: best, since: recent[0].start };
      } else if (best.root !== this.free.chord.root || best.quality !== this.free.chord.quality) {
        // Judge both on the notes since the current chord began (at most the window), or the newest note.
        const since = recent.filter((n) => n.start >= this.free!.since - 0.05);
        const judged = since.length ? since : recent.slice(-1);
        const seg = { start: judged[0].start, end: now + 0.01 };
        const move = (c: HarmonyChord) => (keyed ? transitionScore(prevChord, c) : 0);
        const gain = segmentFit(best, judged, seg, opts) + move(best) - (segmentFit(this.free.chord, judged, seg, opts) + move(this.free.chord));
        if (gain > FREE_MARGIN && now - this.free.since >= FREE_MIN_SECONDS) {
          // The new chord starts at the first of the notes that call for it.
          const firstFitting = judged.find((n) => segmentFit(best, [n], seg, opts) > segmentFit(this.free!.chord, [n], seg, opts)) ?? judged[judged.length - 1];
          const at = Math.max(this.free.since + 0.01, firstFitting.start);
          this.freeGroups.push({ chord: this.free.chord, since: this.free.since, until: at });
          if (this.freeGroups.length > 8) this.freeGroups.shift();
          this.free = { chord: best, since: at };
        }
      }
    }
    const current = this.free ? this.suggested(this.free.chord, key, leftHeld) : null;
    const after = keyed ? (this.free ? likelyNext(this.free.chord, key, this.options.palette, 1)[0] : likelyNext(null, key, this.options.palette, 1)[0]) : null;
    const groups: { chord: HarmonyChord; pitches: number[] }[] = [];
    const pitchesIn = (from: number, to: number) => melody.filter((n) => n.startTime >= from - 0.02 && n.startTime < to - 0.02).map((n) => n.pitch);
    for (const g of this.freeGroups.slice(-3)) {
      const pitches = pitchesIn(g.since, g.until);
      if (pitches.length) groups.push({ chord: g.chord, pitches });
    }
    if (this.free) groups.push({ chord: this.free.chord, pitches: pitchesIn(this.free.since, Infinity) });
    return {
      key,
      keyFound: found,
      current,
      next: after ? { chord: after, symbol: chordSymbol(after, key) } : null,
      rightHeld,
      leftHeld,
      bar: -1,
      beat: 0,
      abc: freeAbc(groups, key, this.options.split, this.options.rootPosition),
    };
  }
}

/**
 * Free mode's score: each chord a bar of its own, the melody heard over it in quarters (no rhythm), the chord
 * held under it. Written as 4/4 bars of as many quarters as notes (at least one).
 */
function freeAbc(groups: FreeGroup[], key: Key, split: number, rootPosition: boolean): string {
  if (groups.length === 0) return '';
  const treble: GridNote[] = [];
  const bass: GridNote[] = [];
  const chords: { start: number; symbol: string }[] = [];
  let step = 0;
  let previous: number[] | null = null;
  const lengths = groups.map((g) => Math.max(1, Math.min(8, g.pitches.length)));
  const longest = Math.max(...lengths);
  // One bar length for all (whole bars of quarters).
  const beats = Math.max(2, Math.min(8, longest));
  const barSteps = beats * STEPS_PER_BEAT;
  groups.forEach((g) => {
    const pitches = g.pitches.slice(-beats);
    pitches.forEach((p, i) => treble.push({ pitch: p, start: step + i * STEPS_PER_BEAT, length: STEPS_PER_BEAT, velocity: 90 }));
    const ranges = handRanges('left', null);
    const top = Math.min(ranges.chord[1], split - 1);
    const voicing = voiceLead(g.chord, Math.min(ranges.chord[0], top - 9), top, previous, rootPosition);
    previous = voicing;
    for (const p of voicing) bass.push({ pitch: p, start: step, length: barSteps, velocity: 70 });
    chords.push({ start: step, symbol: chordSymbol(g.chord, key) });
    step += barSteps;
  });
  return scoreToAbc({ meter: { beats }, key, bars: groups.length, treble, bass, chords, barsPerLine: groups.length });
}
