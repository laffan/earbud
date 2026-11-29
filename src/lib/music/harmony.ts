/**
 * Harmonising a melody: which chord fits each stretch of it, in a key.
 *
 * Candidates are the chords of a palette in the key (diatonic triads by default). Each is scored against the
 * melody notes of a segment: chord tones fit, tensions (9ths, 6ths) are tolerated, notes a semitone above a
 * chord tone and the 4th over a major chord clash; a note's weight is how long it sounds in the segment, more on
 * the segment's downbeat and less for short notes between beats (passing tones). Moves between chords are scored
 * by function (tonic → subdominant → dominant → tonic), root motion by a falling fifth, and secondary dominants
 * that resolve. `harmonize` picks the best sequence over a whole melody (Viterbi); `suggestChord` the best chord
 * for the segment being played now, given the one before (Left hand mode).
 */
import { chordTones, formatChord } from './chords';
import { noteNamesFor, romanNumeral, type Key } from './key';

/** A chord in a key: a root (pitch class), a quality (tonal's name, as in chords.ts) and its numeral. */
export interface HarmonyChord {
  root: number;
  quality: string;
  /** Pitch class of the bass (the root unless a slash chord). */
  bass: number;
  /** Roman numeral in the key, e.g. `V7` or `V7/V`. */
  numeral: string;
  /** Function in the key. */
  role: 'T' | 'S' | 'D' | 'X';
  /** For a secondary dominant: the root it resolves to. */
  resolvesTo?: number;
}

export type Palette = 'simple' | 'diatonic' | 'sevenths' | 'colour';

export const PALETTES: { id: Palette; label: string; description: string }[] = [
  { id: 'simple', label: 'Three chords', description: 'I, IV and V (i, iv and V in minor)' },
  { id: 'diatonic', label: 'Diatonic', description: 'The triads of the key' },
  { id: 'sevenths', label: 'Sevenths', description: 'The seventh chords of the key' },
  { id: 'colour', label: 'Colour', description: 'Diatonic, plus secondary dominants, iv and ♭VII' },
];

/** A melody note in beats (any unit works as long as segments use the same one). */
export interface MelodyNote {
  pitch: number;
  start: number;
  end: number;
}

export interface Segment {
  start: number;
  end: number;
  /** The segment starts a bar (a chord change is more natural there than inside a bar). */
  barStart?: boolean;
}

interface Template {
  /** Semitones above the tonic. */
  degree: number;
  quality: string;
  role: HarmonyChord['role'];
  /** Preference, added to the score. */
  prior: number;
  /** Secondary dominant: semitones above the tonic of the chord it resolves to. */
  target?: number;
}

const MAJOR: Record<Palette, Template[]> = {
  simple: [
    { degree: 0, quality: 'M', role: 'T', prior: 0.4 },
    { degree: 5, quality: 'M', role: 'S', prior: 0.25 },
    { degree: 7, quality: 'M', role: 'D', prior: 0.25 },
  ],
  diatonic: [
    { degree: 0, quality: 'M', role: 'T', prior: 0.4 },
    { degree: 2, quality: 'm', role: 'S', prior: 0.05 },
    { degree: 4, quality: 'm', role: 'T', prior: -0.15 },
    { degree: 5, quality: 'M', role: 'S', prior: 0.25 },
    { degree: 7, quality: 'M', role: 'D', prior: 0.25 },
    { degree: 9, quality: 'm', role: 'T', prior: 0.1 },
    { degree: 11, quality: 'dim', role: 'D', prior: -1.2 },
  ],
  sevenths: [
    { degree: 0, quality: 'maj7', role: 'T', prior: 0.35 },
    { degree: 2, quality: 'm7', role: 'S', prior: 0.1 },
    { degree: 4, quality: 'm7', role: 'T', prior: -0.15 },
    { degree: 5, quality: 'maj7', role: 'S', prior: 0.2 },
    { degree: 7, quality: '7', role: 'D', prior: 0.3 },
    { degree: 9, quality: 'm7', role: 'T', prior: 0.1 },
    { degree: 11, quality: 'm7b5', role: 'D', prior: -1 },
  ],
  colour: [],
};
MAJOR.colour = [
  ...MAJOR.diatonic,
  { degree: 2, quality: '7', role: 'X', prior: -0.3, target: 7 }, // V/V
  { degree: 4, quality: '7', role: 'X', prior: -0.35, target: 9 }, // V/vi
  { degree: 9, quality: '7', role: 'X', prior: -0.4, target: 2 }, // V/ii
  { degree: 0, quality: '7', role: 'X', prior: -0.45, target: 5 }, // V/IV
  { degree: 5, quality: 'm', role: 'S', prior: -0.3 }, // iv, borrowed
  { degree: 10, quality: 'M', role: 'S', prior: -0.3 }, // ♭VII
  { degree: 7, quality: 'sus4', role: 'D', prior: -0.3 },
];

