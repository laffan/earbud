/**
 * The main screen and the practice modes in the browser preview (needs `npm run dev`), with a WAV file as the
 * fake microphone (scripts/make-practice-audio.mjs writes them).
 *
 * - The main screen lists the notebooks; a notebook opens its canvas, whose Home button returns.
 * - Left hand (with a beat, and free): JIT-MPE runs in a worker on the microphone; a melody over C, F, G, C is
 *   followed with those chords, the keyboard shows the left hand's keys with finger numbers, and the chord is
 *   marked as played when the left hand's notes are heard.
 * - Chords: C, Am7, F/A and G7 struck in turn are named (and stay after their keys are let go); two keys
 *   replace the chord only with *possible chords* on, which also lists what the keys could become and outlines
 *   the missing keys on the keyboard; the chords are written a bar each.
 * Fails on any page error. SHOTS=<dir> saves screenshots.
 *
 * The fake microphone starts its file when the page asks for it, not on the app's count-in, so the melody is not
 * on the app's beat; the chords' tolerance covers that here.
 */
const { chromium } = require('playwright');
const { execFileSync } = require('node:child_process');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

const URL = process.env.EARBUD_URL ?? 'http://localhost:1420/';
const OUT = process.env.SHOTS ?? null;
const dir = mkdtempSync(path.join(tmpdir(), 'earbud-practice-'));
execFileSync('node', [path.join(__dirname, 'make-practice-audio.mjs'), dir]);

let failures = 0;
function expect(ok, message) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) failures++;
}

async function open(wav, width = 390) {
  const browser = await chromium.launch({
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${path.join(dir, wav)}%noloop`,
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const context = await browser.newContext({ viewport: { width, height: width > 700 ? 1024 : 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return { browser, page, errors };
}

async function shot(page, name) {
  if (OUT) await page.screenshot({ path: path.join(OUT, `${name}.png`) });
}

async function home() {
  const { browser, page, errors } = await open('chords.wav');
  await page.goto(`${URL}?demo`);
  await page.waitForSelector('[data-notebook]', { timeout: 60000 });
  expect((await page.$$('[data-notebook]')).length === 1, 'the main screen lists the demo notebook');
  await shot(page, 'home');
  await page.click('[data-notebook]');
  await page.waitForSelector('[data-tile]', { timeout: 20000 });
  expect(page.url().endsWith('#/notebook'), 'a notebook opens its canvas');
  await page.click('button[aria-label^="Home"]');
  await page.waitForSelector('[data-notebook]');
  expect(!page.url().includes('#/'), 'Home returns to the main screen');

  expect((await page.$$('button.mode')).length === 3, 'the main screen offers the practice modes (Left hand, Chords, Ask)');
  expect(errors.length === 0, `no page errors (${errors.join(' | ')})`);
  await browser.close();
}

async function leftHand(mode, width) {
  const { browser, page, errors } = await open('lefthand.wav', width);
  await page.goto(`${URL}#/left-hand`);
  await page.waitForSelector('button.listen', { timeout: 60000 });
  await page.click(`button:has-text("${mode === 'free' ? 'Free' : 'With a beat'}")`);
  await page.click('button.listen');
  const symbols = [];
  let played = false;
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(500);
    const symbol = await page.$eval('.chord-card .symbol', (e) => e.textContent.trim()).catch(() => '');
    const chip = await page.$eval('.chord-card .chip', (e) => e.textContent.trim()).catch(() => '');
    if (/^[A-G]/.test(symbol) && symbols[symbols.length - 1] !== symbol) symbols.push(symbol);
    if (chip.startsWith('Playing it')) played = true;
    if (i === 20) await shot(page, `left-hand-${mode}`);
  }
  for (const chord of ['C', 'F', 'G']) expect(symbols.includes(chord), `${mode}: ${chord} suggested (${symbols.join(' ')})`);
  expect(played, `${mode}: the left hand's chord is heard and marked as played`);
  const fingers = await page.$$eval('.keyboard .finger-number', (els) => els.map((e) => e.textContent));
  expect(fingers.length >= 3, `${mode}: finger numbers on the keyboard (${fingers.join(' ')})`);
  expect((await page.$$('.score-card svg')).length > 0, `${mode}: the score is drawn`);
  expect(errors.length === 0, `${mode}: no page errors (${errors.join(' | ')})`);
  await page.click('button.listen');
  await browser.close();
}

async function chords(possible, width) {
  const { browser, page, errors } = await open('chords.wav', width);
  await page.goto(URL);
  await page.waitForSelector('[data-notebook]', { timeout: 60000 });
  await page.click('button.mode:has(.mode-name:text-is("Chords"))');
  await page.waitForSelector('button.listen');
  if (possible) await page.click('button.toggle');
  await page.click('button.listen');
  const seen = [];
  let ghosts = 0;
  let options = 0;
  for (let i = 0; i < 28; i++) {
    await page.waitForTimeout(500);
    const symbol = await page.$eval('.display .symbol', (e) => e.textContent.trim()).catch(() => '');
    if (symbol && symbol !== '—' && seen[seen.length - 1] !== symbol) seen.push(symbol);
    ghosts = Math.max(ghosts, (await page.$$('.keyboard .ghost')).length);
    options = Math.max(options, (await page.$$('.possible .option')).length);
    if (i === 12) await shot(page, `chords-${possible ? 'possible' : 'plain'}`);
  }
  const tag = possible ? 'possible chords' : 'chords';
  expect(['C', 'Am7', 'F/A', 'G7'].every((c, i) => seen[i] === c), `${tag}: C, Am7, F/A, G7 named in turn (${seen.join(' ')})`);
  if (possible) {
    expect(seen[seen.length - 1] === 'C–E', `${tag}: two keys are shown as an interval (${seen[seen.length - 1]})`);
    expect(options >= 3 && ghosts >= 1, `${tag}: chords they could become, with their missing keys outlined (${options} chords, ${ghosts} keys)`);
  } else {
    expect(seen[seen.length - 1] === 'G7', `${tag}: two keys do not replace the chord shown (${seen[seen.length - 1]})`);
    expect(options === 0, `${tag}: no possible chords while the toggle is off`);
  }
  const bars = await page.$eval('.score-card .score', (e) => (e.dataset.abc || '').split('\n').filter((l) => l.startsWith('[V:RH]')).join('').split('|').length - 1);
  expect(bars >= 4, `${tag}: the chords are written a bar each (${bars} bars)`);
  const fingers = await page.$$eval('.keyboard .finger-number', (els) => els.length);
  expect(fingers >= 2, `${tag}: finger numbers on the chord's keys`);
  expect(errors.length === 0, `${tag}: no page errors (${errors.join(' | ')})`);
  await browser.close();
}

(async () => {
  await home();
  await leftHand('beat', 390);
  await leftHand('free', 820);
  await chords(false, 390);
  await chords(true, 820);
  console.log(failures ? `${failures} failed` : 'all passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
