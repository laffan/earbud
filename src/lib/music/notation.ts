/**
 * Notes on the step grid as ABC notation (https://abcnotation.com/wiki/abc:standard:v2.1) for a grand staff:
 * the right hand on a treble staff, the left hand on a bass staff, chord symbols above the treble. abcjs renders it.
 *
 * Notes are spelled for the key (chromatic notes as ♯4, ♭7 and so on, the raised 6th and 7th in minor), with
 * accidentals written where the key signature and the bar so far do not already give them. Each note is split
 * into tied values a reader expects: nothing but whole beats crosses a beat, a half note only from beat 1 or 3 in
 * 4/4, and notes are tied over bar lines. Notes within a beat are beamed together.
 */
import { STEPS_PER_BEAT, type GridNote, type Meter } from './quantize';
import type { Key } from './key';

const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const NATURAL_PC = [0, 2, 4, 5, 7, 9, 11];
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];
/** Tonics as usually written (as key.ts names them), ASCII. */
const MAJOR_TONICS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR_TONICS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
/** Chromatic notes: semitones above the tonic → [scale degree, alteration from the scale's note]. */
const MAJOR_CHROMATIC: Record<number, [number, number]> = { 1: [0, 1], 3: [2, -1], 6: [3, 1], 8: [4, 1], 10: [6, -1] };
const MINOR_CHROMATIC: Record<number, [number, number]> = { 1: [1, -1], 4: [2, 1], 6: [3, 1], 9: [5, 1], 11: [6, 1] };

export interface Spelled {
  /** 0–6: C D E F G A B. */
  letter: number;
  /** −2 … 2 semitones. */
  alter: number;
  /** Scientific octave of the written letter (C4 = middle C). */
  octave: number;
}

/** The key's scale as written: letter and alteration per degree. */
function scaleOf(key: Key): { letter: number; alter: number; pc: number }[] {
  const tonicName = (key.mode === 'major' ? MAJOR_TONICS : MINOR_TONICS)[key.tonic];
  const first = LETTERS.indexOf(tonicName[0]);
  const steps = key.mode === 'major' ? MAJOR : MINOR;
  return steps.map((s, i) => {
    const letter = (first + i) % 7;
    const pc = (key.tonic + s) % 12;
    const alter = ((pc - NATURAL_PC[letter] + 18) % 12) - 6;
    return { letter, alter, pc };
  });
}

/** Alteration of each letter in the key signature. */
export function signature(key: Key): number[] {
  const out = new Array<number>(7).fill(0);
  for (const d of scaleOf(key)) out[d.letter] = d.alter;
  return out;
}

export function spell(pitch: number, key: Key): Spelled {
  const scale = scaleOf(key);
  const pc = ((pitch % 12) + 12) % 12;
  let letter: number;
  let alter: number;
  const degree = scale.findIndex((d) => d.pc === pc);
  if (degree >= 0) {
    ({ letter, alter } = scale[degree]);
  } else {
    const rel = (pc - key.tonic + 12) % 12;
    const [deg, delta] = (key.mode === 'major' ? MAJOR_CHROMATIC : MINOR_CHROMATIC)[rel] ?? [0, 0];
    letter = scale[deg].letter;
    alter = scale[deg].alter + delta;
  }
  const natural = pitch - alter;
  return { letter, alter, octave: Math.floor(natural / 12) - 1 };
}

/** ABC key field, e.g. `Eb` or `F#m`. */
export function abcKey(key: Key): string {
  return key.mode === 'major' ? MAJOR_TONICS[key.tonic] : `${MINOR_TONICS[key.tonic]}m`;
}

function abcLetter(s: Spelled): string {
  const l = LETTERS[s.letter];
  if (s.octave >= 5) return l.toLowerCase() + "'".repeat(s.octave - 5);
  return l + ','.repeat(Math.max(0, 4 - s.octave));
}

const ACCIDENTAL: Record<number, string> = { [-2]: '__', [-1]: '_', 0: '=', 1: '^', 2: '^^' };

