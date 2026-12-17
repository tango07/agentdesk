// On-device speech-to-text (Whisper). Audio never leaves the computer; the only network use is the one-time
// model download from huggingface.co. The model runs in a worker thread (src/stt-worker.js).
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');

// 8-bit quantized English models. Sizes are what gets downloaded.
const MODELS = {
  fast: { id: 'Xenova/whisper-tiny.en', label: 'Fast', mb: 42, files: ['encoder_model_quantized.onnx', 'decoder_model_merged_quantized.onnx'] },
  accurate: { id: 'Xenova/whisper-base.en', label: 'Accurate', mb: 80, files: ['encoder_model_quantized.onnx', 'decoder_model_merged_quantized.onnx'] },
};
const DEFAULT_MODEL = 'fast';
const MAX_SECONDS = 60;   // refuse absurdly long clips

class SttService {
  constructor({ cacheDir, workerPath = path.join(__dirname, 'stt-worker.js'), allowDownload = true }) {
    this.cacheDir = cacheDir;
    this.workerPath = workerPath;
    this.allowDownload = allowDownload;
    this.worker = null;
    this.nextId = 1;
    this.pending = new Map();   // id -> { resolve, reject }
    this.onProgress = null;     // (info) => void
    this.loaded = new Set();    // model keys that finished loading in this worker
  }

  modelKey(key) { return MODELS[key] ? key : DEFAULT_MODEL; }

  /** Are the model files already on disk (so no download is needed)? */
  isDownloaded(key) {
    const m = MODELS[this.modelKey(key)];
    const dir = path.join(this.cacheDir, ...m.id.split('/'), 'onnx');
    return m.files.every((f) => { try { return fs.statSync(path.join(dir, f)).size > 1024; } catch { return false; } });
  }

  info(key) {
    const k = this.modelKey(key);
    return { key: k, label: MODELS[k].label, mb: MODELS[k].mb, downloaded: this.isDownloaded(k), loaded: this.loaded.has(k) };
  }

  _worker() {
    if (this.worker) return this.worker;
    const w = new Worker(this.workerPath, { workerData: { cacheDir: this.cacheDir, allowDownload: this.allowDownload } });
    w.on('message', (m) => {
      if (m.type === 'progress') { if (this.onProgress) this.onProgress(m); return; }
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.ok) p.resolve(m); else p.reject(new Error(m.error || 'Speech engine failed'));
    });
    const died = (err) => {
      if (this.worker === w) { this.worker = null; this.loaded.clear(); }
      for (const [, p] of this.pending) p.reject(err instanceof Error ? err : new Error('The speech engine stopped unexpectedly.'));
      this.pending.clear();
    };
    w.on('error', died);
    w.on('exit', () => died(new Error('The speech engine stopped unexpectedly.')));
    this.worker = w;
    return w;
  }

  _request(msg, transfer) {
    const w = this._worker();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      w.postMessage({ id, ...msg }, transfer || []);
    });
  }

  /** Download (first time) and load the model into memory. */
  async load(key) {
    const k = this.modelKey(key);
    await this._request({ type: 'load', model: MODELS[k].id });
    this.loaded.add(k);
    return this.info(k);
  }

  /** samples: Float32Array of mono 16 kHz audio. Resolves to the recognised text. */
  async transcribe(samples, key) {
    const k = this.modelKey(key);
    if (!(samples instanceof Float32Array)) samples = new Float32Array(samples);
    if (samples.length === 0) return '';
    if (samples.length > 16000 * MAX_SECONDS) throw new Error('That recording is too long to transcribe.');
    const copy = samples.slice();   // own buffer: it is transferred to the worker
    const r = await this._request({ type: 'transcribe', model: MODELS[k].id, audio: copy.buffer }, [copy.buffer]);
    this.loaded.add(k);
    return r.text;
  }

  dispose() {
    if (this.worker) { const w = this.worker; this.worker = null; this.loaded.clear(); w.terminate(); }
  }
}

module.exports = { SttService, MODELS, DEFAULT_MODEL };
