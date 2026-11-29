import { describe, expect, it } from 'vitest';
import type { PianoNote } from '../transcription/types';
import { accompany, chordSegments, closeVoicings, handRanges, voiceLead, type ChordSpan } from './accompany';
import { fingerChord } from './fingering';
import { chordSymbol, harmonize, likelyNext, paletteChords, segmentFit, suggestChord, toneFit, type HarmonyChord, type MelodyNote } from './harmony';
import type { Key } from './key';
import { abcKey, scoreToAbc, signature, spell, splitValues, voiceEvents } from './notation';
import { extractMelody, quantizeMelody, refineDownbeat } from './quantize';

const C: Key = { tonic: 0, mode: 'major' };
const Am: Key = { tonic: 9, mode: 'minor' };
const note = (pitch: number, startTime: number, endTime: number, velocity = 90): PianoNote => ({ pitch, startTime, endTime, velocity });
const symbols = (chords: HarmonyChord[], key: Key) => chords.map((c) => chordSymbol(c, key));

describe('harmony', () => {
  it('lists the diatonic chords with numerals', () => {
    expect(paletteChords(C).map((c) => c.numeral)).toEqual(['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii°']);
    expect(paletteChords(Am).map((c) => c.numeral)).toEqual(['i', 'ii°', 'III', 'iv', 'V', 'VI', 'VII']);
    expect(paletteChords(C, 'colour').find((c) => c.numeral === 'V7/V')?.root).toBe(2);
  });

  it('fits chord tones and penalises clashes', () => {
    const cMajor = { root: 0, quality: 'M' };
    expect(toneFit(cMajor, 0)).toBe(1);
    expect(toneFit(cMajor, 4)).toBe(1);
    expect(toneFit(cMajor, 5)).toBeLessThan(-0.5); // F over C
    expect(toneFit(cMajor, 2)).toBeGreaterThan(-0.5); // D, a ninth
    expect(toneFit({ root: 7, quality: '7' }, 5)).toBeGreaterThan(0.5); // F is G7's seventh
  });

  it('counts a short passing tone less than a held clash', () => {
    const passing: MelodyNote[] = [{ pitch: 64, start: 0, end: 1 }, { pitch: 65, start: 1.5, end: 2 }];
    const held: MelodyNote[] = [{ pitch: 64, start: 0, end: 1 }, { pitch: 65, start: 1, end: 3 }];
    const seg = { start: 0, end: 4 };
    expect(segmentFit({ root: 0, quality: 'M' }, passing, seg)).toBeGreaterThan(segmentFit({ root: 0, quality: 'M' }, held, seg));
  });

  it('harmonises "Twinkle, twinkle" with I–IV–I–V', () => {
    // C C G G | A A G - | F F E E | D D C -  (one chord per bar, beats)
    const tune = [60, 60, 67, 67, 69, 69, 67, -1, 65, 65, 64, 64, 62, 62, 60, -1];
    const notes: MelodyNote[] = [];
    tune.forEach((p, i) => {
      if (p < 0) notes[notes.length - 1].end += 1;
      else notes.push({ pitch: p, start: i, end: i + 1 });
    });
    const segments = [0, 1, 2, 3].map((b) => ({ start: b * 4, end: b * 4 + 4 }));
    const perBar = symbols(harmonize(notes, segments, C), C);
    expect([perBar[0], perBar[1], perBar[3]]).toEqual(['C', 'F', 'C']);
    expect(['F', 'Dm']).toContain(perBar[2]); // F F E E
    // Two chords per bar: C | F C | F C | G C
    const halves = Array.from({ length: 8 }, (_, i) => ({ start: i * 2, end: i * 2 + 2, barStart: i % 2 === 0 }));
    expect(symbols(harmonize(notes, halves, C), C)).toEqual(['C', 'C', 'F', 'C', 'F', 'C', 'G', 'C']);
  });

  it('suggests a chord for the bar being played, and the likely next one', () => {
    const notes: MelodyNote[] = [{ pitch: 71, start: 0, end: 1 }, { pitch: 74, start: 1, end: 2 }];
    const s = suggestChord(notes, { start: 0, end: 4 }, null, C);
    expect(chordSymbol(s.chord, C)).toBe('G');
    const after = likelyNext(paletteChords(C).find((c) => c.numeral === 'V')!, C);
    expect(chordSymbol(after[0], C)).toBe('C');
  });

  it('uses the dominant seventh in the sevenths palette', () => {
    const notes: MelodyNote[] = [{ pitch: 65, start: 0, end: 2 }, { pitch: 71, start: 2, end: 4 }, { pitch: 72, start: 4, end: 8 }];
    const chords = harmonize(notes, [{ start: 0, end: 4 }, { start: 4, end: 8 }], C, { palette: 'sevenths' });
    expect(symbols(chords, C)).toEqual(['G7', 'Cmaj7']);
  });
});

