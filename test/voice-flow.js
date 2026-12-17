// The voice controller (renderer/voice.js) with a fake microphone, fake speech engine and fake speech-to-text:
// the whole hands-free loop, dictation, permission problems, and the edge cases around them.
const assert = require('assert');

global.__VOICE_NO_AUTO = true;   // load only the controller, not the page wiring
require('../renderer/voice.js');
const V = require('../renderer/voice-core');
const { createVoice } = global;

const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const RATE = 48000;
const frame = (level) => ({ samples: new Float32Array(960).fill(level), rate: RATE });   // 20 ms

function harness(opts = {}) {
  const h = { states: [], sent: [], inserted: [], notes: [], heard: [], transcribed: [], speech: [], micStopped: false, busy: !!opts.busy, micStarts: 0 };
  let onFrame = null;
  const api = {
    status: async () => ({ mic: opts.mic || 'granted', model: { loaded: opts.loaded !== false, downloaded: opts.downloaded !== false } }),
    mic: async () => opts.micAfter || opts.mic || 'granted',
    prepare: async () => opts.prepare || { ok: true },
    transcribe: async (audio) => {
      h.transcribed.push(audio);
      return opts.transcribe ? opts.transcribe(audio) : { ok: true, text: 'add a footer to the page' };
    },
  };
  const speech = {
    speak(pieces, o) {
      let resolve;
      const done = new Promise((r) => { resolve = r; });
      const job = { pieces, options: o, cancelled: false, done, finish: () => resolve(), cancel() { job.cancelled = true; resolve(); } };
      h.speech.push(job);
      return job;
    },
  };
  const mic = {
    async start(cb) {
      h.micStarts++;
      if (opts.micDelay) await wait(opts.micDelay);
      if (opts.micError) throw opts.micError;
      onFrame = cb;
      return () => { h.micStopped = true; onFrame = null; };
    },
  };
  const ui = {
    setState: (s, info) => h.states.push(s + (info && info.action ? ':' + info.action : '')),
    heard: (t) => h.heard.push(t),
    note: (t, cls) => h.notes.push([t, cls]),
    isBusy: () => h.busy,
    insertText: (t) => h.inserted.push(t),
    sendText: (t) => h.sent.push(t),
    level() {},
  };
  h.voice = createVoice({ core: V, api, mic, speech, ui, getSettings: async () => opts.settings || { voiceSpeak: true, voiceRate: 1, voiceName: '' } });
  h.feed = (level, ms) => { for (let t = 0; t < ms; t += 20) if (onFrame) onFrame(frame(level)); };
  h.say = (ms = 1000) => { h.feed(0.002, 1000); h.feed(0.1, ms); h.feed(0.002, 1400); };   // quiet, a sentence, quiet
  h.last = () => h.states[h.states.length - 1];
  return h;
}

