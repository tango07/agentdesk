// Voice tests: the pure core always; the renderer controller (jsdom, fake mic/speech/IPC) when jsdom is available.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const V = require('../renderer/voice-core');

const run = async () => {
  // ---------- audio helpers ----------
  assert.strictEqual(V.rms(new Float32Array(0)), 0);
  assert(Math.abs(V.rms(new Float32Array([0.5, -0.5, 0.5, -0.5])) - 0.5) < 1e-6);
  assert(Math.abs(V.peak(new Float32Array([0.1, -0.7, 0.3])) - 0.7) < 1e-6);
  // 48 kHz -> 16 kHz: a 100 Hz sine keeps its shape and the length is a third
  const sine48 = Float32Array.from({ length: 4800 }, (_, i) => Math.sin((2 * Math.PI * 100 * i) / 48000));
  const sine16 = V.downsample(sine48, 48000);
  assert.strictEqual(sine16.length, 1600);
  assert(Math.abs(V.rms(sine16) - V.rms(sine48)) < 0.02, 'level preserved');
  assert.strictEqual(V.downsample(sine16, 16000), sine16, 'same rate is a no-op');
  assert.strictEqual(V.downsample(new Float32Array(44100), 44100, 16000).length, 16000, '44.1k -> 16k');
  assert.throws(() => V.downsample(new Float32Array(10), 8000));
  assert.deepStrictEqual([...V.concat([new Float32Array([1, 2]), new Float32Array([3])])], [1, 2, 3]);

  // ---------- VAD ----------
  const feed = (vad, level, totalMs, frameMs = 20) => {
    const ev = [];
    for (let t = 0; t < totalMs; t += frameMs) ev.push(...vad.push({ rms: level, ms: frameMs }));
    return ev;
  };
  let vad = new V.VAD();
  assert.deepStrictEqual(feed(vad, 0.003, 2000), [], 'a quiet room is not speech');
  let ev = feed(vad, 0.1, 1000);
  assert.deepStrictEqual(ev.map((e) => e.type), ['start']);
  ev = feed(vad, 0.002, 1500);
  assert.deepStrictEqual(ev.map((e) => e.type), ['end']);
  assert(ev[0].speechMs >= 900 && ev[0].speechMs <= 1100, 'speech length excludes the trailing silence: ' + ev[0].speechMs);
  // a short pause inside a sentence does not end it
  vad = new V.VAD();
  feed(vad, 0.1, 600);
  assert.deepStrictEqual(feed(vad, 0.002, 700), [], '700 ms pause is inside the sentence');
  assert.deepStrictEqual(feed(vad, 0.1, 400), []);
  assert.deepStrictEqual(feed(vad, 0.002, 1200).map((e) => e.type), ['end']);
  // a click or cough is discarded
  vad = new V.VAD();
  ev = feed(vad, 0.2, 140);
  assert.deepStrictEqual(ev.map((e) => e.type), ['start']);
  assert.deepStrictEqual(feed(vad, 0.001, 1300).map((e) => e.type), ['discard']);
  // a noisy-but-steady room (fan, air conditioning) is learned and not mistaken for speech
  const vad2 = new V.VAD();
  feed(vad2, 0.008, 5000);
  assert(vad2.threshold >= 0.012 && vad2.threshold < 0.05, 'threshold ' + vad2.threshold);
  assert.deepStrictEqual(feed(vad2, 0.009, 3000), [], 'steady room noise is not speech');
  // very long speech is cut so it fits Whisper's window
  vad = new V.VAD({ maxSpeechMs: 3000 });
  assert.deepStrictEqual(feed(vad, 0.1, 3500).map((e) => e.type), ['start', 'end', 'start'], 'cut at the limit, and the speech that continues starts a new chunk');

  // ---------- hallucination filter (Whisper says "you" for silence) ----------
  for (const t of ['', '  ', 'you', 'You.', ' Bye. ', '[BLANK_AUDIO]', '(music)', '*sigh*', '♪ ♪', 'the the the the the the the']) {
    assert(V.isLikelyHallucination(t), 'should reject: ' + JSON.stringify(t));
  }
  assert(V.isLikelyHallucination('Thank you.', { peakLevel: 0.01 }), 'faint "thank you" is noise');
  assert(!V.isLikelyHallucination('Thank you.', { peakLevel: 0.3 }), 'clear "thank you" is real');
  for (const t of ['Add a footer to the page', 'what does you mean', 'Run the tests', 'yes please do that']) {
    assert(!V.isLikelyHallucination(t, { peakLevel: 0.3 }), 'should keep: ' + t);
  }

  // ---------- speakable text ----------
  const md = '## Done\n\nI **updated** the file `src/a.js` and read [the docs](https://x.dev/docs).\n\n```js\nconst a = 1;\nconst b = 2;\n```\n\n- first item\n- second item\n\nSee https://example.com/very/long/url for more.';
  const spoken = V.speakableText(md);
  assert(!/[`*#\[\]]/.test(spoken), 'no markdown symbols: ' + spoken);
  assert(!spoken.includes('const a'), 'code is not read out');
  assert(!spoken.includes('https://'), 'URLs are not read out');
  assert(spoken.includes('updated') && spoken.includes('the docs') && spoken.includes('src/a.js') && spoken.includes('first item'));
  assert(/The code is on screen\./.test(spoken));
  assert.strictEqual((spoken.match(/code is on screen/g) || []).length, 1);
  assert.strictEqual(V.speakableText('```js\nx\n```'), 'I put the code on screen.');
  assert.strictEqual(V.speakableText(''), '');
  assert.strictEqual(V.speakableText('| a | b |\n|---|---|\n| 1 | 2 |').includes('---'), false);
  const longText = 'This is a sentence. '.repeat(200);
  const cut = V.speakableText(longText, { max: 300 });
  assert(cut.length < 360 && cut.endsWith('The rest is on screen.') && /sentence\. The rest/.test(cut), cut);
  assert(!V.speakableText('Unclosed fence ```js\nconst a = 1;').includes('const'), 'an unclosed code block is still not read');

  // ---------- sentence splitting for the speech engine ----------
  assert.deepStrictEqual(V.splitForSpeech('One. Two! Three?'), ['One.', 'Two!', 'Three?']);
  const pieces = V.splitForSpeech('word, '.repeat(120).trim() + '.', 100);
  assert(pieces.every((p) => p.length <= 100) && pieces.length > 5, 'long sentence is wrapped');
  assert.strictEqual(pieces.join(' ').replace(/\s+/g, ' ').replace(/,\s*,/g, ',').includes('word'), true);
  assert.deepStrictEqual(V.splitForSpeech(''), []);

  // ---------- voice choice ----------
  const vs = [
    { name: 'Google UK English', lang: 'en-GB', localService: false },
    { name: 'Amelie', lang: 'fr-CA', localService: true },
    { name: 'Alex', lang: 'en-US', localService: true, default: true },
    { name: 'Samantha', lang: 'en-US', localService: true },
    { name: 'Daniel (Enhanced)', lang: 'en-GB', localService: true },
  ];
  assert.strictEqual(V.pickVoice(vs, 'Alex').name, 'Alex', 'the chosen voice wins');
  assert.strictEqual(V.pickVoice(vs, 'Gone').name, 'Daniel (Enhanced)', 'a missing choice falls back; enhanced voices are preferred');
  assert.strictEqual(V.pickVoice(vs.filter((v) => !/Enhanced/.test(v.name))).name, 'Samantha');
  assert.strictEqual(V.pickVoice([{ name: 'Amelie', lang: 'fr-CA', localService: true }]).name, 'Amelie', 'no English voice: use what exists');
  assert.strictEqual(V.pickVoice([]), null);

  console.log('Voice core tests passed');
};
run().catch((e) => { console.error('FAIL', e); process.exit(1); });
