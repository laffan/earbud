/**
 * The metronome overlay's state, shared by every screen: whether its panel is open, whether it runs, and its
 * settings (kept on the device). The engine is made on first use and lives as long as the app, so the beat goes on
 * while you move between screens.
 */
import { DEFAULT_METRONOME, Metronome, type MetronomeSettings } from '../practice/metronome';

const STORE = 'earbud.metronome.v1';

function load(): MetronomeSettings {
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) return { ...DEFAULT_METRONOME, ...(JSON.parse(raw) as Partial<MetronomeSettings>) };
  } catch {
    // storage unavailable
  }
  return { ...DEFAULT_METRONOME };
}

class MetronomeState {
  open = $state(false);
  running = $state(false);
  settings = $state<MetronomeSettings>(load());
  private engine: Metronome | null = null;

  private get metronome(): Metronome {
    this.engine ??= new Metronome(this.settings);
    return this.engine;
  }

  toggleOpen() {
    this.open = !this.open;
  }

  close() {
    this.open = false;
  }

  /** Inside a tap: the audio starts in it. */
  start() {
    this.metronome.start();
    this.running = true;
  }

  stop() {
    this.engine?.stop();
    this.running = false;
  }

  toggle() {
    if (this.running) this.stop();
    else this.start();
  }

  /** Beats since the first (fractional), or null when stopped. */
  beats(): number | null {
    return this.running ? (this.engine?.beats() ?? null) : null;
  }

  setBpm(bpm: number) {
    this.metronome.setBpm(bpm);
    this.sync();
  }

  setBeats(beats: number) {
    this.metronome.setBeats(beats);
    this.sync();
  }

  setSound(on: boolean) {
    this.metronome.setSound(on);
    this.sync();
  }

  private sync() {
    this.settings = { ...this.metronome.settings };
    try {
      localStorage.setItem(STORE, JSON.stringify(this.settings));
    } catch {
      // storage unavailable
    }
  }
}

export const metronome = new MetronomeState();