const MINOR: Record<Palette, Template[]> = {
  simple: [
    { degree: 0, quality: 'm', role: 'T', prior: 0.4 },
    { degree: 5, quality: 'm', role: 'S', prior: 0.25 },
    { degree: 7, quality: 'M', role: 'D', prior: 0.25 },
  ],
  diatonic: [
    { degree: 0, quality: 'm', role: 'T', prior: 0.4 },
    { degree: 2, quality: 'dim', role: 'S', prior: -0.9 },
    { degree: 3, quality: 'M', role: 'T', prior: 0.05 },
    { degree: 5, quality: 'm', role: 'S', prior: 0.25 },
    { degree: 7, quality: 'M', role: 'D', prior: 0.25 },
    { degree: 8, quality: 'M', role: 'S', prior: 0.1 },
    { degree: 10, quality: 'M', role: 'D', prior: 0 },
  ],
  sevenths: [
    { degree: 0, quality: 'm7', role: 'T', prior: 0.35 },
    { degree: 2, quality: 'm7b5', role: 'S', prior: -0.1 },
    { degree: 3, quality: 'maj7', role: 'T', prior: 0.05 },
    { degree: 5, quality: 'm7', role: 'S', prior: 0.2 },
    { degree: 7, quality: '7', role: 'D', prior: 0.3 },
    { degree: 8, quality: 'maj7', role: 'S', prior: 0.1 },
    { degree: 10, quality: '7', role: 'D', prior: -0.05 },
  ],
  colour: [],
};
MINOR.colour = [
  ...MINOR.diatonic,
  { degree: 2, quality: '7', role: 'X', prior: -0.35, target: 7 }, // V/V
  { degree: 0, quality: '7', role: 'X', prior: -0.45, target: 5 }, // V/iv
  { degree: 5, quality: 'M', role: 'S', prior: -0.35 }, // IV (Dorian)
  { degree: 7, quality: 'm', role: 'D', prior: -0.2 }, // v
  { degree: 1, quality: 'M', role: 'S', prior: -0.4 }, // ♭II (Neapolitan)
];

/** The chords of a palette in a key. */
export function paletteChords(key: Key, palette: Palette = 'diatonic'): HarmonyChord[] {
  const templates = (key.mode === 'major' ? MAJOR : MINOR)[palette];
  return templates.map((t) => chordFromTemplate(key, t));
}

function chordFromTemplate(key: Key, t: Template): HarmonyChord {
  const root = (key.tonic + t.degree) % 12;
  const chord: HarmonyChord = { root, quality: t.quality, bass: root, numeral: '', role: t.role };
  if (t.target !== undefined) {
    chord.resolvesTo = (key.tonic + t.target) % 12;
    const targetQuality = templatesFor(key).find((x) => x.degree === t.target)?.quality ?? 'M';
    chord.numeral = `V7/${romanNumeral({ root: chord.resolvesTo, quality: targetQuality }, key)}`;
  } else {
    chord.numeral = romanNumeral({ root, quality: t.quality }, key);
  }
  return chord;
}

function templatesFor(key: Key): Template[] {
  return (key.mode === 'major' ? MAJOR : MINOR).diatonic;
}

function priorOf(key: Key, chord: HarmonyChord, palette: Palette): number {
  const degree = (chord.root - key.tonic + 12) % 12;
  const t = (key.mode === 'major' ? MAJOR : MINOR)[palette].find((x) => x.degree === degree && x.quality === chord.quality);
  return t?.prior ?? -0.5;
}

/** Lead-sheet symbol of a chord, spelled for the key, e.g. `F♯m7`. */
export function chordSymbol(chord: Pick<HarmonyChord, 'root' | 'quality' | 'bass'>, key: Key | null): string {
  return formatChord(chord.root, chord.quality, chord.bass, noteNamesFor(key));
}

