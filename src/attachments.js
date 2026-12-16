// Turns uploaded files into Claude API content blocks.
const path = require('path');

const MB = 1024 * 1024;
const LIMITS = { image: 5 * MB, pdf: 32 * MB, text: 300 * 1024 };
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

function looksLikeText(buf) {
  const sample = buf.subarray(0, 8192);
  if (sample.includes(0)) return false;                 // NUL byte => binary
  const s = sample.toString('utf8');
  return !s.includes('�') || s.split('�').length < 4;
}

const safeName = (n) => String(n).replace(/["<>\r\n]/g, '_');

/** Max bytes we will even read for a given file name (checked before reading from disk). */
function maxBytesFor(name) {
  const ext = path.extname(name).toLowerCase();
  if (IMAGE_TYPES[ext]) return LIMITS.image;
  if (ext === '.pdf') return LIMITS.pdf;
  return LIMITS.text;
}

/**
 * Returns { ok:true, kind, blocks } or { ok:false, error }.
 * blocks are API content blocks; a leading marker/wrapper lets the UI show a chip when the chat is reopened.
 */
function buildAttachment(name, buf) {
  const ext = path.extname(name).toLowerCase();
  const label = safeName(name);

  if (IMAGE_TYPES[ext]) {
    if (buf.length > LIMITS.image) return { ok: false, error: `${name}: image is over 5 MB.` };
    return {
      ok: true, kind: 'image',
      blocks: [
        { type: 'text', text: `[Attached file: ${label}]` },
        { type: 'image', source: { type: 'base64', media_type: IMAGE_TYPES[ext], data: buf.toString('base64') } },
      ],
    };
  }
  if (ext === '.pdf') {
    if (buf.length > LIMITS.pdf) return { ok: false, error: `${name}: PDF is over 32 MB.` };
    return {
      ok: true, kind: 'pdf',
      blocks: [
        { type: 'text', text: `[Attached file: ${label}]` },
        { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buf.toString('base64') } },
      ],
    };
  }
  if (buf.length > LIMITS.text) {
    return { ok: false, error: `${name}: text files over 300 KB can't be attached. Grant its folder (Add folder) and ask the assistant to read the relevant parts.` };
  }
  if (!looksLikeText(buf)) {
    return { ok: false, error: `${name}: unsupported file type. Supported: images, PDF and text/code files.` };
  }
  return {
    ok: true, kind: 'text',
    blocks: [{ type: 'text', text: `<attached_file name="${label}">\n${buf.toString('utf8')}\n</attached_file>` }],
  };
}

function folderAttachment(dir) {
  return {
    ok: true, kind: 'folder',
    blocks: [{ type: 'text', text: `[Folder added: ${dir}] You now have access to this folder. Use list_dir/read_file with absolute paths inside it as needed.` }],
  };
}

module.exports = { buildAttachment, folderAttachment, maxBytesFor, LIMITS };
