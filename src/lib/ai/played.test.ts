import { describe, expect, it } from 'vitest';
import { readChord } from '../music/chordId';
import { describeTake, takeSummary, type Take } from './played';

const take: Take = {
  notes: [
    { pitch: 48, time: 10 },
    { pitch: 64, time: 10.01 },
    { pitch: 67, time: 10.02 },
    { pitch: 53, time: 11.5 },
    { pitch: 69, time: 11.51 },
    { pitch: 72, time: 11.52 },
  ],
  chords: [
    { reading: readChord([48, 64, 67]), since: 10.1, struck: 10.02 },
    { reading: readChord([53, 69, 72]), since: 11.6, struck: 11.52 },
  ],
  key: { tonic: 0, mode: 'major' },
  keyFound: true,
};

describe('describeTake', () => {
  it('names the key, the chords with their keys, and the notes with times', () => {
    const text = describeTake(take);
    expect(text).toContain('Key (estimated): C major');
    expect(text).toContain('Chords, in order: C (C3 E4 G4), F (F3 A4 C5)');
    expect(text).toContain('C3@0.00s E4@0.01s');
    expect(text).toContain('C5@1.52s');
  });
  it('says when nothing was heard', () => {
    expect(describeTake({ notes: [], chords: [], key: null, keyFound: false })).toContain('No notes were heard.');
  });
});

describe('takeSummary', () => {
  it('lists the chords and counts the notes', () => {
    expect(takeSummary(take)).toBe('C F · 6 notes');
    expect(takeSummary({ ...take, chords: [] })).toBe('6 notes');
  });
});
