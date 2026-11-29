import { describe, expect, it } from 'vitest';
import { chordLabel, chordNumeral, chordWords, inversionOf, missingWords, readChord } from './chordId';

const C = { tonic: 0, mode: 'major' as const };
const label = (keys: number[]) => {
  const r = readChord(keys);
  return r.chord ? chordLabel(r.chord, C) : null;
};

describe('readChord', () => {
  it('names triads and sevenths in any voicing, with the bass after a slash', () => {
    expect(label([48, 52, 55])).toBe('C');
    expect(label([60, 64, 67, 72, 76])).toBe('C');
    expect(label([52, 55, 60])).toBe('C/E');
    expect(label([45, 60, 64, 67])).toBe('Am7');
    expect(label([43, 47, 50, 53])).toBe('G7');
    expect(label([50, 53, 57, 60])).toBe('Dm7');
    expect(label([47, 50, 53, 57])).toBe('Bm7♭5');
    expect(label([48, 51, 55])).toBe('Cm');
  });

  it('lets a seventh chord leave out its fifth, and says so', () => {
    const r = readChord([48, 52, 58]);
    expect(chordLabel(r.chord!, C)).toBe('C7');
    expect(r.chord!.omitsFifth).toBe(true);
  });

  it('gives the other names of the same keys', () => {
    const r = readChord([48, 52, 55, 57]); // C E G A
    expect(chordLabel(r.chord!, C)).toBe('C6');
    expect(r.also.map((c) => chordLabel(c, C))).toContain('Am7/C');
  });

  it('lists the chords three notes could become, likeliest first', () => {
    const r = readChord([48, 52, 55]); // C E G
    const names = r.possible.map((c) => chordLabel(c, C));
    expect(names.slice(0, 3)).toEqual(['C7', 'Cmaj7', 'C6']);
    expect(names).toContain('Am7/C');
    expect(missingWords(r.possible[0], C)).toBe('add B♭');
    // E G B: Em, and Cmaj7 without its root.
    expect(readChord([52, 55, 59]).possible.map((c) => chordLabel(c, C))).toContain('Cmaj7/E');
  });

  it('reads two keys as an interval, or a power chord', () => {
    const third = readChord([60, 64]);
    expect(third.chord).toBeNull();
    expect(third.interval).toBe('major third');
    expect(third.possible.slice(0, 2).map((c) => chordLabel(c, C))).toEqual(['C', 'Am/C']);
    const fifth = readChord([36, 43, 48]);
    expect(chordLabel(fifth.chord!, C)).toBe('C5');
    expect(chordWords(fifth.chord!, C)).toBe('C power chord (root and fifth)');
  });

  it('finds the closest chord for keys that are not one', () => {
    const r = readChord([48, 52, 55, 61]); // C E G D♭
    expect(r.chord).toBeNull();
    expect(chordLabel(r.closest!, C)).toBe('C');
    expect(r.closest!.extra).toEqual([1]);
  });

  it('describes inversions and numerals', () => {
    expect(inversionOf(readChord([52, 55, 60]).chord!, C)).toBe('first inversion (third in the bass)');
    expect(inversionOf(readChord([43, 48, 52]).chord!, C)).toBe('second inversion (fifth in the bass)');
    expect(inversionOf(readChord([53, 55, 59, 62]).chord!, C)).toBe('third inversion (seventh in the bass)');
    expect(chordNumeral(readChord([43, 47, 50, 53]).chord!, C)).toBe('V7');
    expect(chordWords(readChord([45, 48, 52]).chord!, C)).toBe('A minor');
  });
});
