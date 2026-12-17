// Voice: dictation (click the mic, talk, the text lands in the box) and hands-free conversation
// (you talk, it sends, the reply is spoken, then it listens again).
//
//   createVoice(deps) is the controller (testable: every outside thing is injected).
//   The bottom of this file wires it to the real microphone, the browser's speech engine and the page.
//
// Flow in hands-free:  listening -> hearing -> transcribing -> working (the agent runs) -> speaking -> listening
// While it is working or speaking the microphone is ignored, so the assistant never hears itself.
(function (root) {
  function createVoice(d) {
    const V = d.core;
    const PRE_ROLL_MS = 300;       // keep a little audio from before speech was detected, so first syllables are not clipped
    const AFTER_SPEECH_MS = 350;   // let the room go quiet before listening again

    let state = 'off';             // off | preparing | listening | hearing | transcribing | working | speaking | error
    let mode = null;               // 'dictate' | 'handsfree'
    let generation = 0;            // bumped on every start/stop so late async results from an old session are ignored
    let stopMic = null;
    let vad = new V.VAD();
    let preRoll = [];
    let preRollMs = 0;
    let utter = null;
    let speaking = null;
    let settings = { voiceSpeak: true, voiceRate: 1, voiceName: '' };

    const set = (s, detail = {}) => { state = s; d.ui.setState(s, { mode, ...detail }); };
    const frameMs = (f) => (f.samples.length / f.rate) * 1000;

    async function refreshSettings() {
      try { settings = { ...settings, ...(await d.getSettings()) }; } catch { /* keep defaults */ }
    }

    function fail(text, action) {
      if (stopMic) { try { stopMic(); } catch {} stopMic = null; }
      cancelSpeech();
      utter = null;
      mode = null;
      generation++;
      set('error', { text, action: action || null });
      return false;
    }

    function micBlocked() {
      return fail('Microphone access is turned off for AgentDesk. Allow it in System Settings → Privacy & Security → Microphone, then try again.', 'mic-settings');
    }

    function micErrorText(e) {
      const name = e && e.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') return null;           // handled as "blocked"
      if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found. Plug one in or choose one in your system sound settings.';
      if (name === 'NotReadableError') return 'The microphone is busy (another app may be using it).';
      return 'Could not start the microphone: ' + ((e && e.message) || e);
    }

    // Microphone permission, then the speech model (asks before downloading).
    async function ensureReady(gen) {
      set('preparing', { text: 'Checking the microphone…' });
      let st;
      try { st = await d.api.status(); } catch (e) { return fail('Voice is not available: ' + ((e && e.message) || e)); }
      if (gen !== generation) return false;
      if (st.mic === 'denied' || st.mic === 'restricted') return micBlocked();
      let mic;
      try { mic = await d.api.mic(); } catch { mic = st.mic; }
      if (gen !== generation) return false;
      if (mic === 'denied' || mic === 'restricted') return micBlocked();
      if (!st.model.loaded) {
        set('preparing', { text: st.model.downloaded ? 'Loading the speech model…' : 'Downloading the speech model…', progress: st.model.downloaded ? null : 0 });
        const r = await d.api.prepare();
        if (gen !== generation) return false;
        if (r && r.cancelled) { stop(); return false; }
        if (!r || !r.ok) return fail((r && r.error) || 'Speech recognition could not start.');
      }
      return true;
    }

    async function start(newMode) {
      if (state !== 'off' && state !== 'error') {
        const same = mode === newMode;
        stop();
        if (same) return;               // pressing the active button again turns it off
      }
      await refreshSettings();
      const gen = ++generation;
      mode = newMode;
      if (!(await ensureReady(gen))) return;
      let stopper;
      try { stopper = await d.mic.start(onFrame); }
      catch (e) { const t = micErrorText(e); if (gen === generation) { if (t) fail(t); else micBlocked(); } return; }
      if (gen !== generation) { try { stopper(); } catch {} return; }   // stopped while the microphone was opening
      stopMic = stopper;
      resetListening();
      set('listening');
    }

    function stop() {
      generation++;
      if (stopMic) { try { stopMic(); } catch {} stopMic = null; }
      cancelSpeech();
      utter = null; preRoll = []; preRollMs = 0;
      mode = null;
      set('off');
    }

    function resetListening() {
      vad = new V.VAD();
      utter = null; preRoll = []; preRollMs = 0;
    }

    function backToListening() {
      if (!stopMic || !mode) return;
      resetListening();
      set('listening');
    }

    // ----- microphone frames -----
    function onFrame(f) {
      if (state !== 'listening' && state !== 'hearing') return;   // ignored while transcribing, working or speaking
      const ms = frameMs(f);
      const level = V.rms(f.samples);
      if (d.ui.level) d.ui.level(level);
      let started = false, ended = null, discarded = false;
      for (const e of vad.push({ rms: level, ms })) {
        if (e.type === 'start') started = true;
        else if (e.type === 'end') ended = e;
        else if (e.type === 'discard') discarded = true;
      }
      if (started) {
        utter = { frames: [...preRoll, f], rate: f.rate, preMs: preRollMs };
        set('hearing');
      } else if (utter) {
        utter.frames.push(f);
      } else {
        preRoll.push(f); preRollMs += ms;
        while (preRoll.length > 1 && preRollMs - frameMs(preRoll[0]) >= PRE_ROLL_MS) preRollMs -= frameMs(preRoll.shift());
      }
      if (ended && utter) finishUtterance(ended.speechMs);
      else if (discarded) { utter = null; preRoll = []; preRollMs = 0; if (state === 'hearing') set('listening'); }
    }

    function finishUtterance(speechMs) {
      const u = utter;
      utter = null; preRoll = []; preRollMs = 0;
      const raw = V.concat(u.frames.map((x) => x.samples));
      // drop the trailing silence (keep a short tail so the last word is not cut)
      const keep = Math.min(raw.length, Math.round(((u.preMs + speechMs + 300) / 1000) * u.rate));
      const clip = raw.subarray(0, keep);
      let audio;
      try { audio = V.downsample(clip, u.rate); } catch (e) { return fail('Unsupported microphone sample rate (' + u.rate + ' Hz).'); }
      transcribe(audio, V.peak(clip));
    }

    async function transcribe(audio, peakLevel) {
      const gen = generation;
      set('transcribing');
      let res;
      try { res = await d.api.transcribe(audio); } catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
      if (gen !== generation) return;
      if (!res || !res.ok) { d.ui.note('Could not recognize that: ' + ((res && res.error) || 'unknown error'), 'error'); return backToListening(); }
      const text = String(res.text || '').trim();
      if (V.isLikelyHallucination(text, { peakLevel })) return backToListening();   // silence, a cough, or Whisper inventing "you"
      d.ui.heard(text);
      if (mode === 'dictate') { d.ui.insertText(text); return stop(); }
      if (d.ui.isBusy()) {
        d.ui.insertText(text);
        d.ui.note('Still working on your last request, so I put that in the box instead of sending it.', 'hint');
        return backToListening();
      }
      set('working');
      d.ui.sendText(text);
    }

    // Click the mic while dictating: finish now and transcribe what was said so far.
    function finishDictation() {
      if (mode !== 'dictate') return false;
      if (utter) {
        const ms = utter.frames.reduce((a, f) => a + frameMs(f), 0) - utter.preMs;
        finishUtterance(Math.max(ms, 400));
        return true;
      }
      return false;
    }

    // ----- speaking -----
    function cancelSpeech() {
      if (speaking) { const s = speaking; speaking = null; try { s.cancel(); } catch {} }
    }

    let speakId = 0;
    let skipped = false;
    async function speak(text, after) {
      cancelSpeech();
      if (!text) return after();
      const gen = generation;
      const id = ++speakId;
      skipped = false;
      set('speaking');
      const job = d.speech.speak(V.splitForSpeech(text), { rate: settings.voiceRate, voiceName: settings.voiceName });
      speaking = job;
      await job.done;
      if (gen !== generation || id !== speakId) return;   // stopped, or replaced by something newer to say
      speaking = null;
      if (skipped) { skipped = false; return after(); }   // "skip": carry on at once
      setTimeout(() => { if (gen === generation && id === speakId) after(); }, AFTER_SPEECH_MS);
    }

    // ----- hooks the app calls -----
    function onRunStarted() {            // you typed a message yourself while hands-free was on
      if (mode === 'handsfree' && (state === 'listening' || state === 'hearing')) { utter = null; set('working'); }
    }

    function onRunDone({ stopped, text, error } = {}) {
      if (mode !== 'handsfree') return;
      if (state === 'off' || state === 'error') return;
      if (error || stopped || !text || !settings.voiceSpeak) return backToListening();
      return speak(V.speakableText(text), backToListening);
    }

    function onApproval() {              // approvals stay on-screen clicks: voice must never approve a command
      if (mode !== 'handsfree' || !stopMic) return;
      speak('I need your permission. Please check the screen.', () => { if (mode === 'handsfree') set('working'); });
    }

    function interrupt() {               // "skip speaking"
      if (state === 'speaking') { skipped = true; cancelSpeech(); }
    }

    return {
      startDictation: () => start('dictate'),
      startHandsFree: () => start('handsfree'),
      toggleDictation: () => {
        if (mode === 'dictate' && (state === 'hearing') && finishDictation()) return;
        return start('dictate');
      },
      stop, interrupt, onRunStarted, onRunDone, onApproval, refreshSettings,
      get state() { return state; },
      get mode() { return mode; },
      // exposed for tests
      _onFrame: onFrame,
    };
  }

  root.createVoice = createVoice;

  // ---------- real wiring (skipped in tests) ----------
  if (typeof document === 'undefined' || !root.api || root.__VOICE_NO_AUTO) return;
  const $ = (id) => document.getElementById(id);
  const core = root.VoiceCore;

  // Microphone -> frames of mono Float32 samples. Echo cancellation and noise suppression are the browser's own.
  const realMic = {
    async start(onFrame) {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      const ctx = new (root.AudioContext || root.webkitAudioContext)();
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      const mute = ctx.createGain();      // the processor only runs while connected to the output; keep it silent
      mute.gain.value = 0;
      proc.onaudioprocess = (e) => onFrame({ samples: new Float32Array(e.inputBuffer.getChannelData(0)), rate: ctx.sampleRate });
      src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
      return () => {
        try { proc.onaudioprocess = null; src.disconnect(); proc.disconnect(); mute.disconnect(); } catch {}
        stream.getTracks().forEach((t) => t.stop());
        ctx.close().catch(() => {});
      };
    },
  };

  // The browser's speech engine, which uses the voices installed on the computer.
  const realSpeech = {
    speak(pieces, { rate, voiceName } = {}) {
      const synth = root.speechSynthesis;
      let finish;
      const done = new Promise((r) => { finish = r; });
      let cancelled = false;
      synth.cancel();
      const voice = core.pickVoice(synth.getVoices(), voiceName);
      pieces.forEach((p, i) => {
        const u = new root.SpeechSynthesisUtterance(p);
        if (voice) { u.voice = voice; u.lang = voice.lang; }
        u.rate = rate || 1;
        if (i === pieces.length - 1) { u.onend = () => finish(); }
        u.onerror = () => { if (cancelled || i === pieces.length - 1) finish(); };
        synth.speak(u);
      });
      if (!pieces.length) finish();
      return { done, cancel() { cancelled = true; synth.cancel(); finish(); } };
    },
  };

  const bar = $('voice-bar');
  const barText = $('voice-state');
  const barHeard = $('voice-heard');
  const dot = $('voice-dot');
  const barSkip = $('voice-skip');
  const barSettings = $('voice-mic-settings');
  let heardTimer = null;

  const LABELS = {
    listening: { dictate: 'Listening… speak, then pause', handsfree: 'Listening — just talk' },
    hearing: 'Hearing you…', transcribing: 'Transcribing…', working: 'Working on it…', speaking: 'Speaking…',
  };

  const voice = createVoice({
    core,
    api: {
      status: () => root.api.voiceStatus(),
      mic: () => root.api.voiceMic(),
      prepare: () => root.api.voicePrepare(),
      transcribe: (audio) => root.api.voiceTranscribe(audio),
    },
    mic: realMic,
    speech: realSpeech,
    getSettings: () => root.api.getSettings(),
    ui: {
      setState(state, info) {
        const on = state !== 'off';
        bar.classList.toggle('hidden', !on);
        bar.dataset.state = state;
        $('mic-btn').classList.toggle('on', info.mode === 'dictate' && on);
        $('talk-btn').classList.toggle('on', info.mode === 'handsfree' && on);
        let text = state === 'listening' ? LABELS.listening[info.mode] : (LABELS[state] || info.text || '');
        if (state === 'preparing' || state === 'error') text = info.text || '';
        if (state === 'preparing' && typeof info.progress === 'number') text += ' ' + Math.round(info.progress) + '%';
        barText.textContent = text;
        barSkip.classList.toggle('hidden', state !== 'speaking');
        barSettings.classList.toggle('hidden', !(state === 'error' && info.action === 'mic-settings'));
        if (state !== 'hearing' && state !== 'listening') dot.style.transform = '';
        if (state === 'off') barHeard.textContent = '';
      },
      level(l) { dot.style.transform = 'scale(' + (1 + Math.min(l * 9, 0.9)).toFixed(2) + ')'; },
      heard(text) {
        barHeard.textContent = '“' + (text.length > 90 ? text.slice(0, 90) + '…' : text) + '”';
        clearTimeout(heardTimer);
        heardTimer = setTimeout(() => { barHeard.textContent = ''; }, 6000);
      },
      note: (t, cls) => addNote(t, cls),
      isBusy: () => running,
      insertText(text) {
        const el = $('input');
        el.value = (el.value && !/\s$/.test(el.value) ? el.value + ' ' : el.value) + text;
        autosize();
        if (!el.disabled) el.focus();
      },
      sendText(text) { $('input').value = text; autosize(); sendMessage(); },
    },
  });
  root.voice = voice;

  root.api.onVoiceProgress((p) => {
    if (bar.dataset.state === 'preparing' && typeof p.progress === 'number') {
      barText.textContent = 'Downloading the speech model… ' + Math.round(p.progress) + '%';
    }
  });

  $('mic-btn').onclick = () => voice.toggleDictation();
  $('talk-btn').onclick = () => voice.startHandsFree();
  $('voice-end').onclick = () => voice.stop();
  barSkip.onclick = () => voice.interrupt();
  barSettings.onclick = () => root.api.voiceOpenMicSettings();
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && voice.state === 'speaking') { e.preventDefault(); voice.interrupt(); } });

  // ----- Settings > Voice -----
  async function paintVoiceSettings() {
    const s = await root.api.getSettings();
    const st = await root.api.voiceStatus();
    document.querySelectorAll('#voice-model-seg button').forEach((b) => {
      const m = st.models.find((x) => x.key === b.dataset.voiceModel);
      b.classList.toggle('on', b.dataset.voiceModel === (s.voiceModel || 'fast'));
      if (m) b.textContent = m.label + ' · ' + m.mb + ' MB' + (m.downloaded ? ' ✓' : '');
    });
    document.querySelectorAll('#voice-rate-seg button').forEach((b) => b.classList.toggle('on', Number(b.dataset.voiceRate) === Number(s.voiceRate || 1)));
    $('voice-speak').checked = s.voiceSpeak !== false;
    paintVoiceList(s.voiceName || '');
  }

  function paintVoiceList(selected) {
    const list = $('voice-list');
    const voices = (root.speechSynthesis ? root.speechSynthesis.getVoices() : []).filter((v) => /^en/i.test(v.lang)).slice(0, 14);
    list.textContent = '';
    const row = (label, name) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'voice-row' + (name === selected ? ' on' : '');
      b.textContent = label;
      b.onclick = async () => {
        await root.api.setSettings({ voiceName: name });
        paintVoiceList(name);
        voice.refreshSettings();
        previewVoice(name);
      };
      list.appendChild(b);
    };
    row('Best available (automatic)', '');
    voices.forEach((v) => row(v.name + ' · ' + v.lang, v.name));
  }

  async function previewVoice(name) {
    const s = await root.api.getSettings();
    realSpeech.speak(['Hi, this is how I will sound.'], { rate: s.voiceRate || 1, voiceName: name == null ? s.voiceName : name });
  }

  document.querySelectorAll('#voice-model-seg button').forEach((b) => {
    b.onclick = async () => { await root.api.setSettings({ voiceModel: b.dataset.voiceModel }); paintVoiceSettings(); };
  });
  document.querySelectorAll('#voice-rate-seg button').forEach((b) => {
    b.onclick = async () => { await root.api.setSettings({ voiceRate: Number(b.dataset.voiceRate) }); paintVoiceSettings(); voice.refreshSettings(); };
  });
  $('voice-speak').onchange = async (e) => { await root.api.setSettings({ voiceSpeak: e.target.checked }); voice.refreshSettings(); };
  $('voice-test').onclick = () => previewVoice();
  if (root.speechSynthesis) root.speechSynthesis.addEventListener('voiceschanged', () => { if (!$('settings').classList.contains('hidden')) paintVoiceSettings(); });
  root.paintVoiceSettings = paintVoiceSettings;   // called when the Settings dialog opens
})(typeof window !== 'undefined' ? window : globalThis);