/** How well one pitch class fits a chord (−1 clash … 1 chord tone). */
export function toneFit(chord: Pick<HarmonyChord, 'root' | 'quality'>, pc: number): number {
  const tones = chordTones(chord);
  const rel = (pc - chord.root + 12) % 12;
  if (rel === 0) return 1;
  if (tones.includes(pc)) {
    // Root, third and fifth belong to the triad; a seventh, sixth or added ninth fits a little less.
    const third = rel === 3 || rel === 4;
    return third ? 1 : rel === 7 || rel === 6 || rel === 8 ? 0.95 : 0.8;
  }
  // A semitone above a chord tone (a minor ninth against it) clashes.
  if (tones.some((t) => (pc - t + 12) % 12 === 1)) return -1;
  const major = tones.includes((chord.root + 4) % 12);
  if (rel === 5 && major) return -0.9; // the 4th over a major third
  if (rel === 2 || rel === 9) return -0.25; // 9th, 6th: tensions
  if (rel === 5) return -0.4;
  return -0.6;
}

export interface FitOptions {
  /** Length of a beat in the melody's units (1 when times are in beats). */
  beat?: number;
  /**
   * Weight notes by where they fall (the segment's downbeat, other beats, passing notes between them). Off: by
   * how long they sound only (for a melody with no beat).
   */
  metric?: boolean;
}

/** Melody fit of a chord over a segment: Σ weight × toneFit. */
export function segmentFit(chord: Pick<HarmonyChord, 'root' | 'quality'>, notes: MelodyNote[], segment: Segment, options: FitOptions = {}): number {
  const beat = options.beat ?? 1;
  let score = 0;
  for (const n of notes) {
    const from = Math.max(n.start, segment.start);
    const to = Math.min(n.end, segment.end);
    if (to <= from) continue;
    let weight = (to - from) / beat;
    const fit = toneFit(chord, ((n.pitch % 12) + 12) % 12);
    if (options.metric === false) {
      score += weight * fit;
      continue;
    }
    if (n.start < segment.start - 1e-6) weight *= 0.5; // held over from before
    else if (Math.abs(n.start - segment.start) < 1e-6) weight *= 1.6; // on the segment's downbeat
    else if (Math.abs(((n.start - segment.start) / beat) % 1) < 1e-6) weight *= 1.15; // on a beat
    // A short note off the beat is a passing tone: its clash counts less.
    const onBeat = Math.abs(((n.start - segment.start) / beat) % 1) < 1e-6;
    const short = n.end - n.start <= beat / 2 + 1e-6;
    score += weight * (fit < 0 && short && !onBeat ? fit * 0.35 : fit);
  }
  return score;
}

const FUNCTION_MOVE: Record<string, number> = {
  TT: 0,
  TS: 0.3,
  TD: 0.2,
  ST: 0.1,
  SS: 0,
  SD: 0.4,
  DT: 0.5,
  DS: -0.6,
  DD: 0,
};

/** Starting on the tonic chord. */
function startScore(key: Key, chord: HarmonyChord): number {
  return chord.root === key.tonic && chord.role === 'T' ? 0.6 : chord.resolvesTo !== undefined ? -0.5 : 0;
}

/**
 * How good a move from one chord to the next is (0 with nothing before). Keeping the chord is favoured, more so
 * inside a bar than at a bar line.
 */
export function transitionScore(prev: HarmonyChord | null, next: HarmonyChord, barStart = true): number {
  if (!prev) return 0;
  if (prev.root === next.root && prev.quality === next.quality) return barStart ? 0.15 : 0.45;
  let score = 0;
  if (prev.resolvesTo !== undefined) score += next.root === prev.resolvesTo ? 0.9 : -1;
  const a = prev.role === 'X' ? 'D' : prev.role;
  const b = next.role === 'X' ? 'S' : next.role;
  score += FUNCTION_MOVE[a + b] ?? 0;
  const motion = (next.root - prev.root + 12) % 12;
  if (motion === 5) score += 0.3; // root falls a fifth
  else if (motion === 7) score += 0.05;
  else if (motion === 2 || motion === 10) score += 0.05;
  return score;
}

export interface HarmonizeOptions {
  palette?: Palette;
  beat?: number;
  /** How much the moves between chords count against the melody fit. */
  transitionWeight?: number;
  /** End on the tonic (the last segment). */
  cadence?: boolean;
}

