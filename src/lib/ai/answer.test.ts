import { describe, expect, it } from 'vitest';
import { fretPitches, parseAnswer, parseFretboard, parseKeyboard, parseNote } from './answer';

describe('parseNote', () => {
  it('reads names with octaves', () => {
    expect(parseNote('C4')?.pitch).toBe(60);
    expect(parseNote('A0')?.pitch).toBe(21);
    expect(parseNote('Bb3')).toEqual({ pitch: 58, name: 'B♭' });
    expect(parseNote('F#5')).toEqual({ pitch: 78, name: 'F♯' });
    expect(parseNote('E♭4')?.pitch).toBe(63);
    expect(parseNote('Cb4')?.pitch).toBe(59);
  });
  it('defaults to the octave from middle C', () => {
    expect(parseNote('G')?.pitch).toBe(67);
  });
  it('rejects what is not a note or off the keyboard', () => {
    expect(parseNote('H4')).toBeNull();
    expect(parseNote('C9')).toBeNull();
    expect(parseNote('Cmaj7')).toBeNull();
  });
});

describe('parseKeyboard', () => {
  it('splits the hands at |', () => {
    expect(parseKeyboard('C3 G3 | E4 G4 B4')).toMatchObject({ left: [48, 55], right: [64, 67, 71] });
  });
  it('puts every key in the right hand without a split', () => {
    expect(parseKeyboard('E4, G4, C4')).toMatchObject({ left: [], right: [60, 64, 67] });
  });
  it('keeps the spelling written', () => {
    expect(parseKeyboard('Db4 F4 Ab4')?.names[1]).toBe('D♭');
    expect(parseKeyboard('C#4 E#4 G#4')?.names[5]).toBe('E♯');
  });
  it('rejects anything else', () => {
    expect(parseKeyboard('Cmaj7')).toBeNull();
    expect(parseKeyboard('')).toBeNull();
    expect(parseKeyboard('C4 | E4 | G4')).toBeNull();
  });
});

describe('parseFretboard', () => {
  it('reads six strings, low E first', () => {
    const am = parseFretboard('x 0 2 2 1 0')!;
    expect(am.voicing.frets).toEqual([-1, 0, 2, 2, 1, 0]);
    expect(fretPitches(am.voicing)).toEqual([45, 52, 57, 60, 64]);
  });
  it('reads the compact form', () => {
    expect(parseFretboard('x32010')!.voicing.frets).toEqual([-1, 3, 2, 0, 1, 0]);
  });
  it('places a shape up the neck', () => {
    expect(parseFretboard('5 7 7 6 5 5')!.voicing.position).toBe(5);
  });
  it('rejects shapes it cannot draw', () => {
    expect(parseFretboard('x 0 2 2')).toBeNull();
    expect(parseFretboard('1 1 1 1 1 9')).toBeNull();
    expect(parseFretboard('x x x x x x')).toBeNull();
  });
});

describe('parseAnswer', () => {
  it('splits text and pictures, with captions', () => {
    const text = ['Try this:', '```keyboard Cmaj7', 'C3 | E4 G4 B4', '```', 'Or on guitar:', '```fretboard', 'x32000', '```', '```abc', 'X:1', 'K:C', 'CEG|', '```'].join('\n');
    const segments = parseAnswer(text);
    expect(segments.map((s) => s.type)).toEqual(['text', 'keyboard', 'text', 'fretboard', 'abc']);
    expect(segments[1]).toMatchObject({ caption: 'Cmaj7', left: [48] });
    expect(segments[4]).toMatchObject({ abc: 'X:1\nK:C\nCEG|' });
  });
  it('leaves a block it cannot read as code', () => {
    const segments = parseAnswer('```keyboard\nnot notes\n```');
    expect(segments).toEqual([{ type: 'text', text: '```keyboard\nnot notes\n```' }]);
  });
  it('leaves other code blocks alone', () => {
    expect(parseAnswer('```js\nx = 1\n```')).toEqual([{ type: 'text', text: '```js\nx = 1\n```' }]);
  });
});
