/**
 * Finger numbers for a hand position (1 = thumb … 5 = little finger). The left hand plays its lowest note with
 * the highest finger, the right hand with the thumb. Every choice of fingers in order is scored by how far each
 * pair of neighbouring fingers (and the outer two) must stretch against a comfortable span for that pair, so the
 * textbook fingerings come out: 5-3-1 for a root-position or first-inversion triad in the left hand, 5-2-1 for a
 * second inversion, 5-3-2-1 for a seventh chord, 1-3-5 for a right-hand triad.
 */
import type { AccompanimentHand } from './accompany';

/** [ideal low, ideal high, comfortable low, comfortable high] semitones between two fingers (lower number first). */
const SPANS: Record<string, [number, number, number, number]> = {
  '1-2': [1, 4, 1, 5],
  '1-3': [3, 5, 2, 7],
  '1-4': [5, 7, 4, 9],
  '1-5': [7, 9, 5, 12],
  '2-3': [1, 2, 1, 3],
  '2-4': [3, 4, 2, 5],
  '2-5': [5, 7, 3, 7],
  '3-4': [1, 2, 1, 3],
  '3-5': [3, 4, 2, 5],
  '4-5': [1, 2, 1, 3],
};

function spanCost(a: number, b: number, interval: number): number {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  const [idealLo, idealHi, comfLo, comfHi] = SPANS[`${lo}-${hi}`];
  const outsideIdeal = interval < idealLo ? idealLo - interval : interval > idealHi ? interval - idealHi : 0;
  const outsideComfort = interval < comfLo ? comfLo - interval : interval > comfHi ? interval - comfHi : 0;
  return outsideIdeal + 4 * outsideComfort;
}

function combinations(n: number, k: number): number[][] {
  const out: number[][] = [];
  const walk = (start: number, acc: number[]) => {
    if (acc.length === k) {
      out.push([...acc]);
      return;
    }
    for (let i = start; i <= n; i++) walk(i + 1, [...acc, i]);
  };
  walk(1, []);
  return out;
}

export interface Fingering {
  /** Finger per pitch, in the order of the (ascending) pitches. */
  fingers: number[];
  /** Total stretch cost (0 = every span comfortable). */
  cost: number;
  /** Wider than a hand: the position needs a shift or a stretch. */
  stretch: boolean;
}

/** Fingers for pitches played from one hand position (at most five distinct pitches). */
export function fingerChord(pitches: number[], hand: AccompanimentHand): Fingering {
  const notes = [...new Set(pitches)].sort((a, b) => a - b);
  if (notes.length === 0) return { fingers: [], cost: 0, stretch: false };
  if (notes.length > 5) {
    // More than five keys: finger the lowest five (left hand) or highest five (right hand).
    const part = hand === 'left' ? notes.slice(0, 5) : notes.slice(-5);
    const inner = fingerChord(part, hand);
    return { ...inner, stretch: true, fingers: hand === 'left' ? [...inner.fingers, ...new Array(notes.length - 5).fill(0)] : [...new Array(notes.length - 5).fill(0), ...inner.fingers] };
  }
  if (notes.length === 1) return { fingers: [hand === 'left' ? 5 : 1], cost: 0, stretch: false };
  let best: Fingering | null = null;
  for (const set of combinations(5, notes.length)) {
    // Ascending pitches: right hand ascending fingers, left hand descending.
    const fingers = hand === 'right' ? set : [...set].reverse();
    let cost = 0;
    for (let i = 0; i < notes.length - 1; i++) cost += spanCost(fingers[i], fingers[i + 1], notes[i + 1] - notes[i]);
    if (notes.length > 2) cost += spanCost(fingers[0], fingers[notes.length - 1], notes[notes.length - 1] - notes[0]);
    // The outer fingers carry wide shapes.
    if (notes[notes.length - 1] - notes[0] >= 7 && !(set.includes(1) && set.includes(5))) cost += 0.5;
    if (!best || cost < best.cost - 1e-9) best = { fingers, cost, stretch: false };
  }
  return { ...best!, stretch: notes[notes.length - 1] - notes[0] > 12 || best!.cost >= 8 };
}
