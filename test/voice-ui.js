// The real voice wiring in the page (buttons, status bar, microphone and speech adapters, Settings > Voice),
// run in jsdom with a fake microphone / speech engine / main process. Skipped when jsdom is not installed
// (it is not an app dependency: run with NODE_PATH pointing at a folder that has it).
const assert = require('assert');
const fs = require('fs');
const path = require('path');

(async () => {
  let JSDOM;
  try { ({ JSDOM } = require('jsdom')); } catch { console.log('Voice UI tests skipped (jsdom not installed)'); return; }

  const read = (f) => fs.readFileSync(path.join(__dirname, '../renderer', f), 'utf8');
  const html = read('index.html').replace(/<script[^>]*><\/script>/g, '').replace(/<link[^>]*>/g, '');
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));
  const $ = (id) => window.document.getElementById(id);

  // ----- fakes -----
  const log = { settings: [], sent: [], notes: [], spoken: [], cancels: 0, mediaConstraints: null, ctxClosed: 0, tracksStopped: 0, transcribed: [], micSettings: 0 };
  let processor = null;
  class FakeCtx {
    constructor() { this.sampleRate = 48000; this.destination = {}; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createScriptProcessor() { processor = { connect() {}, disconnect() {}, onaudioprocess: null }; return processor; }
    createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
    close() { log.ctxClosed++; return Promise.resolve(); }
  }
  window.AudioContext = FakeCtx;
  Object.defineProperty(window.navigator, 'mediaDevices', {
    value: { getUserMedia: async (c) => { log.mediaConstraints = c; return { getTracks: () => [{ stop: () => log.tracksStopped++ }] }; } },
  });
  const voices = [
    { name: 'Alex', lang: 'en-US', localService: true, default: true },
    { name: 'Samantha', lang: 'en-US', localService: true },
    { name: 'Amelie', lang: 'fr-CA', localService: true },
  ];
  let utterances = [];
  window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
  window.speechSynthesis = {
    getVoices: () => voices,
    speak: (u) => { utterances.push(u); log.spoken.push(u.text); },
    cancel: () => { log.cancels++; },
    addEventListener() {},
  };
  let settings = { voiceModel: 'fast', voiceSpeak: true, voiceRate: 1, voiceName: '' };
  let micStatus = 'granted';
  window.api = {
    getSettings: async () => ({ ...settings }),
    setSettings: async (p) => { log.settings.push(p); Object.assign(settings, p); return settings; },
    voiceStatus: async () => ({
      mic: micStatus,
      model: { loaded: true, downloaded: true },
      models: [{ key: 'fast', label: 'Fast', mb: 42, downloaded: true }, { key: 'accurate', label: 'Accurate', mb: 80, downloaded: false }],
    }),
    voiceMic: async () => micStatus,
    voicePrepare: async () => ({ ok: true }),
    voiceTranscribe: async (a) => { log.transcribed.push(a); return { ok: true, text: 'rename the button' }; },
    voiceOpenMicSettings: async () => { log.micSettings++; },
    onVoiceProgress: () => {},
  };
  // what app.js provides to the voice code
  window.eval('var running = false;');
  window.addNote = (t, c) => log.notes.push([t, c]);
  window.autosize = () => {};
  window.sendMessage = () => { log.sent.push($('input').value); $('input').value = ''; };   // like the real one: sending empties the box

  window.eval(read('voice-core.js'));
  window.eval(read('voice.js'));
  assert(window.voice, 'voice controller is created on load');

  const frame = (level) => processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(960).fill(level) } });
  const feed = (level, ms) => { for (let t = 0; t < ms; t += 20) frame(level); };
  const say = () => { feed(0.002, 1000); feed(0.1, 900); feed(0.002, 1400); };
  const barState = () => $('voice-bar').dataset.state;

  // ---------- hands-free ----------
  assert($('voice-bar').classList.contains('hidden'), 'bar hidden until voice is used');
  $('talk-btn').click();
  await wait(30);
  assert(!$('voice-bar').classList.contains('hidden'));
  assert.strictEqual(barState(), 'listening');
  assert(/just talk/i.test($('voice-state').textContent), $('voice-state').textContent);
  assert($('talk-btn').classList.contains('on') && !$('mic-btn').classList.contains('on'));
  assert.strictEqual(log.mediaConstraints.audio.echoCancellation, true, 'echo cancellation requested');
  assert.strictEqual(log.mediaConstraints.audio.noiseSuppression, true);
  assert.strictEqual(log.mediaConstraints.video, undefined, 'never asks for the camera');
  say();
  await wait(20);
  assert(log.transcribed[0] instanceof window.Float32Array || log.transcribed[0].constructor.name === 'Float32Array');
  assert.deepStrictEqual(log.sent, ['rename the button'], 'transcript is put in the box and sent');
  assert.strictEqual(barState(), 'working');
  assert(/rename the button/.test($('voice-heard').textContent), 'shows what it heard');

  window.voice.onRunDone({ text: 'Renamed it. See `src/ui.js`.' });
  assert.strictEqual(barState(), 'speaking');
  assert(!$('voice-skip').classList.contains('hidden'), 'Skip button while speaking');
  assert.deepStrictEqual(log.spoken, ['Renamed it.', 'See src/ui.js.'], 'spoken in sentence-sized pieces, markdown removed');
  assert.strictEqual(utterances[0].voice.name, 'Samantha', 'the nicest installed English voice is chosen automatically');
  $('voice-skip').click();
  await wait(10);
  assert.strictEqual(barState(), 'listening');

  // Esc also skips
  window.voice.onRunDone({ text: 'Another reply.' });
  assert.strictEqual(barState(), 'speaking');
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
  await wait(10);
  assert.strictEqual(barState(), 'listening');

  // End voice
  $('voice-end').click();
  assert($('voice-bar').classList.contains('hidden'));
  assert(!$('talk-btn').classList.contains('on'));
  assert(log.tracksStopped >= 1 && log.ctxClosed >= 1, 'microphone released');

  // ---------- dictation ----------
  log.sent.length = 0;
  $('mic-btn').click();
  await wait(30);
  assert($('mic-btn').classList.contains('on'));
  assert(/pause/i.test($('voice-state').textContent));
  say();
  await wait(20);
  assert.strictEqual($('input').value, 'rename the button', 'dictation fills the box');
  assert.deepStrictEqual(log.sent, [], 'and does not send');
  assert($('voice-bar').classList.contains('hidden'));
  assert(!$('mic-btn').classList.contains('on'));
  // dictating again appends to what is already there
  $('mic-btn').click();
  await wait(30);
  say();
  await wait(20);
  assert.strictEqual($('input').value, 'rename the button rename the button');

  // ---------- microphone blocked ----------
  micStatus = 'denied';
  $('talk-btn').click();
  await wait(30);
  assert.strictEqual(barState(), 'error');
  assert(/System Settings/.test($('voice-state').textContent));
  assert(!$('voice-mic-settings').classList.contains('hidden'));
  $('voice-mic-settings').click();
  assert.strictEqual(log.micSettings, 1);
  $('voice-end').click();
  assert($('voice-bar').classList.contains('hidden'));
  micStatus = 'granted';

  // ---------- Settings > Voice ----------
  await window.paintVoiceSettings();
  const segs = [...window.document.querySelectorAll('#voice-model-seg button')];
  assert(/Fast · 42 MB ✓/.test(segs[0].textContent) && segs[0].classList.contains('on'), segs[0].textContent);
  assert(/Accurate · 80 MB$/.test(segs[1].textContent), 'not downloaded: no tick: ' + segs[1].textContent);
  segs[1].click();
  await wait(10);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(log.settings.pop())), { voiceModel: 'accurate' });
  const rate = [...window.document.querySelectorAll('#voice-rate-seg button')];
  assert(rate[1].classList.contains('on'), 'normal speed selected');
  rate[2].click();
  await wait(10);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(log.settings.pop())), { voiceRate: 1.2 });
  $('voice-speak').checked = false;
  $('voice-speak').dispatchEvent(new window.Event('change'));
  await wait(10);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(log.settings.pop())), { voiceSpeak: false });
  const rows = [...window.document.querySelectorAll('#voice-list .voice-row')];
  assert.deepStrictEqual(rows.map((r) => r.textContent), ['Best available (automatic)', 'Alex · en-US', 'Samantha · en-US'], 'English voices only');
  log.spoken.length = 0;
  rows[2].click();
  await wait(20);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(log.settings.pop())), { voiceName: 'Samantha' });
  assert(log.spoken.some((t) => /how I will sound/.test(t)), 'picking a voice plays a preview');
  assert(window.document.querySelector('#voice-list .voice-row.on').textContent.startsWith('Samantha'));
  // turned-off speech: replies are not read
  log.spoken.length = 0;
  $('talk-btn').click();
  await wait(30);
  say();
  await wait(20);
  window.voice.onRunDone({ text: 'Silent reply.' });
  assert.deepStrictEqual(log.spoken, [], 'speak-replies switched off');
  assert.strictEqual(barState(), 'listening');
  $('voice-end').click();

  console.log('Voice UI tests passed');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