describe('melody', () => {
  it('keeps the top line and cuts held notes at the next onset', () => {
    const played = [note(48, 0, 2), note(72, 0.01, 0.6), note(64, 0.02, 0.5, 40), note(74, 0.5, 1.2), note(76, 1.0, 1.5), note(77, 1.02, 1.05)];
    const line = extractMelody(played);
    expect(line.map((n) => n.pitch)).toEqual([72, 74, 76]);
    expect(line[1].endTime).toBeCloseTo(1.0);
    expect(extractMelody(played, { voice: 'bottom' })[0].pitch).toBe(48);
  });

  it('quantises to eighths from the downbeat and drops empty leading bars', () => {
    // 120 BPM: a beat is 0.5 s. Bar 2 holds the notes (bar 1 empty).
    const notes = [note(72, 2.02, 2.49), note(74, 2.51, 2.73), note(76, 2.74, 3.48), note(77, 3.5, 4.4)];
    const q = quantizeMelody(notes, { bpm: 120, downbeat: 0, meter: { beats: 4 } });
    expect(q.notes.map((n) => [n.pitch, n.start, n.length])).toEqual([
      [72, 0, 4],
      [74, 4, 2],
      [76, 6, 6],
      [77, 12, 8],
    ]);
    expect(q.bars).toBe(2);
  });

  it('drops overtones the transcription reported over a melody note', () => {
    // Basic Pitch's output for synthesized G5 and A5: the octave above, at half the velocity.
    const played = [note(79, 4.88, 5.64, 96), note(91, 4.89, 5.64, 49), note(81, 6.39, 7.14, 96), note(93, 6.39, 6.69, 41)];
    expect(extractMelody(played).map((n) => n.pitch)).toEqual([79, 81]);
    // A real octave, played as loud, stays.
    expect(extractMelody([note(72, 0, 1, 90), note(84, 0, 1, 88)]).map((n) => n.pitch)).toEqual([84]);
  });

  it('moves the downbeat to where the notes fall, by less than half a beat', () => {
    // At 80 BPM a beat is 0.75 s; the notes come 0.3 s (0.4 beat) late.
    const notes = [0, 1, 2, 3, 4, 5].map((b) => note(72, 1.3 + b * 0.75, 1.3 + b * 0.75 + 0.6));
    expect(Math.abs(refineDownbeat(notes, 80, 1) - 1.3)).toBeLessThan(0.05);
    expect(refineDownbeat(notes.map((n) => ({ ...n, startTime: n.startTime - 0.3 })), 80, 1)).toBe(1);
  });

  it('turns notes before the downbeat into a pickup bar', () => {
    const q = quantizeMelody([note(67, -0.5, 0), note(72, 0, 1)], { bpm: 120, downbeat: 0, meter: { beats: 4 } });
    expect(q.notes.map((n) => n.start)).toEqual([12, 16]);
  });
});