/**
 * Split [pos, pos + length) inside one bar into note values a reader expects (in steps). Values: whole (16),
 * dotted half (12), half (8), dotted quarter (6), quarter (4), dotted eighth (3), eighth (2), sixteenth (1).
 */
export function splitValues(pos: number, length: number, meter: Meter): number[] {
  const beat = STEPS_PER_BEAT;
  const bar = meter.beats * beat;
  const out: number[] = [];
  let p = pos;
  let left = length;
  while (left > 0) {
    let pick = 1;
    for (const d of [16, 12, 8, 6, 4, 3, 2, 1]) {
      if (d > left || p + d > bar) continue;
      const onBeat = p % beat === 0;
      let ok: boolean;
      if (d === 16) ok = p === 0 && bar === 16;
      else if (d === 12) ok = p === 0 && bar >= 12;
      else if (d === 8) ok = meter.beats === 4 ? p === 0 || p === 8 : meter.beats === 3 ? p === 0 || p === 4 : p === 0;
      else if (d === 6) ok = onBeat && (meter.beats === 4 ? p === 0 || p === 8 : true);
      else if (d === 4 || d === 3) ok = onBeat;
      else if (d === 2) ok = p % 2 === 0;
      else ok = true;
      if (ok) {
        pick = d;
        break;
      }
    }
    out.push(pick);
    p += pick;
    left -= pick;
  }
  return out;
}

interface VoiceEvent {
  start: number;
  length: number;
  pitches: number[];
  velocity: number;
}

/** Notes as chord events with no overlap: equal starts join a chord, a later start cuts what still sounds. */
export function voiceEvents(notes: GridNote[]): VoiceEvent[] {
  const byStart = new Map<number, GridNote[]>();
  for (const n of notes) {
    if (n.length <= 0) continue;
    if (!byStart.has(n.start)) byStart.set(n.start, []);
    byStart.get(n.start)!.push(n);
  }
  const starts = [...byStart.keys()].sort((a, b) => a - b);
  const events: VoiceEvent[] = starts.map((s) => {
    const group = byStart.get(s)!;
    return {
      start: s,
      length: Math.max(...group.map((n) => n.length)),
      pitches: [...new Set(group.map((n) => n.pitch))].sort((a, b) => a - b),
      velocity: Math.max(...group.map((n) => n.velocity)),
    };
  });
  for (let i = 0; i < events.length - 1; i++) {
    events[i].length = Math.min(events[i].length, events[i + 1].start - events[i].start);
  }
  return events;
}

export interface ScoreInput {
  meter: Meter;
  key: Key;
  bars: number;
  /** The right hand's notes (treble staff) and the left hand's (bass staff), on the step grid. */
  treble: GridNote[];
  bass: GridNote[];
  /** Chord symbols above the treble staff, at steps. */
  chords?: { start: number; symbol: string }[];
  bpm?: number;
  title?: string;
  /** Bars per system (line). */
  barsPerLine?: number;
  /** The first bar to write (for a window of a longer piece; steps stay absolute). */
  fromBar?: number;
}

