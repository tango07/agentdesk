// Speech-to-text service tests. They need the optional @huggingface/transformers package and (once) a network
// connection to download the 42 MB model, so they are skipped when either is missing.
//   STT_SAMPLE=/path/to/16k-mono-float32.raw  also checks real speech (expects "country" in the text).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SttService, MODELS } = require('../src/stt');

(async () => {
  // ---- no model needed ----
  const cacheDir = process.env.STT_CACHE || path.join(os.tmpdir(), 'agentdesk-stt-test-cache');
  const svc = new SttService({ cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'stt-empty-')) });
  assert.strictEqual(svc.info('nonsense').key, 'fast', 'unknown model falls back to the default');
  assert.strictEqual(svc.info('fast').downloaded, false);
  assert.strictEqual(svc.info('fast').mb, MODELS.fast.mb);
  await assert.rejects(svc.transcribe(new Float32Array(16000 * 61)), /too long/);
  assert.strictEqual(await svc.transcribe(new Float32Array(0)), '', 'empty audio is not an error');
  svc.dispose();

  // a missing worker file / crashed worker rejects instead of hanging
  const bad = new SttService({ cacheDir, workerPath: path.join(os.tmpdir(), 'no-such-worker.js') });
  await assert.rejects(Promise.race([bad.load('fast'), new Promise((_, r) => setTimeout(() => r(new Error('hung')), 5000))]));
  bad.dispose();

  // ---- real model ----
  try { require.resolve('@huggingface/transformers'); } catch { console.log('STT tests passed (model test skipped: @huggingface/transformers not installed)'); return; }
  const real = new SttService({ cacheDir });
  const progress = [];
  real.onProgress = (p) => progress.push(p);
  try {
    await real.load('fast');
  } catch (e) {
    if (/fetch|network|ENOTFOUND|EAI_AGAIN|getaddrinfo|Could not locate|Unauthorized|offline/i.test(e.message)) {
      console.log('STT tests passed (model test skipped: no network for the model download: ' + e.message.slice(0, 60) + ')');
      real.dispose();
      return;
    }
    throw e;
  }
  assert(real.info('fast').loaded && real.info('fast').downloaded);
  const text = await real.transcribe(new Float32Array(16000 * 2));   // 2 s of silence: must run and return a string
  assert.strictEqual(typeof text, 'string');
  if (process.env.STT_SAMPLE) {
    const b = fs.readFileSync(process.env.STT_SAMPLE);
    const speech = await real.transcribe(new Float32Array(b.buffer, b.byteOffset, b.length / 4));
    assert(/country/i.test(speech), 'speech recognised: ' + speech);
    console.log('  sample ->', speech);
  }
  // two requests at once are both answered
  const [a, c] = await Promise.all([real.transcribe(new Float32Array(16000)), real.transcribe(new Float32Array(16000))]);
  assert(typeof a === 'string' && typeof c === 'string');
  real.dispose();
  console.log('STT tests passed (real model ran' + (progress.length ? ', with download progress' : ', from cache') + ')');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