(async () => {
  // ---------- hands-free: the full loop ----------
  let h = harness();
  await h.voice.startHandsFree();
  assert.deepStrictEqual(h.states.slice(0, 2), ['preparing', 'listening'].slice(0, 2));
  assert.strictEqual(h.last(), 'listening');
  assert.strictEqual(h.voice.mode, 'handsfree');
  h.say(1000);
  await wait();
  assert.deepStrictEqual(h.sent, ['add a footer to the page'], 'what you said is sent as a message');
  assert.strictEqual(h.last(), 'working');
  assert.deepStrictEqual(h.heard, ['add a footer to the page']);
  // the clip sent to Whisper: 16 kHz mono, about pre-roll + speech + short tail, never the whole second of trailing silence
  const clip = h.transcribed[0];
  assert(clip instanceof Float32Array);
  const seconds = clip.length / 16000;
  assert(seconds > 1.2 && seconds < 1.9, 'clip length ' + seconds);
  // while it works, the microphone is ignored
  h.say(800);
  await wait();
  assert.strictEqual(h.transcribed.length, 1, 'no listening while the agent is working');
  // the reply arrives: it is spoken (code and markdown removed), then listening resumes
  h.voice.onRunDone({ text: 'Done! I added the **footer**.\n\n```html\n<footer></footer>\n```' });
  assert.strictEqual(h.last(), 'speaking');
  assert.strictEqual(h.speech.length, 1);
  const said = h.speech[0].pieces.join(' ');
  assert(said.includes('Done!') && said.includes('footer') && !said.includes('<footer>') && !said.includes('**'), said);
  h.say(800);                                           // the assistant must not hear itself / you talking over it
  await wait();
  assert.strictEqual(h.transcribed.length, 1, 'no listening while speaking');
  h.speech[0].finish();
  await wait(450);
  assert.strictEqual(h.last(), 'listening', 'back to listening after speaking');
  assert(!h.micStopped, 'the microphone stayed open for the whole conversation');
  // second turn works
  h.say(900);
  await wait();
  assert.strictEqual(h.sent.length, 2);
  // turning it off
  h.voice.stop();
  assert.strictEqual(h.last(), 'off');
  assert(h.micStopped);
  assert.strictEqual(h.voice.mode, null);

  // ---------- skip speaking ----------
  h = harness();
  await h.voice.startHandsFree();
  h.say(800); await wait();
  h.voice.onRunDone({ text: 'A long answer. With several sentences. Keep going.' });
  assert.strictEqual(h.last(), 'speaking');
  h.voice.interrupt();
  await wait();
  assert.strictEqual(h.last(), 'listening', 'skip returns to listening immediately');
  assert(h.speech[0].cancelled);

  // ---------- an approval is announced, never answered by voice ----------
  h = harness();
  await h.voice.startHandsFree();
  h.say(800); await wait();
  h.voice.onApproval({});
  assert.strictEqual(h.last(), 'speaking');
  assert(/permission/i.test(h.speech[0].pieces.join(' ')) && /screen/i.test(h.speech[0].pieces.join(' ')));
  h.speech[0].finish();
  await wait(450);
  assert.strictEqual(h.last(), 'working', 'after the announcement it keeps waiting for your click');
  h.say(800); await wait();
  assert.strictEqual(h.transcribed.length, 1, 'speech is NOT treated as an answer to a permission request');
  assert.strictEqual(h.sent.length, 1);
  // the run finishes while the announcement is still playing: the final answer replaces it and the state is not clobbered
  h = harness();
  await h.voice.startHandsFree();
  h.say(800); await wait();
  h.voice.onApproval({});
  h.voice.onRunDone({ text: 'All done.' });
  assert.strictEqual(h.speech.length, 2);
  assert(h.speech[0].cancelled);
  await wait(450);                                   // longer than the pause after speech: a stale timer would have fired by now
  assert.strictEqual(h.last(), 'speaking', 'still speaking the final answer');
  h.voice.interrupt();                               // skip must reach the speech that is actually playing
  assert(h.speech[1].cancelled, 'skip cancels the current speech, not a stale handle');
  await wait(20);
  assert.strictEqual(h.last(), 'listening');

  // ---------- replies that should not be spoken ----------
  h = harness({ settings: { voiceSpeak: false, voiceRate: 1, voiceName: '' } });
  await h.voice.startHandsFree();
  h.say(800); await wait();
  h.voice.onRunDone({ text: 'Quiet mode answer.' });
  assert.strictEqual(h.speech.length, 0);
  assert.strictEqual(h.last(), 'listening');
  for (const result of [{ error: 'boom' }, { stopped: true, text: 'partial' }, { text: '' }]) {
    h = harness();
    await h.voice.startHandsFree();
    h.say(800); await wait();
    h.voice.onRunDone(result);
    assert.strictEqual(h.speech.length, 0, 'nothing to speak for ' + JSON.stringify(result));
    assert.strictEqual(h.last(), 'listening');
  }
  // voice settings reach the speech engine
  h = harness({ settings: { voiceSpeak: true, voiceRate: 1.2, voiceName: 'Samantha' } });
  await h.voice.startHandsFree();
  h.say(800); await wait();
  h.voice.onRunDone({ text: 'Hello there.' });
  assert.deepStrictEqual(h.speech[0].options, { rate: 1.2, voiceName: 'Samantha' });

  // ---------- noise, blips and Whisper's inventions are not messages ----------
  h = harness({ transcribe: async () => ({ ok: true, text: 'you' }) });
  await h.voice.startHandsFree();
  h.say(800); await wait();
  assert.strictEqual(h.sent.length, 0, '"you" from silence is dropped');
  assert.strictEqual(h.last(), 'listening');
  h = harness();
  await h.voice.startHandsFree();
  h.feed(0.002, 1000); h.feed(0.2, 140); h.feed(0.001, 1400);        // a click
  await wait();
  assert.strictEqual(h.transcribed.length, 0, 'a short blip is never sent for transcription');
  assert.strictEqual(h.last(), 'listening');
  h = harness({ transcribe: async () => ({ ok: false, error: 'engine crashed' }) });
  await h.voice.startHandsFree();
  h.say(800); await wait();
  assert(h.notes.some(([t, c]) => /engine crashed/.test(t) && c === 'error'), 'transcription errors are shown');
  assert.strictEqual(h.last(), 'listening', 'and it keeps listening');

  // ---------- you typed a message yourself, or the agent is busy ----------
  h = harness({ busy: true });
  await h.voice.startHandsFree();
  h.say(800); await wait();
  assert.deepStrictEqual(h.inserted, ['add a footer to the page'], 'busy: the words go into the box instead of interrupting');
  assert.strictEqual(h.sent.length, 0);
  assert.strictEqual(h.last(), 'listening');
  h = harness();
  await h.voice.startHandsFree();
  h.voice.onRunStarted();
  assert.strictEqual(h.last(), 'working');

  // ---------- dictation ----------
  h = harness();
  await h.voice.startDictation();
  assert.strictEqual(h.voice.mode, 'dictate');
  h.say(900); await wait();
  assert.deepStrictEqual(h.inserted, ['add a footer to the page']);
  assert.strictEqual(h.sent.length, 0, 'dictation never sends');
  assert.strictEqual(h.last(), 'off', 'dictation ends after one utterance');
  assert(h.micStopped);
  // click the mic again mid-sentence: finish now
  h = harness();
  await h.voice.startDictation();
  h.feed(0.002, 600); h.feed(0.1, 700);
  assert.strictEqual(h.last(), 'hearing');
  h.voice.toggleDictation();
  await wait();
  assert.strictEqual(h.inserted.length, 1, 'finished early and transcribed what was said so far');
  assert.strictEqual(h.last(), 'off');
  // click the mic while only listening: cancel
  h = harness();
  await h.voice.startDictation();
  h.voice.toggleDictation();
  assert.strictEqual(h.last(), 'off');
  assert(h.micStopped);
  assert.strictEqual(h.transcribed.length, 0);
  // pressing Talk twice turns it off
  h = harness();
  await h.voice.startHandsFree();
  await h.voice.startHandsFree();
  assert.strictEqual(h.last(), 'off');
  // switching from dictation to hands-free
  h = harness();
  await h.voice.startDictation();
  await h.voice.startHandsFree();
  assert.strictEqual(h.voice.mode, 'handsfree');
  assert.strictEqual(h.last(), 'listening');
  assert(h.micStopped, 'the first session closed its microphone');

  // ---------- permissions and hardware ----------
  h = harness({ mic: 'denied' });
  await h.voice.startHandsFree();
  assert.strictEqual(h.last(), 'error:mic-settings', 'blocked microphone offers the settings shortcut');
  assert.strictEqual(h.micStarts, 0);
  h = harness({ mic: 'not-determined', micAfter: 'denied' });
  await h.voice.startDictation();
  assert.strictEqual(h.last(), 'error:mic-settings', 'user said no at the system prompt');
  h = harness({ micError: Object.assign(new Error('x'), { name: 'NotAllowedError' }) });
  await h.voice.startDictation();
  assert.strictEqual(h.last(), 'error:mic-settings');
  h = harness({ micError: Object.assign(new Error('x'), { name: 'NotFoundError' }) });
  await h.voice.startDictation();
  assert.strictEqual(h.last(), 'error');
  // from an error, pressing again retries
  h = harness({ mic: 'denied' });
  await h.voice.startHandsFree();
  await h.voice.startHandsFree();
  assert.strictEqual(h.micStarts, 0);
  assert.strictEqual(h.last(), 'error:mic-settings');
  h.voice.stop();
  assert.strictEqual(h.last(), 'off', 'the error can be dismissed');

  // ---------- the speech model ----------
  h = harness({ loaded: false, downloaded: false, prepare: { ok: false, cancelled: true } });
  await h.voice.startHandsFree();
  assert.strictEqual(h.last(), 'off', 'declining the download just turns voice off');
  assert.strictEqual(h.micStarts, 0);
  h = harness({ loaded: false, prepare: { ok: false, error: 'Could not download the speech model.' } });
  await h.voice.startHandsFree();
  assert.strictEqual(h.last(), 'error');
  assert.strictEqual(h.micStarts, 0);
  h = harness({ loaded: false });
  await h.voice.startHandsFree();
  assert.strictEqual(h.last(), 'listening', 'model downloaded and loaded, then it listens');

  // ---------- stopping at awkward moments ----------
  h = harness({ micDelay: 30 });
  const starting = h.voice.startHandsFree();
  await wait(5);
  h.voice.stop();                                   // while the microphone is still opening
  await starting;
  assert.strictEqual(h.last(), 'off');
  assert(h.micStopped, 'a microphone that opens after you cancelled is closed again');
  h = harness({ transcribe: () => new Promise((r) => setTimeout(() => r({ ok: true, text: 'late words' }), 40)) });
  await h.voice.startHandsFree();
  h.say(800);
  h.voice.stop();                                   // while transcribing
  await wait(80);
  assert.strictEqual(h.sent.length, 0, 'a result that arrives after stopping is ignored');
  assert.strictEqual(h.last(), 'off');
  h.voice.onRunDone({ text: 'late reply' });         // events after stopping do nothing
  assert.strictEqual(h.speech.length, 0);

  console.log('Voice flow tests passed');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