/** The best chord for each segment over the whole melody. */
export function harmonize(notes: MelodyNote[], segments: Segment[], key: Key, options: HarmonizeOptions = {}): HarmonyChord[] {
  const palette = options.palette ?? 'diatonic';
  const lambda = options.transitionWeight ?? 1.2;
  const chords = paletteChords(key, palette);
  if (segments.length === 0) return [];
  const n = chords.length;
  const local = segments.map((seg, i) =>
    chords.map((c) => {
      let s = segmentFit(c, notes, seg, options) + priorOf(key, c, palette) * 0.6;
      if (options.cadence !== false && i === segments.length - 1) {
        // A phrase ends on the tonic (an authentic cadence) or on the dominant (a half cadence).
        if (c.role === 'T' && c.root === key.tonic) s += 0.8;
        else if (c.role === 'D' && c.root === (key.tonic + 7) % 12) s += 0.4;
        if (c.resolvesTo !== undefined) s -= 1.5; // cannot end on a chord that must resolve
      }
      return s;
    }),
  );
  const best: number[][] = [local[0].map((s, j) => s + lambda * startScore(key, chords[j]))];
  const back: number[][] = [new Array(n).fill(-1)];
  for (let i = 1; i < segments.length; i++) {
    const row: number[] = [];
    const from: number[] = [];
    for (let j = 0; j < n; j++) {
      let top = -Infinity;
      let arg = 0;
      for (let k = 0; k < n; k++) {
        const s = best[i - 1][k] + lambda * transitionScore(chords[k], chords[j], segments[i].barStart ?? true);
        if (s > top) {
          top = s;
          arg = k;
        }
      }
      row.push(top + local[i][j]);
      from.push(arg);
    }
    best.push(row);
    back.push(from);
  }
  let j = best[best.length - 1].indexOf(Math.max(...best[best.length - 1]));
  const out: HarmonyChord[] = new Array(segments.length);
  for (let i = segments.length - 1; i >= 0; i--) {
    out[i] = chords[j];
    j = back[i][j];
  }
  return out;
}

export interface Suggestion {
  chord: HarmonyChord;
  score: number;
  /** The runner-up, for "or …". */
  alternative: HarmonyChord | null;
}

/**
 * The chord to play for a segment being heard now, from the melody so far in it and the chord before. With no
 * melody yet, the likeliest move from the chord before (or the tonic).
 */
export function suggestChord(notes: MelodyNote[], segment: Segment, prev: HarmonyChord | null, key: Key, options: HarmonizeOptions = {}): Suggestion {
  const palette = options.palette ?? 'diatonic';
  const lambda = options.transitionWeight ?? 1.2;
  const ranked = paletteChords(key, palette)
    .map((c) => ({
      chord: c,
      score:
        segmentFit(c, notes, segment, options) +
        priorOf(key, c, palette) * 0.6 +
        lambda * (prev ? transitionScore(prev, c, segment.barStart ?? true) : startScore(key, c)),
    }))
    .sort((a, b) => b.score - a.score);
  return { chord: ranked[0].chord, score: ranked[0].score, alternative: ranked[1]?.chord ?? null };
}

/** The likeliest next chords after `prev` with no melody heard yet. */
export function likelyNext(prev: HarmonyChord | null, key: Key, palette: Palette = 'diatonic', count = 2): HarmonyChord[] {
  return paletteChords(key, palette)
    .filter((c) => !prev || c.root !== prev.root || c.quality !== prev.quality)
    .map((c) => ({ c, s: priorOf(key, c, palette) * 0.6 + (prev ? transitionScore(prev, c) : startScore(key, c)) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, count)
    .map((x) => x.c);
}

/** Major and minor triads on every root: the candidates before the key is known. */
export function keylessChords(): HarmonyChord[] {
  const out: HarmonyChord[] = [];
  for (let root = 0; root < 12; root++) {
    for (const quality of ['M', 'm']) out.push({ root, quality, bass: root, numeral: '', role: 'T' });
  }
  return out;
}

/**
 * The chord for a segment when the key is not known yet: the best fit to the melody among all major and minor
 * triads, keeping the chord before when it fits about as well (major slightly preferred, and a root falling a fifth).
 */
export function suggestKeyless(notes: MelodyNote[], segment: Segment, prev: HarmonyChord | null, options: FitOptions = {}): Suggestion {
  const ranked = keylessChords()
    .map((c) => {
      let score = segmentFit(c, notes, segment, options) + (c.quality === 'M' ? 0.1 : 0);
      if (prev && prev.root === c.root && prev.quality === c.quality) score += segment.barStart === false ? 0.45 : 0.15;
      else if (prev && (c.root - prev.root + 12) % 12 === 5) score += 0.1;
      return { chord: c, score };
    })
    .sort((a, b) => b.score - a.score);
  return { chord: ranked[0].chord, score: ranked[0].score, alternative: ranked[1]?.chord ?? null };
}

/** Pitch classes of a chord, root first. */
export function harmonyTones(chord: Pick<HarmonyChord, 'root' | 'quality'>): number[] {
  return chordTones(chord);
}
