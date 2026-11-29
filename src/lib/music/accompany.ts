/**
 * Accompaniment in a style, from a chord per span of the step grid: block chords, open fifths, oom-pah (a waltz in
 * 3/4), broken chords (Alberti bass), arpeggios and pulsing eighths. The left hand plays below a right-hand melody;
 * the right hand plays above a left-hand melody. Chords are voiced close and voice-led (each chord the inversion
 * nearest the one before) inside the hand's range and clear of the melody.
 */
import { harmonyTones, type HarmonyChord } from './harmony';
import { STEPS_PER_BEAT, type GridNote, type Meter } from './quantize';

export type AccompanimentHand = 'left' | 'right';
export type AccompanimentStyle = 'block' | 'fifths' | 'oompah' | 'broken' | 'arpeggio' | 'pulse';

export const STYLES: { id: AccompanimentStyle; label: string; description: string; hands: AccompanimentHand[] }[] = [
  { id: 'block', label: 'Block chords', description: 'The chord, held', hands: ['left', 'right'] },
  { id: 'fifths', label: 'Open fifths', description: 'Root and fifth, held', hands: ['left'] },
  { id: 'oompah', label: 'Oom-pah', description: 'Bass, then chord (a waltz in 3/4)', hands: ['left', 'right'] },
  { id: 'broken', label: 'Broken chords', description: 'Alberti bass: low, high, middle, high', hands: ['left', 'right'] },
  { id: 'arpeggio', label: 'Arpeggio', description: 'Rolling eighths up and down the chord', hands: ['left', 'right'] },
  { id: 'pulse', label: 'Pulsing eighths', description: 'The chord on every eighth', hands: ['left', 'right'] },
];

export interface ChordSpan {
  /** Steps from the first downbeat. */
  start: number;
  length: number;
  chord: HarmonyChord;
}

export interface HandRanges {
  /** Lowest and highest pitch of the hand's chords. */
  chord: [number, number];
  /** Where its bass notes go. */
  bass: [number, number];
}

export interface AccompanyOptions {
  meter: Meter;
  style: AccompanimentStyle;
  /** The hand that accompanies. */
  hand: AccompanimentHand;
  bars: number;
  /** Lowest and highest melody pitch: the accompaniment stays clear of it. */
  melodyRange?: [number, number] | null;
  /** Chords in root position (else the inversion nearest the chord before). */
  rootPosition?: boolean;
}

export interface Accompaniment {
  notes: GridNote[];
  /** The hand's position over each chord span: every pitch it plays there (for fingering). */
  shapes: { start: number; length: number; pitches: number[] }[];
}

/** The hand's ranges, kept clear of the melody where possible. */
export function handRanges(hand: AccompanimentHand, melody: [number, number] | null | undefined): HandRanges {
  if (hand === 'left') {
    let top = 64;
    if (melody) top = Math.max(57, Math.min(top, melody[0] - 1));
    return { chord: [Math.min(47, top - 9), top], bass: [40, 51] };
  }
  let bottom = 57;
  if (melody) bottom = Math.min(67, Math.max(bottom, melody[1] + 2));
  return { chord: [bottom, Math.max(79, bottom + 12)], bass: [bottom, bottom + 11] };
}

/** Every close-position voicing of a chord's tones (each inversion, at each octave) inside [low, high]. */
export function closeVoicings(chord: Pick<HarmonyChord, 'root' | 'quality'>, low: number, high: number): number[][] {
  const tones = harmonyTones(chord);
  const out: number[][] = [];
  for (let inv = 0; inv < tones.length; inv++) {
    const order = [...tones.slice(inv), ...tones.slice(0, inv)];
    for (let octave = 1; octave <= 7; octave++) {
      const v: number[] = [];
      let prev = -Infinity;
      for (const pc of order) {
        let p = octave * 12 + pc;
        while (p <= prev) p += 12;
        v.push(p);
        prev = p;
      }
      if (v[0] >= low && v[v.length - 1] <= high) out.push(v);
    }
  }
  return out;
}

