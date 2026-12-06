/**
 * What Ask mode tells the model, and how its answers are drawn. Besides text (Markdown), the model may answer
 * with three kinds of fenced block, which the app draws instead of showing as code:
 *
 *     ```keyboard Cmaj7          keys on a piano; `|` splits the left hand from the right
 *     C3 G3 | E4 G4 B4
 *     ```
 *     ```fretboard Am            six strings, low E to high E: a fret, 0 for open, x for muted
 *     x 0 2 2 1 0
 *     ```
 *     ```abc                     standard notation in ABC (only when the user asks for it)
 *     X:1 …
 *     ```
 *
 * Text after the block's name is its caption. A block that cannot be read stays as code.
 */
import { PITCH_CLASS_NAMES } from '../music/notes';
import { GUITAR_TUNING, type GuitarVoicing } from '../music/voicings';

export const SYSTEM_PROMPT = `You are the music tutor inside Earbud, an app for practising piano and guitar by ear. Answer questions about harmony, chords, scales, voicings, technique and what the user is playing. Be concise and practical; prefer showing to describing.

Your answer is Markdown. Besides text, you can show three kinds of picture, each as a fenced code block. Use them whenever a picture helps more than words. Keep text outside the blocks.

1. A piano keyboard with keys marked. Write note names with octave numbers (middle C is C4), with # or b for sharps and flats. Put a | between the left hand and the right hand when it matters. Text after the word keyboard is the caption.
\`\`\`keyboard Cmaj7, close position
C3 G3 | E4 G4 B4 C5
\`\`\`

2. A guitar chord box. Six values, low E string to high E string: a fret number, 0 for an open string, x for a muted string. Text after the word fretboard is the caption.
\`\`\`fretboard A minor
x 0 2 2 1 0
\`\`\`

3. Standard notation, as ABC notation. Only use this when the user asks for notation, sheet music or a score. Include the X:, M:, L: and K: headers.
\`\`\`abc
X:1
M:4/4
L:1/4
K:C
[CEG]4|
\`\`\`

Draw one picture per block. Show several voicings as several blocks. Never use these block names for anything else.

When a message includes notes the user played, they were heard through a microphone by Earbud's pitch tracker and named by its chord recogniser. Treat them as a good but imperfect transcription: a stray note or a missing note is possible, and octaves of low notes can be off. Say so if something looks like a mistake in hearing rather than in playing.`;

export type Segment =
  | { type: 'text'; text: string }
  | { type: 'keyboard'; caption: string; left: number[]; right: number[]; names: string[] }
  | { type: 'fretboard'; caption: string; voicing: GuitarVoicing; names: string[] }
  | { type: 'abc'; caption: string; abc: string };

const LETTERS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** One note name with its octave (C4 = 60). Without an octave, the one from middle C up. */
export function parseNote(token: string): { pitch: number; name: string } | null {
  const m = /^([A-Ga-g])([#♯b♭]{0,2}|x)?(-?\d)?$/.exec(token.trim());
  if (!m) return null;
  const letter = m[1].toUpperCase();
  const accidentals = m[2] ?? '';
  let shift = 0;
  for (const a of accidentals) shift += a === '#' || a === '♯' ? 1 : a === 'x' ? 2 : -1;
  const octave = m[3] === undefined ? 4 : Number(m[3]);
  const pitch = (octave + 1) * 12 + LETTERS[letter] + shift;
  if (pitch < 21 || pitch > 108) return null;
  const name = letter + accidentals.replace(/#/g, '♯').replace(/b/g, '♭').replace(/x/g, '𝄪');
  return { pitch, name };
}

/** Note names by pitch class, spelled as the model wrote them where it did. */
function spellings(written: { pitch: number; name: string }[]): string[] {
  const names = [...PITCH_CLASS_NAMES];
  for (const n of written) names[((n.pitch % 12) + 12) % 12] = n.name;
  return names;
}

export function parseKeyboard(body: string): { left: number[]; right: number[]; names: string[] } | null {
  const text = body.trim();
  if (!text) return null;
  const sides = text.split('|');
  if (sides.length > 2) return null;
  const read = (side: string) => side.split(/[\s,]+/).filter(Boolean).map(parseNote);
  const parts = sides.map(read);
  if (parts.some((p) => p.some((n) => n === null))) return null;
  const notes = parts.map((p) => p as { pitch: number; name: string }[]);
  const all = notes.flat();
  if (all.length === 0 || all.length > 24) return null;
  const sorted = (list: { pitch: number }[]) => [...new Set(list.map((n) => n.pitch))].sort((a, b) => a - b);
  return {
    left: notes.length === 2 ? sorted(notes[0]) : [],
    right: sorted(notes.length === 2 ? notes[1] : notes[0]),
    names: spellings(all),
  };
}

export function parseFretboard(body: string): { voicing: GuitarVoicing; names: string[] } | null {
  let text = body.trim().toLowerCase();
  if (/^[\dx-]{6}$/.test(text)) text = text.split('').join(' ');
  const tokens = text.split(/[\s,]+/).filter(Boolean);
  if (tokens.length !== 6) return null;
  const frets: number[] = [];
  for (const t of tokens) {
    if (t === 'x' || t === '-') frets.push(-1);
    else if (/^\d{1,2}$/.test(t) && Number(t) <= 24) frets.push(Number(t));
    else return null;
  }
  const fretted = frets.filter((f) => f > 0);
  if (frets.every((f) => f < 0)) return null;
  const position = fretted.length ? Math.min(...fretted) : 1;
  // A shape that spans more than the box shows cannot be drawn faithfully.
  if (fretted.length && Math.max(...fretted) - Math.max(1, position <= 2 ? 1 : position) > 3) return null;
  const voicing: GuitarVoicing = { frets, barre: null, fingers: fretted.length, position, cost: 0 };
  return { voicing, names: [...PITCH_CLASS_NAMES] };
}

/** The guitar shape's sounding pitches, low to high. */
export function fretPitches(voicing: GuitarVoicing): number[] {
  return voicing.frets.flatMap((f, i) => (f < 0 ? [] : [GUITAR_TUNING[i] + f]));
}

/** The answer split into text and pictures. */
export function parseAnswer(text: string): Segment[] {
  const segments: Segment[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let prose: string[] = [];
  const flush = () => {
    const joined = prose.join('\n').trim();
    if (joined) segments.push({ type: 'text', text: joined });
    prose = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const open = /^\s*```\s*(keyboard|piano|fretboard|guitar|abc)\b[ \t]*(.*)$/i.exec(lines[i]);
    if (!open) {
      prose.push(lines[i]);
      continue;
    }
    const body: string[] = [];
    let j = i + 1;
    for (; j < lines.length && !/^\s*```\s*$/.test(lines[j]); j++) body.push(lines[j]);
    const raw = lines.slice(i, Math.min(j + 1, lines.length));
    const kind = open[1].toLowerCase();
    const caption = open[2].trim();
    const source = body.join('\n');
    let segment: Segment | null = null;
    if (kind === 'keyboard' || kind === 'piano') {
      const parsed = parseKeyboard(source);
      if (parsed) segment = { type: 'keyboard', caption, ...parsed };
    } else if (kind === 'fretboard' || kind === 'guitar') {
      const parsed = parseFretboard(source);
      if (parsed) segment = { type: 'fretboard', caption, ...parsed };
    } else if (source.trim()) {
      segment = { type: 'abc', caption, abc: source.trim() };
    }
    if (segment) {
      flush();
      segments.push(segment);
    } else {
      prose.push(...raw);
    }
    i = j;
  }
  flush();
  return segments;
}