describe('accompaniment', () => {
  const G = paletteChords(C)[4];
  const Cc = paletteChords(C)[0];
  const F = paletteChords(C)[3];

  it('voices close chords in range and leads to the nearest inversion', () => {
    expect(closeVoicings(Cc, 48, 60)).toContainEqual([48, 52, 55]);
    const first = voiceLead(Cc, 48, 64, null);
    expect(first).toEqual([48, 52, 55]);
    // C → G: G/B (B D G) or D G B is closer than G B D an octave away.
    const next = voiceLead(G, 47, 64, first);
    expect(Math.max(...next.map((p, i) => Math.abs(p - first[i])))).toBeLessThanOrEqual(3);
  });

  it('keeps the left hand under the melody', () => {
    expect(handRanges('left', [60, 72]).chord).toEqual([47, 59]);
    expect(handRanges('right', [43, 55]).chord[0]).toBe(57);
  });

  const spans: ChordSpan[] = [
    { start: 0, length: 16, chord: Cc },
    { start: 16, length: 8, chord: F },
    { start: 24, length: 8, chord: G },
  ];

  it('plays oom-pah: bass, chord, fifth, chord; a chord change on beat 3 takes its root', () => {
    const { notes } = accompany(spans, { meter: { beats: 4 }, style: 'oompah', hand: 'left', bars: 2, melodyRange: [60, 76] });
    const at = (s: number) => notes.filter((n) => n.start === s).map((n) => n.pitch % 12).sort((a, b) => a - b);
    expect(at(0)).toEqual([0]); // C
    expect(at(4)).toEqual([0, 4, 7]);
    expect(at(8)).toEqual([7]); // G, the fifth
    expect(at(16)).toEqual([5]); // F
    expect(at(24)).toEqual([7]); // G's root, a new chord
  });

  it('plays an Alberti bass in eighths and a waltz in 3/4', () => {
    const alberti = accompany([{ start: 0, length: 16, chord: Cc }], { meter: { beats: 4 }, style: 'broken', hand: 'left', bars: 1, melodyRange: [64, 76] });
    expect(alberti.notes.map((n) => n.pitch)).toEqual([48, 55, 52, 55, 48, 55, 52, 55]);
    expect(alberti.shapes[0].pitches).toEqual([48, 52, 55]);
    const waltz = accompany([{ start: 0, length: 12, chord: Cc }], { meter: { beats: 3 }, style: 'oompah', hand: 'left', bars: 1 });
    expect(waltz.notes.filter((n) => n.start === 0)).toHaveLength(1);
    expect(waltz.notes.filter((n) => n.start === 4)).toHaveLength(3);
    expect(waltz.notes.filter((n) => n.start === 8)).toHaveLength(3);
  });

  it('cuts a held chord where the harmony changes', () => {
    const { notes } = accompany([{ start: 0, length: 8, chord: Cc }, { start: 8, length: 8, chord: G }], { meter: { beats: 4 }, style: 'block', hand: 'left', bars: 1 });
    expect(new Set(notes.map((n) => n.start))).toEqual(new Set([0, 8]));
    expect(notes.every((n) => n.length === 8)).toBe(true);
  });

  it('accompanies a left-hand melody from above, resting on the strong beats in oom-pah', () => {
    const { notes } = accompany([{ start: 0, length: 16, chord: Cc }], { meter: { beats: 4 }, style: 'oompah', hand: 'right', bars: 1, melodyRange: [43, 55] });
    expect(notes.every((n) => n.pitch >= 57)).toBe(true);
    expect([...new Set(notes.map((n) => n.start))]).toEqual([4, 12]);
  });

  it('makes chord segments per bar or half bar', () => {
    expect(chordSegments(2, { beats: 4 }, 2)).toEqual([
      { start: 0, length: 8 },
      { start: 8, length: 8 },
      { start: 16, length: 8 },
      { start: 24, length: 8 },
    ]);
    expect(chordSegments(1, { beats: 3 }, 2)).toEqual([{ start: 0, length: 12 }]);
  });
});

