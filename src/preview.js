// Helpers for the side preview panel: classify files, read them safely, save snippets.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { resolveInside } = require('./tools');

const MAX_TEXT = 1024 * 1024;
const KIND = {
  html: 'html', htm: 'html',
  svg: 'svg',
  md: 'markdown', markdown: 'markdown',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image',
  pdf: 'pdf',
};
const SNIPPET_EXT = { html: 'html', htm: 'html', svg: 'svg', md: 'md', markdown: 'md' };

function kindFor(name) {
  const ext = path.extname(name).slice(1).toLowerCase();
  return KIND[ext] || 'text';
}
const hasPreview = (kind) => kind !== 'text';

/**
 * Read a file for the preview panel. The path must be inside one of `roots`
 * (granted folders, plus the temp preview folder) so the UI can't read arbitrary files.
 */
function readPreview(file, roots) {
  try {
    const full = resolveInside(roots, file);
    const st = fs.statSync(full);
    if (!st.isFile()) return { ok: false, error: 'Not a file.' };
    const name = path.basename(full);
    const kind = kindFor(name);
    const out = { ok: true, path: full, name, kind, size: st.size, url: pathToFileURL(full).href, text: '', truncated: false };
    if (kind !== 'image' && kind !== 'pdf') {
      const fd = fs.openSync(full, 'r');
      try {
        const len = Math.min(st.size, MAX_TEXT);
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, 0);
        if (buf.subarray(0, 4096).includes(0)) return { ok: false, error: 'Binary file: no preview available.' };
        out.text = buf.toString('utf8');
        out.truncated = st.size > MAX_TEXT;
      } finally { fs.closeSync(fd); }
    }
    return out;
  } catch (e) {
    return { ok: false, error: /ENOENT/.test(String(e.message)) ? "This file can't be found on your computer. It may have been moved or deleted." : String(e.message || e) };
  }
}

// Save an unsaved code block to a temp file so it can be previewed like a real file.
let counter = 0;
function writeSnippet(content, lang, dir) {
  const ext = SNIPPET_EXT[String(lang || '').toLowerCase()];
  if (!ext) throw new Error('This language has no preview.');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `snippet-${Date.now()}-${counter++}.${ext}`);
  fs.writeFileSync(file, String(content), 'utf8');
  return file;
}

module.exports = { kindFor, hasPreview, readPreview, writeSnippet, SNIPPET_EXT };
