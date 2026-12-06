# Piano samples

Acoustic piano, one note every minor third from A0 (MIDI 21) to C8 (MIDI 108), named by MIDI note number. The
app plays a chord's notes from the nearest sample, resampled by at most a semitone and a half
(`src/lib/music/piano.ts`). The *Piano* choice in the Reference section and in a sketch's Chords section plays
these; until they have loaded, it falls back to the built-in synthesized piano.

Source: [Leethring/piano-sound-samples](https://github.com/Leethring/piano-sound-samples)
(`sound_keyboard_staff`), by Liam Lee, rendered with MuseScore, released under the MIT license:

> MIT License
>
> Copyright (c) 2020 Liam Lee
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
> documentation files (the "Software"), to deal in the Software without restriction, including without limitation
> the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and
> to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions
> of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
> THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
> CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
> IN THE SOFTWARE.

Only 30 of the repository's 136 notes are vendored. Each was converted here to mono 64 kb/s MP3, with its first
40 ms (silence) cut, shortened to 4 s with a 0.6 s fade-out. The source names notes in Helmholtz style (`A_2` = A0,
`C_1` = C1, `C` = C2, `cc` = C3, `c1` = C4 …); the files here are renamed to MIDI numbers.
