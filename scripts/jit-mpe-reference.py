"""Reference outputs of the released JIT-MPE system S (seed 1) for a deterministic synthesized signal.

Writes the gzipped JSON fixture that src/lib/mpe/mpe.test.ts checks the TypeScript port against. The signal is
defined by NOTES below and regenerated identically (float64, then float32) by the test.

    git clone https://github.com/Frieve-A/jit-mpe && pip install torch && pip install -e jit-mpe
    python scripts/jit-mpe-reference.py src/lib/mpe/fixtures/jit-s1.reference.json.gz

The fixture in the repository was written with jit-mpe at 08bbd5a and PyTorch 2.15 (CPU). The streaming loop is
the one of jit-mpe's bench/cpu.py, and it is checked against the model's whole-sequence forward pass.
"""
import gzip, json, math, sys
import numpy as np
import torch
from jit_mpe import load
from jit_mpe.frontend import Frontend, WINDOWS, HOP, RATE, BANDS
from jit_mpe.eval.deadline import FLOOR

# (midi, start s, end s, amplitude)
NOTES = [
    (48, 0.10, 1.50, 0.20), (55, 0.10, 1.50, 0.15),          # C3 G3 held
    (72, 0.10, 0.55, 0.25), (76, 0.55, 1.00, 0.25), (79, 1.00, 1.50, 0.25),   # C5 E5 G5
    (53, 1.50, 2.40, 0.20), (57, 1.50, 2.40, 0.15), (60, 1.50, 2.40, 0.15),   # F3 A3 C4
    (81, 1.50, 2.00, 0.25), (77, 2.00, 2.40, 0.25),          # A5 F5
]
SECONDS = 2.6
HARMONICS = 6


def synth():
    n = int(round(SECONDS * RATE))
    t = np.arange(n, dtype=np.float64) / RATE
    out = np.zeros(n, dtype=np.float64)
    for midi, s, e, amp in NOTES:
        f = 440.0 * 2 ** ((midi - 69) / 12)
        rel = 0.03
        on = (t >= s) & (t < e + rel)
        dt = t[on] - s
        env = np.minimum(1.0, dt / 0.005) * np.exp(-dt * 1.5)
        after = t[on] - e
        env = env * np.where(after > 0, np.maximum(0.0, 1 - after / rel), 1.0)
        tone = np.zeros(on.sum())
        for h in range(1, HARMONICS + 1):
            tone += (0.6 ** (h - 1)) * np.sin(2 * np.pi * f * h * dt)
        out[on] += amp * env * tone
    return out.astype(np.float32)


def main(path):
    torch.set_num_threads(1)
    system = load('S', 1)
    model = system.model
    channels = list(model.channels)
    frontend = Frontend([WINDOWS[c] for c in channels]).eval()
    audio = synth()
    frames = len(audio) // HOP
    history = torch.zeros(1, frontend.max_length)
    state = model.init_state(1, 'cpu')
    pcm = torch.from_numpy(audio)
    presence_all, onset_all, feats_all, silent_all = [], [], [], []
    short = frontend.lengths[0]
    with torch.inference_mode():
        for t in range(frames):
            history = torch.cat((history[:, HOP:], pcm[None, t * HOP:(t + 1) * HOP]), dim=1)
            x = history.new_zeros(1, 1, 4, BANDS)
            f = frontend(history, frontend.max_length, 1)
            x[:, :, channels] = f
            presence, onset, state = model.step(x, state)
            presence_all.append(presence[0, 0].numpy().copy())
            onset_all.append(onset[0, 0].numpy().copy())
            feats_all.append(f[0, 0].numpy().copy())
            silent_all.append(bool(history[0, -short:].double().var(unbiased=False) < FLOOR))
        # Streaming equals the whole-sequence forward pass.
        full = Frontend().eval().clip(audio)[None]
        p_full, _ = model(full)
    presence_all = np.stack(presence_all)
    assert np.allclose(presence_all, p_full[0].numpy(), atol=1e-4), np.abs(presence_all - p_full[0].numpy()).max()
    active = (torch.from_numpy(presence_all).double() + system.bias >= 0).numpy()
    sample = list(range(0, frames, 3))
    fixture = dict(
        system='S', seed=1, rate=RATE, hop=HOP, seconds=SECONDS, harmonics=HARMONICS, notes=NOTES, frames=frames,
        sample=sample,
        presence=[[round(float(v), 4) for v in presence_all[t].ravel()] for t in sample],
        onset=[[round(float(v), 4) for v in onset_all[t].ravel()] for t in sample],
        features={str(t): [round(float(v), 5) for v in feats_all[t].ravel()] for t in (20, 80)},
        silent=[int(s) for s in silent_all],
        # Active notes (MIDI) per frame from head index 4 (delay 8 frames, 160 ms) with the calibrated biases.
        active4=[[21 + p for p in np.nonzero(active[t, :, 4])[0].tolist()] for t in range(frames)],
        audio_check={'sum': float(np.sum(audio, dtype=np.float64)), 'sumsq': float(np.sum(audio.astype(np.float64) ** 2))},
    )
    with gzip.open(path, 'wt', encoding='utf-8') as fh:
        json.dump(fixture, fh, separators=(',', ':'))
    for t in (10, 30, 60, 90, 110):
        print(t, fixture['active4'][t])


if __name__ == '__main__':
    main(sys.argv[1])
