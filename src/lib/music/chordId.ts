/**
 * Naming the chord that sounds now, from its keys: the chord whose tones are exactly the pitch classes played (a
 * seventh or ninth chord may leave out its fifth), its inversion from the lowest key, the other names the same
 * keys have (C6 is also Am7/C), and the chords the keys could be part of with one or two more notes (C E G could
 * become C7, Cmaj7, C6, Am7…). Two keys are an interval (or a power chord: a root and its fifth).
 */
import { CHORD_QUALITIES, chordTones, formatChord } from './chords';
import { noteNamesFor, qualityInWords, romanNumeral, type Key } from './key';
import { pitchClass } from './notes';

export interface ChordName {
  root: number;
  quality: string;
  /** Pitch class of the lowest key. */
  bass: number;
  /** The chord's pitch classes. */
  tones: number[];
  /** Its tones that are not played. */
  missing: number[];
  /** Played without its fifth (a seventh or ninth chord). */
  omitsFifth: boolean;
}

export interface ChordReading {
  /** The keys, ascending. */
  pitches: number[];
  /** Distinct pitch classes played. */
  pcs: number[];
  /** Pitch class of the lowest key. */
  bass: number;
  /** The chord these keys are, or null. */
  chord: ChordName | null;
  /** Other names for exactly these keys. */
  also: ChordName[];
  /** Chords these keys are part of, with one or two more notes, likeliest first. */
  possible: ChordName[];
  /** Two pitch classes: the interval between them. */
  interval: string | null;
  /** No named chord: the closest, with the keys it leaves out. */
  closest: (ChordName & { extra: number[] }) | null;
}

/** How unusual a quality is (added to rankings; lower is commoner). */
const RARITY: Record<string, number> = {
  M: 0,
  m: 0,
  '7': 0.1,
  maj7: 0.15,
  m7: 0.15,
  '5': 0.2,
  dim: 0.3,
  sus4: 0.3,
  '6': 0.3,
  m7b5: 0.35,
  sus2: 0.45,
  add9: 0.35,
  aug: 0.7,
  m6: 0.4,
  dim7: 0.6,
  '9': 0.4,
  maj9: 0.45,
  m9: 0.45,
  '7sus4': 0.5,
  mMaj7: 0.8,
};

const INTERVALS = [
  'unison',
  'minor second',
  'major second',
  'minor third',
  'major third',
  'perfect fourth',
  'tritone',
  'perfect fifth',
  'minor sixth',
  'major sixth',
  'minor seventh',
  'major seventh',
];

function fifthOf(root: number, tones: number[]): number | null {
  for (const t of tones) {
    const rel = (t - root + 12) % 12;
    if (rel === 7 || rel === 6 || rel === 8) return t;
  }
  return null;
}

function candidates(bass: number): ChordName[] {
  const out: ChordName[] = [];
  for (let root = 0; root < 12; root++) {
    for (const quality of CHORD_QUALITIES) {
      out.push({ root, quality, bass, tones: chordTones({ root, quality }), missing: [], omitsFifth: false });
    }
  }
  return out;
}

