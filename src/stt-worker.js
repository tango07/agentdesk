// Speech-to-text worker thread. Runs Whisper (via onnxruntime) off the main thread so the UI never freezes.
// Protocol (messages from src/stt.js): { id, type: 'load' | 'transcribe', model, audio? }
// Replies: { id, ok, text? , error? }  and progress: { type: 'progress', model, file, progress }
const { parentPort, workerData } = require('worker_threads');

let tf = null;
const pipes = new Map();   // model id -> Promise<pipeline>

function lib() {
  if (!tf) {
    tf = require('@huggingface/transformers');   // ships a CommonJS build
    tf.env.cacheDir = workerData.cacheDir;
    tf.env.allowLocalModels = false;
    tf.env.allowRemoteModels = workerData.allowDownload !== false;
  }
  return tf;
}

function getPipe(model) {
  if (!pipes.has(model)) {
    const p = lib().pipeline('automatic-speech-recognition', model, {
      dtype: 'q8',   // 8-bit weights: about a quarter of the download, near-identical accuracy
      progress_callback: (p) => {
        if (p && p.status === 'progress') parentPort.postMessage({ type: 'progress', model, file: p.file, progress: p.progress, loaded: p.loaded, total: p.total });
      },
    });
    p.catch(() => pipes.delete(model));   // a failed load (offline) can be retried
    pipes.set(model, p);
  }
  return pipes.get(model);
}

parentPort.on('message', async (m) => {
  try {
    if (m.type === 'load') {
      await getPipe(m.model);
      parentPort.postMessage({ id: m.id, ok: true });
    } else if (m.type === 'transcribe') {
      const asr = await getPipe(m.model);
      const audio = new Float32Array(m.audio);
      const out = await asr(audio, { chunk_length_s: 30, stride_length_s: 5 });
      parentPort.postMessage({ id: m.id, ok: true, text: String((out && out.text) || '').trim() });
    } else {
      parentPort.postMessage({ id: m.id, ok: false, error: 'Unknown request' });
    }
  } catch (e) {
    parentPort.postMessage({ id: m.id, ok: false, error: String((e && e.message) || e) });
  }
});
