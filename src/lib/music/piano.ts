/**
 * A recorded acoustic piano for chord previews (the *Piano* choice of the
 * Reference section and a sketch's Chords section): one note every minor
 * third, A0–C8 (see public/sounds/piano/README.md), each chord note played
 * from the nearest recording, resampled by at most a semitone and a half.
 *
 * Like the guitar, the recordings are decoded once (the buffers belong to no
 * context) and shared by every context that plays them. Until they are
 * ready, chords fall back to the synthesized piano voice.
 */
import { scheduleSampleNote, type PitchedSample, type SampleVoice } from '../samples/render';
import { decodeSample, nearestZone, trimLead } from './guitar';

/** The recorded notes (MIDI): A0 and every minor third up to C8. */
export const PIANO_SAMPLE_NOTES: readonly number[] = Array.from({ length: 30 }, (_, i) => 21 + 3 * i);

let zones: PitchedSample[] | null = null;
let loading: Promise<PitchedSample[]> | null = null;

function url(note: number): string {
  const base = (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
  return `${base.replace(/\/?$/, '/')}sounds/piano/${note}.mp3`;
}

/** Load the recordings (once). `ctx` only decodes them. */
export function loadPiano(ctx: BaseAudioContext): Promise<PitchedSample[]> {
  if (zones) return Promise.resolve(zones);
  loading ??= Promise.all(
    PIANO_SAMPLE_NOTES.map(async (note) => {
      const response = await fetch(url(note));
      if (!response.ok) throw new Error(`piano sample ${note}: ${response.status}`);
      return { buffer: trimLead(ctx, await decodeSample(ctx, await response.arrayBuffer())), root: note };
    }),
  ).then(
    (loaded) => (zones = loaded),
    (error) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

/** The recordings, if loaded. */
export function pianoZones(): PitchedSample[] | null {
  return zones;
}

/** Forget the loaded recordings (tests). */
export function resetPiano() {
  zones = null;
  loading = null;
}

/** A chord on the recorded piano, rolled from the lowest note up by `spread` seconds. */
export function playPiano(
  ctx: BaseAudioContext,
  destination: AudioNode,
  list: readonly PitchedSample[],
  pitches: number[],
  when: number,
  { velocity = 80, length = 1.6, spread = 0.012 }: { velocity?: number; length?: number; spread?: number } = {},
): SampleVoice[] {
  return [...pitches]
    .sort((a, b) => a - b)
    .map((pitch, i) => scheduleSampleNote(ctx, destination, nearestZone(list, pitch), pitch, velocity, when + i * spread, length, 0.3));
}