describe('fingering', () => {
  it('gives the textbook left-hand fingerings', () => {
    expect(fingerChord([48, 52, 55], 'left').fingers).toEqual([5, 3, 1]); // C E G
    expect(fingerChord([52, 55, 60], 'left').fingers).toEqual([5, 3, 1]); // E G C
    expect(fingerChord([43, 48, 52], 'left').fingers).toEqual([5, 2, 1]); // G C E
    expect(fingerChord([48, 52, 55, 59], 'left').fingers).toEqual([5, 3, 2, 1]); // Cmaj7
    expect(fingerChord([36, 43, 48], 'left').fingers).toEqual([5, 2, 1]); // C G C
    expect(fingerChord([36, 48], 'left').fingers).toEqual([5, 1]);
  });

  it('mirrors them in the right hand', () => {
    expect(fingerChord([60, 64, 67], 'right').fingers).toEqual([1, 3, 5]);
    expect(fingerChord([64, 67, 72], 'right').fingers).toEqual([1, 2, 5]); // E G C
    expect(fingerChord([60, 65, 69], 'right').fingers).toEqual([1, 3, 5]); // C F A
    expect(fingerChord([60, 64, 67, 72], 'right').stretch).toBe(false);
  });

  it('flags a shape wider than a hand', () => {
    expect(fingerChord([36, 43, 48, 52], 'left').stretch).toBe(true);
  });
});

describe('notation', () => {
  it('spells notes for the key', () => {
    const name = (p: number, k: Key) => {
      const s = spell(p, k);
      return 'CDEFGAB'[s.letter] + ['bb', 'b', '', '#', '##'][s.alter + 2] + s.octave;
    };
    expect(name(66, C)).toBe('F#4');
    expect(name(70, C)).toBe('Bb4');
    expect(name(68, Am)).toBe('G#4');
    expect(name(66, { tonic: 6, mode: 'major' })).toBe('F#4');
    expect(name(71, { tonic: 6, mode: 'major' })).toBe('B4');
    expect(name(65, { tonic: 6, mode: 'major' })).toBe('E#4');
    expect(name(59, { tonic: 1, mode: 'major' })).toBe('Cb4'); // D♭ major's ♭VII written C♭
    expect(signature({ tonic: 3, mode: 'major' })).toEqual([0, 0, -1, 0, 0, -1, -1]);
    expect(abcKey({ tonic: 1, mode: 'minor' })).toBe('C#m');
  });

  it('splits values the way a reader expects', () => {
    const m = { beats: 4 };
    expect(splitValues(0, 16, m)).toEqual([16]);
    expect(splitValues(4, 8, m)).toEqual([4, 4]); // a half note from beat 2: tied quarters
    expect(splitValues(2, 4, m)).toEqual([2, 2]); // an off-beat quarter
    expect(splitValues(0, 6, m)).toEqual([6]);
    expect(splitValues(0, 12, { beats: 3 })).toEqual([12]);
  });

  it('joins equal starts into chords and cuts overlaps', () => {
    const ev = voiceEvents([
      { pitch: 48, start: 0, length: 8, velocity: 80 },
      { pitch: 52, start: 0, length: 8, velocity: 60 },
      { pitch: 55, start: 4, length: 4, velocity: 60 },
    ]);
    expect(ev.map((e) => [e.start, e.length, e.pitches])).toEqual([
      [0, 4, [48, 52]],
      [4, 4, [55]],
    ]);
  });

  it('writes a grand staff with chord symbols, ties and accidentals', () => {
    const abc = scoreToAbc({
      meter: { beats: 4 },
      key: C,
      bars: 2,
      bpm: 96,
      treble: [
        { pitch: 72, start: 0, length: 4, velocity: 90 },
        { pitch: 66, start: 4, length: 2, velocity: 90 },
        { pitch: 66, start: 6, length: 2, velocity: 90 },
        { pitch: 67, start: 12, length: 8, velocity: 90 }, // over the bar line
      ],
      bass: [
        { pitch: 48, start: 0, length: 16, velocity: 80 },
        { pitch: 52, start: 0, length: 16, velocity: 80 },
        { pitch: 55, start: 0, length: 16, velocity: 80 },
      ],
      chords: [{ start: 0, symbol: 'C' }, { start: 16, symbol: 'G7' }],
    });
    expect(abc).toContain('K:C');
    expect(abc).toContain('Q:1/4=96');
    expect(abc).toContain('%%score {RH | LH}');
    // F♯ marked once in the bar; G tied over the bar line, the chord symbol on its continuation.
    expect(abc).toContain('[V:RH] "C"c4 ^F2F2 z4 G4- | "G7"G4 z4 z8 |]');
    expect(abc).toContain('[V:LH] [C,E,G,]16 | z16 |]');
  });
});