/** Chord symbols as ABC wants them: ASCII accidentals, quotes removed. */
export function abcChordSymbol(symbol: string): string {
  return symbol.replace(/♭/g, 'b').replace(/♯/g, '#').replace(/"/g, '');
}

function writeVoice(events: VoiceEvent[], input: ScoreInput, chords: Map<number, string>, fromBar: number): string[] {
  const { meter, key } = input;
  const barSteps = meter.beats * STEPS_PER_BEAT;
  const sig = signature(key);
  const bars: string[] = [];
  for (let bar = fromBar; bar < fromBar + input.bars; bar++) {
    const barStart = bar * barSteps;
    const barEnd = barStart + barSteps;
    // Pieces of the bar: notes (cut at the bar's edges) and the rests between them, cut at chord symbols.
    const pieces: { start: number; length: number; event: VoiceEvent | null; tiedIn: boolean; tiedOut: boolean }[] = [];
    let cursor = barStart;
    const inBar = events.filter((e) => e.start < barEnd && e.start + e.length > barStart);
    for (const e of inBar) {
      const s = Math.max(barStart, e.start);
      if (s > cursor) pieces.push({ start: cursor, length: s - cursor, event: null, tiedIn: false, tiedOut: false });
      const end = Math.min(barEnd, e.start + e.length);
      pieces.push({ start: s, length: end - s, event: e, tiedIn: e.start < barStart, tiedOut: e.start + e.length > barEnd });
      cursor = end;
    }
    if (cursor < barEnd) pieces.push({ start: cursor, length: barEnd - cursor, event: null, tiedIn: false, tiedOut: false });
    // Cut at chord symbols so each symbol starts a piece.
    const cut: typeof pieces = [];
    for (const piece of pieces) {
      const marks = [...chords.keys()].filter((c) => c > piece.start && c < piece.start + piece.length).sort((a, b) => a - b);
      let s = piece.start;
      for (const m of [...marks, piece.start + piece.length]) {
        const last = m === piece.start + piece.length;
        cut.push({
          start: s,
          length: m - s,
          event: piece.event,
          tiedIn: s === piece.start ? piece.tiedIn : !!piece.event,
          tiedOut: last ? piece.tiedOut : !!piece.event,
        });
        s = m;
      }
    }
    const state = new Map<string, number>();
    let text = '';
    let lastBeat = -1;
    for (const piece of cut) {
      const values = splitValues(piece.start - barStart, piece.length, meter);
      let p = piece.start;
      values.forEach((d, i) => {
        const beat = Math.floor((p - barStart) / STEPS_PER_BEAT);
        // A space at each new beat ends the beam.
        if (text && beat !== lastBeat) text += ' ';
        lastBeat = beat;
        const symbol = i === 0 ? chords.get(p) : undefined;
        if (symbol) text += `"${abcChordSymbol(symbol)}"`;
        const dur = d === 1 ? '' : String(d);
        if (!piece.event) {
          text += `z${dur}`;
        } else {
          const continuation = i > 0 || piece.tiedIn;
          const notes = piece.event.pitches.map((pitch) => {
            const s = spell(pitch, key);
            const id = `${s.letter}:${s.octave}`;
            const current = state.has(id) ? state.get(id)! : sig[s.letter];
            // A note tied over the bar line takes no accidental, and leaves the bar's later notes needing one.
            let acc = '';
            if (!continuation && current !== s.alter) {
              acc = ACCIDENTAL[s.alter];
              state.set(id, s.alter);
            }
            return acc + abcLetter(s);
          });
          const tie = i < values.length - 1 || piece.tiedOut ? '-' : '';
          text += (notes.length > 1 ? `[${notes.join('')}]` : notes[0]) + dur + tie;
        }
        p += d;
      });
    }
    bars.push(text);
  }
  return bars;
}

/** ABC text of a two-staff score. */
export function scoreToAbc(input: ScoreInput): string {
  const { meter } = input;
  const fromBar = input.fromBar ?? 0;
  const chords = new Map<number, string>();
  for (const c of input.chords ?? []) chords.set(c.start, c.symbol);
  const treble = writeVoice(voiceEvents(input.treble), input, chords, fromBar);
  const bass = writeVoice(voiceEvents(input.bass), input, new Map(), fromBar);
  const perLine = Math.max(1, input.barsPerLine ?? 4);
  const lines: string[] = [
    'X:1',
    ...(input.title ? [`T:${input.title.replace(/[\r\n]/g, ' ')}`] : []),
    `M:${meter.beats}/4`,
    'L:1/16',
    ...(input.bpm ? [`Q:1/4=${Math.round(input.bpm)}`] : []),
    '%%score {RH | LH}',
    'V:RH clef=treble',
    'V:LH clef=bass',
    `K:${abcKey(input.key)}`,
  ];
  for (let b = 0; b < treble.length; b += perLine) {
    const end = Math.min(treble.length, b + perLine);
    const last = end === treble.length;
    lines.push(`[V:RH] ${treble.slice(b, end).join(' | ')} ${last ? '|]' : '|'}`);
    lines.push(`[V:LH] ${bass.slice(b, end).join(' | ')} ${last ? '|]' : '|'}`);
  }
  return lines.join('\n') + '\n';
}
