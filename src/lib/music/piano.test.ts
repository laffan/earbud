// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveContext } from '../audio/liveContext';
import { FakeAudioContext, fakeBuffer } from '../testing/fakeAudioContext';
import { nearestZone } from './guitar';
import { PIANO_SAMPLE_NOTES, loadPiano, playPiano, resetPiano } from './piano';
import { NoteSynth } from './synth';

class StoppableContext extends FakeAudioContext {
  interrupt() {
    this.setState('suspended');
  }
  decodeAudioData(_data: ArrayBuffer, ok: (b: AudioBuffer) => void) {
    ok(fakeBuffer(4, 44100));
  }
}

afterEach(() => {
  resetPiano();
  vi.unstubAllGlobals();
});

describe('piano', () => {
  const zones = PIANO_SAMPLE_NOTES.map((root) => ({ root, buffer: fakeBuffer(4, 44100) }));

  it('covers the keyboard, A0 to C8, a minor third apart', () => {
    expect(PIANO_SAMPLE_NOTES[0]).toBe(21);
    expect(PIANO_SAMPLE_NOTES[PIANO_SAMPLE_NOTES.length - 1]).toBe(108);
    for (let pitch = 21; pitch <= 108; pitch++) {
      expect(Math.abs(nearestZone(zones, pitch).root - pitch)).toBeLessThanOrEqual(1.5);
    }
  });

  it('rolls a chord from the lowest note up, each resampled to its pitch', () => {
    const ctx = new FakeAudioContext();
    const voices = playPiano(ctx as unknown as BaseAudioContext, ctx.destination as unknown as AudioNode, zones, [67, 60, 64], 1, { spread: 0.01 });
    expect(voices.map((v) => v.start)).toEqual([1, 1.01, 1.02]);
    // C4 is recorded; E4 is a semitone above D♯4, G4 a semitone above F♯4.
    expect(ctx.sources[0].rate).toBeCloseTo(1, 6);
    expect(ctx.sources[1].rate).toBeCloseTo(2 ** (1 / 12), 6);
    expect(ctx.sources[2].rate).toBeCloseTo(2 ** (1 / 12), 6);
  });
});

describe('Reference sound on a renewed context', () => {
  it('a piano chord plays on the recordings once loaded, and on the new context after the old one was stopped', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ArrayBuffer(8))));
    const made: StoppableContext[] = [];
    let synth: NoteSynth | null = null;
    const live = new LiveContext({
      create: () => {
        const ctx = new StoppableContext();
        made.push(ctx);
        return ctx as unknown as AudioContext;
      },
      onRenew: () => synth?.rebind(),
    });
    synth = new NoteSynth({ context: () => live.context });
    await loadPiano(live.context);

    live.wake();
    synth.unlock();
    synth.playChord([60, 64, 67], 80, 1.6, 0.012, 'piano');
    expect(made[0].sources).toHaveLength(3);
    expect(made[0].started).toHaveLength(0);

    // The system takes the audio away (the app went to the background): the next tap plays on a new context.
    made[0].interrupt();
    live.wake();
    synth.unlock();
    synth.playChord([60, 64, 67], 80, 1.6, 0.012, 'piano');
    expect(made).toHaveLength(2);
    expect(made[1].sources).toHaveLength(3);
    expect(made[0].sources).toHaveLength(3);
  });
});
