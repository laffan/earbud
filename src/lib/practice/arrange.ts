/**
 * Accompaniment mode's pipeline, from a transcription to a score: the melody line of the hand that played it,
 * quantised to the beat grid; its key; a chord per segment of the harmonic rhythm; the accompaniment in a style
 * for the other hand; and ABC for a grand staff with the chord symbols.
 */
import type { PianoNote } from '../transcription/types';
import { accompany, chordSegments, type AccompanimentStyle, type ChordSpan } from '../music/accompany';
import { chordSymbol, harmonize, type Palette } from '../music/harmony';
import { detectKey, type Key } from '../music/key';
import { scoreToAbc } from '../music/notation';
import { extractMelody, gridToNotes, quantizeMelody, refineDownbeat, STEPS_PER_BEAT, type GridNote, type Meter } from '../music/quantize';

export type MelodyHand = 'right' | 'left';

export interface ArrangeOptions {
  bpm: number;
  /** Seconds of the recording where bar 1 beat 1 falls (moved by up to half a beat to fit the notes). */
  downbeat: number;
  meter: Meter;
  /** Rhythm grid in steps (16ths): 2 = eighths, 1 = sixteenths. */
  grid: 1 | 2;
  /** The hand that played the melody; the other hand accompanies. */
  hand: MelodyHand;
  style: AccompanimentStyle;
  palette: Palette;
  /** Chords per bar. */
  perBar: 1 | 2;
  /** The key, or null to find it from the melody. */
  key: Key | null;
}

export interface Arrangement {
  key: Key;
  /** The key was found from the melody (not chosen). */
  keyFound: boolean;
  bars: number;
  melody: GridNote[];
  accompaniment: GridNote[];
  spans: ChordSpan[];
  /** Hand positions of the accompaniment, per chord span. */
  shapes: { start: number; length: number; pitches: number[] }[];
}

const C_MAJOR: Key = { tonic: 0, mode: 'major' };

export function arrange(notes: PianoNote[], options: ArrangeOptions): Arrangement {
  const line = extractMelody(notes, { voice: options.hand === 'right' ? 'top' : 'bottom' });
  const downbeat = refineDownbeat(line, options.bpm, options.downbeat);
  const { notes: melody, bars } = quantizeMelody(line, { bpm: options.bpm, downbeat, meter: options.meter, grid: options.grid });
  const found = options.key ? null : detectKey(line);
  const key = options.key ?? (found ? { tonic: found.tonic, mode: found.mode } : C_MAJOR);
  const barSteps = options.meter.beats * STEPS_PER_BEAT;
  const segments = chordSegments(bars, options.meter, options.perBar);
  const chords = harmonize(
    melody.map((n) => ({ pitch: n.pitch, start: n.start, end: n.start + n.length })),
    segments.map((s) => ({ start: s.start, end: s.start + s.length, barStart: s.start % barSteps === 0 })),
    key,
    { palette: options.palette, beat: STEPS_PER_BEAT },
  );
  const spans: ChordSpan[] = segments.map((s, i) => ({ start: s.start, length: s.length, chord: chords[i] }));
  const pitches = melody.map((n) => n.pitch);
  const melodyRange: [number, number] | null = pitches.length ? [Math.min(...pitches), Math.max(...pitches)] : null;
  const { notes: accompaniment, shapes } = accompany(spans, {
    meter: options.meter,
    style: options.style,
    hand: options.hand === 'right' ? 'left' : 'right',
    bars,
    melodyRange,
  });
  return { key, keyFound: !options.key && !!found, bars, melody, accompaniment, spans, shapes };
}

/** The chord symbols where the chord changes (a repeated chord is not written again, except at a new line). */
export function chordMarks(a: Arrangement): { start: number; symbol: string }[] {
  const out: { start: number; symbol: string }[] = [];
  let last = '';
  for (const span of a.spans) {
    const symbol = chordSymbol(span.chord, a.key);
    if (symbol !== last) out.push({ start: span.start, symbol });
    last = symbol;
  }
  return out;
}

export function arrangementAbc(a: Arrangement, options: { meter: Meter; bpm: number; hand: MelodyHand; barsPerLine: number; title?: string }): string {
  const right = options.hand === 'right';
  return scoreToAbc({
    meter: options.meter,
    key: a.key,
    bars: a.bars,
    bpm: options.bpm,
    treble: right ? a.melody : a.accompaniment,
    bass: right ? a.accompaniment : a.melody,
    chords: chordMarks(a),
    barsPerLine: options.barsPerLine,
    title: options.title,
  });
}

/** The arrangement as notes in seconds (bar 1 at 0), for playback and saving. */
export function arrangementNotes(a: Arrangement, bpm: number, parts: { melody: boolean; accompaniment: boolean }): PianoNote[] {
  return [...(parts.melody ? gridToNotes(a.melody, bpm) : []), ...(parts.accompaniment ? gridToNotes(a.accompaniment, bpm) : [])].sort(
    (x, y) => x.startTime - y.startTime || x.pitch - y.pitch,
  );
}

/** "C – F – G – C" (the chords in order, repeats joined). */
export function progressionText(a: Arrangement): string {
  return chordMarks(a)
    .map((c) => c.symbol)
    .join(' – ');
}
