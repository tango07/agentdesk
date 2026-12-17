// Voice: the pure parts (no DOM, no Electron), so they can be unit-tested in plain Node.
// Browser: window.VoiceCore.  Node: require('./voice-core').
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VoiceCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const TARGET_RATE = 16000;   // what Whisper expects

  // ---------- audio helpers ----------
  function rms(samples) {
    if (!samples.length) return 0;
    let s = 0;
    for (let i = 0; i < samples.length; i++) s += samples[i] * samples[i];
    return Math.sqrt(s / samples.length);
  }

  function peak(samples) {
    let p = 0;
    for (let i = 0; i < samples.length; i++) { const a = Math.abs(samples[i]); if (a > p) p = a; }
    return p;
  }

  // Box-filter downsample (averaging avoids aliasing well enough for speech). Mic rates are usually 44.1k/48k.
  function downsample(samples, fromRate, toRate = TARGET_RATE) {
    if (fromRate === toRate) return samples;
    if (fromRate < toRate) throw new Error('Cannot upsample ' + fromRate + ' to ' + toRate);
    const ratio = fromRate / toRate;
    const out = new Float32Array(Math.floor(samples.length / ratio));
    for (let i = 0; i < out.length; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(Math.floor((i + 1) * ratio), samples.length);
      let sum = 0;
      for (let j = start; j < end; j++) sum += samples[j];
      out[i] = sum / Math.max(1, end - start);
    }
    return out;
  }

  function concat(chunks) {
    let n = 0;
    for (const c of chunks) n += c.length;
    const out = new Float32Array(n);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  }

  // ---------- voice activity detection ----------
  // Feed it one {rms, ms} per audio frame. It reports when speech starts and ends, using a noise floor that
  // adapts to the room, so a fan or keyboard does not count as speech.
  //   events: 'start'            speech began (the caller should keep a little audio from just before it)
  //           'end'  {speechMs}  speech finished: you stopped talking for endSilenceMs
  //           'discard'          a short blip (cough, click): not worth transcribing
  class VAD {
    constructor(o = {}) {
      this.minThreshold = o.minThreshold == null ? 0.012 : o.minThreshold;   // never trigger below this level
      this.factor = o.factor || 3;                  // speech must be this many times louder than the room
      this.startMs = o.startMs == null ? 120 : o.startMs;
      this.endSilenceMs = o.endSilenceMs == null ? 1100 : o.endSilenceMs;
      this.minSpeechMs = o.minSpeechMs == null ? 350 : o.minSpeechMs;
      this.maxSpeechMs = o.maxSpeechMs == null ? 28000 : o.maxSpeechMs;   // Whisper works in 30 s windows
      this.reset();
    }
    reset() {
      this.floor = 0.004;
      this.inSpeech = false;
      this.loudMs = 0;
      this.quietMs = 0;
      this.speechMs = 0;
    }
    get threshold() { return Math.max(this.minThreshold, this.floor * this.factor); }
    push({ rms: level, ms }) {
      const events = [];
      if (!this.inSpeech) {
        if (level > this.threshold) {
          this.loudMs += ms;
          if (this.loudMs >= this.startMs) {
            this.inSpeech = true;
            this.speechMs = this.loudMs;
            this.quietMs = 0;
            events.push({ type: 'start' });
          }
        } else {
          this.loudMs = 0;
          // learn the room: slow moving average of what "quiet" looks like
          this.floor = this.floor * 0.97 + level * 0.03;
        }
      } else {
        this.speechMs += ms;
        if (level < this.threshold * 0.6) this.quietMs += ms; else this.quietMs = 0;   // hysteresis: dips mid-word do not end it
        if (this.quietMs >= this.endSilenceMs || this.speechMs >= this.maxSpeechMs) {
          const spoken = this.speechMs - this.quietMs;
          this.inSpeech = false;
          this.loudMs = 0;
          this.quietMs = 0;
          this.speechMs = 0;
          events.push(spoken >= this.minSpeechMs ? { type: 'end', speechMs: spoken } : { type: 'discard' });
        }
      }
      return events;
    }
  }

  // ---------- what Whisper makes up when there is nothing to hear ----------
  const ALWAYS_NOISE = new Set(['you', 'bye', 'bye bye', 'the end', 'so', 'uh', 'um', 'hmm', 'mm', 'oh', 'ah', 'huh']);
  const QUIET_NOISE = new Set(['thank you', 'thanks', 'thanks for watching', 'thank you for watching', 'okay', 'ok', 'yeah']);

  function isLikelyHallucination(text, { peakLevel = 1 } = {}) {
    const raw = String(text || '').trim();
    if (!raw) return true;
    if (/^[\[(*♪].*[\])*♪]$/.test(raw)) return true;                  // [BLANK_AUDIO], (music), *sigh*
    const norm = raw.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!norm) return true;
    if (ALWAYS_NOISE.has(norm)) return true;
    if (QUIET_NOISE.has(norm) && peakLevel < 0.05) return true;       // a real, clear "thank you" is allowed through
    const words = norm.split(' ');
    if (words.length >= 6 && new Set(words).size <= 2) return true;   // "the the the the the the"
    return false;
  }

  // ---------- text to speak ----------
  // Replies are written for the eye: code, tables, links. Speak the human part, and point at the screen for the rest.
  function speakableText(markdown, { max = 900 } = {}) {
    let s = String(markdown || '');
    let hadCode = false;
    s = s.replace(/```[\s\S]*?(```|$)/g, () => { hadCode = true; return '\n(code omitted)\n'; });
    s = s.replace(/<[^>]+>/g, ' ');                                           // stray HTML
    s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');                           // images
    s = s.replace(/\[([^\]]+)\]\((?:[^)]*)\)/g, '$1');                        // links: keep the words
    s = s.replace(/https?:\/\/\S+/g, 'a link');
    s = s.replace(/`([^`\n]+)`/g, '$1');
    s = s.replace(/^\s{0,3}#{1,6}\s*/gm, '');
    s = s.replace(/(\*\*|__)(.*?)\1/g, '$2').replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1$2').replace(/(^|\W)_([^_\n]+)_(?=\W|$)/g, '$1$2');
    s = s.replace(/^\s*>\s?/gm, '');
    s = s.replace(/^\s*[-*+]\s+/gm, '').replace(/^\s*\d+[.)]\s+/gm, '');      // list markers
    s = s.replace(/^\s*\|?[\s:|-]{3,}\|?\s*$/gm, '');                          // table rules
    s = s.replace(/\|/g, ', ');
    s = s.replace(/\(code omitted\)(\s*\(code omitted\))+/g, '(code omitted)');
    s = s.replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '. ').replace(/\n/g, '. ');
    s = s.replace(/\.(\s*\.)+/g, '.').replace(/\s+\./g, '.').replace(/([,;:])\s*\./g, '.').trim();
    s = s.replace(/\(code omitted\)\.?/g, 'The code is on screen.').replace(/(The code is on screen\.\s*){2,}/g, 'The code is on screen. ');
    s = s.replace(/^[.\s]+/, '');
    if ((!s || s === 'The code is on screen.') && hadCode) return 'I put the code on screen.';
    if (s.length > max) {
      const cut = s.slice(0, max);
      const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
      s = (stop > max * 0.5 ? cut.slice(0, stop + 1) : cut.replace(/\s+\S*$/, '') + '…') + ' The rest is on screen.';
    }
    return s.trim();
  }

  // The browser's speech engine drops long utterances (and cannot be interrupted mid-sentence cleanly),
  // so speak in sentence-sized pieces.
  function splitForSpeech(text, maxLen = 220) {
    const sentences = String(text || '').split(/(?<=[.!?…])\s+/).map((x) => x.trim()).filter(Boolean);
    const out = [];
    for (let sent of sentences) {
      while (sent.length > maxLen) {
        let at = sent.lastIndexOf(', ', maxLen - 2);       // a piece is sent.slice(0, at + 1): at most maxLen - 1 characters
        if (at < maxLen * 0.4) at = sent.lastIndexOf(' ', maxLen - 1);
        if (at < 1) at = maxLen - 1;
        out.push(sent.slice(0, at + 1).trim());
        sent = sent.slice(at + 1).trim();
      }
      if (sent) out.push(sent);
    }
    return out;
  }

  // ---------- choosing a voice ----------
  // `voices` are SpeechSynthesisVoice-like objects ({ name, lang, localService, default }).
  // The chosen name wins; otherwise the nicest English voice that is installed on the computer.
  const NICE = /\b(premium|enhanced|natural|neural)\b/i;
  const GOOD_NAMES = /^(samantha|ava|allison|daniel|karen|moira|tessa|serena|oliver|zoe|aaron|nicky)\b/i;
  function pickVoice(voices, wanted, lang = 'en') {
    const list = Array.from(voices || []);
    if (!list.length) return null;
    if (wanted) { const hit = list.find((v) => v.name === wanted); if (hit) return hit; }
    const en = list.filter((v) => String(v.lang || '').toLowerCase().startsWith(lang));
    const pool = en.length ? en : list;
    return pool.find((v) => NICE.test(v.name) && v.localService !== false)
      || pool.find((v) => GOOD_NAMES.test(v.name) && v.localService !== false)
      || pool.find((v) => v.default && en.includes(v))
      || pool.find((v) => v.localService !== false)
      || pool[0];
  }

  return { TARGET_RATE, rms, peak, downsample, concat, VAD, isLikelyHallucination, speakableText, splitForSpeech, pickVoice };
});