/**
 * The voicing nearest the previous one (or, with none, nearest the middle of the range, root position preferred).
 * `rootPosition` keeps the root at the bottom.
 */
export function voiceLead(chord: Pick<HarmonyChord, 'root' | 'quality'>, low: number, high: number, previous: number[] | null, rootPosition = false): number[] {
  const filter = (vs: number[][]) => (rootPosition ? vs.filter((v) => v[0] % 12 === chord.root) : vs);
  let options = filter(closeVoicings(chord, low, high));
  if (options.length === 0) options = filter(closeVoicings(chord, low - 6, high + 6));
  if (options.length === 0) return [low + ((chord.root - low + 120) % 12)];
  const centre = (low + high) / 2;
  const cost = (v: number[]) => {
    if (previous && previous.length) {
      // Each voice to the nearest voice of the previous chord.
      let c = 0;
      for (const p of v) c += Math.min(...previous.map((q) => Math.abs(p - q)));
      return c;
    }
    const mid = (v[0] + v[v.length - 1]) / 2;
    return Math.abs(mid - centre) + ((v[0] % 12) === chord.root ? 0 : 5);
  };
  return options.reduce((best, v) => (cost(v) < cost(best) ? v : best));
}

/** The chord's root in the bass range. */
export function bassNote(chord: Pick<HarmonyChord, 'bass'>, range: [number, number]): number {
  let p = range[0] + ((chord.bass - range[0] + 120) % 12);
  if (p > range[1]) p -= 12;
  return p;
}

function fifthAbove(chord: Pick<HarmonyChord, 'root' | 'quality'>): number {
  const tones = harmonyTones(chord);
  for (const t of tones) {
    const rel = (t - chord.root + 12) % 12;
    if (rel >= 6 && rel <= 8) return rel;
  }
  return 7;
}

type Slot =
  | { kind: 'chord' }
  | { kind: 'bass' }
  | { kind: 'bassFifth' }
  | { kind: 'fifths' }
  | { kind: 'tone'; index: number };

interface PatternEvent {
  at: number;
  length: number;
  slot: Slot;
}

const BEAT = STEPS_PER_BEAT;

function pattern(style: AccompanimentStyle, hand: AccompanimentHand, beats: number): PatternEvent[] {
  const bar = beats * BEAT;
  const eighths = (seq: number[]) => seq.slice(0, beats * 2).map((index, i) => ({ at: i * 2, length: 2, slot: { kind: 'tone', index } as Slot }));
  switch (style) {
    case 'block':
      return [{ at: 0, length: bar, slot: { kind: 'chord' } }];
    case 'fifths':
      return [{ at: 0, length: bar, slot: { kind: 'fifths' } }];
    case 'oompah': {
      const out: PatternEvent[] = [];
      for (let b = 0; b < beats; b++) {
        const strong = b === 0 || (beats === 4 && b === 2);
        if (strong) {
          // The right hand rests where the melody's bass is.
          if (hand === 'left') out.push({ at: b * BEAT, length: BEAT, slot: { kind: b === 0 ? 'bass' : 'bassFifth' } });
        } else out.push({ at: b * BEAT, length: BEAT, slot: { kind: 'chord' } });
      }
      return out;
    }
    case 'broken':
      return eighths([0, 2, 1, 2, 0, 2, 1, 2]);
    case 'arpeggio':
      return eighths(beats === 3 ? [0, 1, 2, 3, 2, 1] : [0, 1, 2, 3, 2, 1, 2, 1]);
    case 'pulse':
      return Array.from({ length: beats * 2 }, (_, i) => ({ at: i * 2, length: 2, slot: { kind: 'chord' } as Slot }));
  }
}

