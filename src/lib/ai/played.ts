/**
 * What the user played while Ask mode listened, written out for the model: the key Earbud found, the chords its
 * recogniser named, in order, and the notes in the order they were struck.
 */
import { chordLabel } from '../music/chordId';
import { keyName, noteNamesFor, type Key } from '../music/key';
import type { Shown } from '../practice/chordMode';

/** Notes beyond this many are left out (the chords still cover the whole take). */
export const MAX_NOTES = 96;

export interface Take {
  /** Keys in the order they were struck, with when (s). */
  notes: { pitch: number; time: number }[];
  /** The chords named, oldest first. */
  chords: Shown[];
  key: Key | null;
  keyFound: boolean;
}

export function spell(pitch: number, names: readonly string[]): string {
  const ascii = names[((pitch % 12) + 12) % 12].replace('♯', '#').replace('♭', 'b');
  return `${ascii}${Math.floor(pitch / 12) - 1}`;
}

/** A short line for the chip in the composer. */
export function takeSummary(take: Take): string {
  const chords = take.chords.filter((c) => c.reading.chord).map((c) => chordLabel(c.reading.chord!, take.key));
  const notes = `${take.notes.length} note${take.notes.length === 1 ? '' : 's'}`;
  if (chords.length === 0) return notes;
  const shown = chords.length > 6 ? [...chords.slice(0, 6), '…'] : chords;
  return `${shown.join(' ')} · ${notes}`;
}

/** The take as text for the model. */
export function describeTake(take: Take): string {
  const names = noteNamesFor(take.key);
  const lines = ['[What I played, as heard by Earbud]'];
  if (take.key && take.keyFound) lines.push(`Key (estimated): ${keyName(take.key).replace('♯', '#').replace('♭', 'b')}`);
  const chords = take.chords.map((c) => {
    const keys = c.reading.pitches.map((p) => spell(p, names)).join(' ');
    const name = c.reading.chord ? chordLabel(c.reading.chord, take.key).replace(/♯/g, '#').replace(/♭/g, 'b') : 'no named chord';
    return `${name} (${keys})`;
  });
  if (chords.length) lines.push(`Chords, in order: ${chords.join(', ')}`);
  if (take.notes.length) {
    const start = take.notes[0].time;
    const notes = take.notes.slice(0, MAX_NOTES).map((n) => `${spell(n.pitch, names)}@${(n.time - start).toFixed(2)}s`);
    const more = take.notes.length > MAX_NOTES ? ` … and ${take.notes.length - MAX_NOTES} more` : '';
    lines.push(`Notes in the order struck (with time from the first): ${notes.join(' ')}${more}`);
  } else {
    lines.push('No notes were heard.');
  }
  return lines.join('\n');
}