export function readChord(keys: number[]): ChordReading {
  const pitches = [...new Set(keys)].sort((a, b) => a - b);
  const pcs = [...new Set(pitches.map(pitchClass))].sort((a, b) => a - b);
  const bass = pitches.length ? pitchClass(pitches[0]) : 0;
  const empty: ChordReading = { pitches, pcs, bass, chord: null, also: [], possible: [], interval: null, closest: null };
  if (pcs.length === 0) return empty;
  const played = new Set(pcs);

  const exact: { name: ChordName; rank: number }[] = [];
  const possible: { name: ChordName; rank: number }[] = [];
  const near: { name: ChordName & { extra: number[] }; rank: number }[] = [];
  for (const c of candidates(bass)) {
    const extra = pcs.filter((pc) => !c.tones.includes(pc));
    const missing = c.tones.filter((t) => !played.has(t));
    const fifth = fifthOf(c.root, c.tones);
    const omitsFifth = c.tones.length >= 4 && missing.length === 1 && missing[0] === fifth;
    const rootPlayed = played.has(c.root);
    const inBass = c.root === bass;
    if (extra.length === 0 && rootPlayed && (missing.length === 0 || omitsFifth) && pcs.length >= 3) {
      exact.push({ name: { ...c, missing, omitsFifth }, rank: RARITY[c.quality] + (inBass ? 0 : 0.5) + (omitsFifth ? 0.2 : 0) });
    } else if (extra.length === 0 && missing.length >= 1 && missing.length <= 2 && pcs.length >= 2) {
      possible.push({
        name: { ...c, missing, omitsFifth: false },
        rank: missing.length + RARITY[c.quality] + (rootPlayed ? 0 : 0.25) + (inBass ? 0 : 0.2),
      });
    } else if (pcs.length >= 3 && extra.length <= 2 && rootPlayed) {
      const covered = c.tones.length - missing.length;
      if (covered >= 2) near.push({ name: { ...c, missing, omitsFifth: false, extra }, rank: extra.length * 1.2 + missing.length * 0.6 + RARITY[c.quality] + (inBass ? 0 : 0.3) });
    }
  }
  exact.sort((a, b) => a.rank - b.rank);
  possible.sort((a, b) => a.rank - b.rank);
  near.sort((a, b) => a.rank - b.rank);

  let chord = exact[0]?.name ?? null;
  let interval: string | null = null;
  if (pcs.length === 2) {
    const [a, b] = pitches.length >= 2 ? [pitchClass(pitches[0]), pcs.find((pc) => pc !== pitchClass(pitches[0]))!] : [pcs[0], pcs[1]];
    const semis = (b - a + 12) % 12;
    interval = INTERVALS[semis];
    // A root and its fifth, the root below: a power chord.
    if (semis === 7) chord = { root: a, quality: '5', bass: a, tones: [a, b], missing: [], omitsFifth: false };
  }
  // The chord itself is not "possible"; neither are chords it already is with the fifth left out.
  const possibleNames = possible
    .map((p) => p.name)
    .filter((p) => !exact.some((e) => e.name.root === p.root && e.name.quality === p.quality))
    .slice(0, 6);
  return {
    ...empty,
    chord,
    also: exact.slice(1, 4).map((e) => e.name),
    possible: possibleNames,
    interval,
    closest: chord ? null : (near[0]?.name ?? null),
  };
}

/** The chord's symbol for the key (with the bass after a slash when it is not the root). */
export function chordLabel(c: Pick<ChordName, 'root' | 'quality' | 'bass'>, key: Key | null): string {
  return formatChord(c.root, c.quality, c.bass, noteNamesFor(key));
}

/** "root position", "first inversion" … or "E in the bass" when the bass is not a chord tone. */
export function inversionOf(c: Pick<ChordName, 'root' | 'quality' | 'bass' | 'tones'>, key: Key | null): string {
  if (c.bass === c.root) return 'root position';
  const rel = (c.bass - c.root + 12) % 12;
  if (rel === 3 || rel === 4) return 'first inversion (third in the bass)';
  if (rel >= 6 && rel <= 8) return 'second inversion (fifth in the bass)';
  if (rel === 10 || rel === 11 || (rel === 9 && (c.quality === 'dim7' || c.quality === '6' || c.quality === 'm6'))) {
    return `third inversion (${rel === 9 ? 'sixth' : 'seventh'} in the bass)`;
  }
  return `${noteNamesFor(key)[c.bass]} in the bass`;
}

/** The chord in words, e.g. "C dominant seventh"; a power chord is "C power chord (root and fifth)". */
export function chordWords(c: Pick<ChordName, 'root' | 'quality'>, key: Key | null): string {
  const name = noteNamesFor(key)[c.root];
  if (c.quality === '5') return `${name} power chord (root and fifth)`;
  return `${name} ${qualityInWords(c.quality)}`;
}

/** Its numeral in a key (a power chord takes the numeral of its major triad). */
export function chordNumeral(c: Pick<ChordName, 'root' | 'quality'>, key: Key): string {
  if (c.quality === '5') return `${romanNumeral({ root: c.root, quality: 'M' }, key)}5`;
  return romanNumeral(c, key);
}

/** The missing notes of a possible chord, named, e.g. "add B♭". */
export function missingWords(c: Pick<ChordName, 'missing'>, key: Key | null): string {
  const names = noteNamesFor(key);
  return `add ${c.missing.map((pc) => names[pc]).join(' and ')}`;
}