interface SpanVoicing {
  chord: number[];
  bass: number;
  bassFifth: number;
  fifths: number[];
  tones: number[];
}

/** The accompaniment's notes and the hand's shape over each chord span. */
export function accompany(spans: ChordSpan[], options: AccompanyOptions): Accompaniment {
  const { meter, style, hand } = options;
  const ranges = handRanges(hand, options.melodyRange);
  const barSteps = meter.beats * BEAT;
  const events = pattern(style, hand, meter.beats);
  const sorted = [...spans].sort((a, b) => a.start - b.start);

  // Voice each span once, leading from the previous one.
  const voicings: SpanVoicing[] = [];
  let previous: number[] | null = null;
  for (const span of sorted) {
    const chord = voiceLead(span.chord, ranges.chord[0], ranges.chord[1], previous, options.rootPosition);
    previous = chord;
    const bass = bassNote(span.chord, ranges.bass);
    const fifth = fifthAbove(span.chord);
    const bassFifth = bass + fifth <= ranges.bass[1] + 4 ? bass + fifth : bass + fifth - 12;
    const third = harmonyTones(span.chord).map((t) => (t - span.chord.root + 12) % 12).find((r) => r === 3 || r === 4) ?? 4;
    const tones =
      hand === 'left' && style === 'arpeggio'
        ? [bass, bass + fifth, bass + 12, bass + 12 + third]
        : style === 'arpeggio'
          ? [...chord.slice(0, 3), chord[0] + 12]
          : [chord[0], chord[Math.floor((chord.length - 1) / 2)], chord[chord.length - 1]];
    voicings.push({ chord, bass, bassFifth, fifths: [bass, bass + fifth], tones });
  }

  const notes: GridNote[] = [];
  const spanAt = (step: number) => sorted.findIndex((s) => step >= s.start && step < s.start + s.length);
  for (let bar = 0; bar < options.bars; bar++) {
    for (const e of events) {
      const from = bar * barSteps + e.at;
      const to = from + e.length;
      // The event, cut where the chord changes; each piece is struck with its own chord.
      let s = from;
      while (s < to) {
        const index = spanAt(s);
        if (index < 0) {
          s++;
          continue;
        }
        const span = sorted[index];
        const end = Math.min(to, span.start + span.length);
        const v = voicings[index];
        const velocity = e.slot.kind === 'bass' || e.slot.kind === 'bassFifth' ? 78 : 62;
        let pitches: number[];
        switch (e.slot.kind) {
          case 'chord':
            pitches = v.chord;
            break;
          case 'bass':
            pitches = [v.bass];
            break;
          case 'bassFifth':
            // A new chord on the half bar takes its root; the same chord alternates to its fifth.
            pitches = [span.start === s && s !== bar * barSteps ? v.bass : v.bassFifth];
            break;
          case 'fifths':
            pitches = v.fifths;
            break;
          case 'tone':
            pitches = [v.tones[Math.min(e.slot.index, v.tones.length - 1)]];
            break;
        }
        for (const pitch of pitches) notes.push({ pitch, start: s, length: end - s, velocity });
        s = end;
      }
    }
  }
  const shapes = sorted.map((span, i) => {
    const inSpan = notes.filter((n) => n.start >= span.start && n.start < span.start + span.length).map((n) => n.pitch);
    const pitches = [...new Set(inSpan.length ? inSpan : voicings[i].chord)].sort((a, b) => a - b);
    return { start: span.start, length: span.length, pitches };
  });
  return { notes, shapes };
}

/** Chord spans of a harmonic rhythm: `perBar` chords per bar over `bars` bars. */
export function chordSegments(bars: number, meter: Meter, perBar: number): { start: number; length: number }[] {
  const barSteps = meter.beats * BEAT;
  const n = meter.beats % perBar === 0 ? perBar : 1;
  const length = barSteps / n;
  return Array.from({ length: bars * n }, (_, i) => ({ start: i * length, length }));
}
