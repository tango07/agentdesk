// Persistence: settings, encrypted API key, conversations, projects (all under Electron userData).
let electron = {};
try { electron = require('electron'); } catch { /* plain node (tests) */ }
const { app, safeStorage } = electron;
const fs = require('fs');
const path = require('path');

let baseDir = null;                       // tests can point the store at a temp folder
const dir = () => baseDir || app.getPath('userData');
const convoDir = () => path.join(dir(), 'conversations');

// A missing file gives the fallback. A file that exists but is corrupt (crash mid-write, disk full) is
// recovered from the last good copy (`<file>.bak`) when there is one.
function readJSON(file, fallback) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return fallback; }
  try { return JSON.parse(text); } catch { /* corrupt: try the backup */ }
  try { return JSON.parse(fs.readFileSync(file + '.bak', 'utf8')); } catch { return fallback; }
}

// Atomic write: the data goes to a temp file first and is renamed over the real one, so a crash or
// power loss leaves either the old file or the new one, never half of each. The previous good version
// is kept as `<file>.bak`.
function writeJSON(file, value, { backup = true } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, JSON.stringify(value, null, 2));
    try { fs.fsyncSync(fd); } catch { /* not supported everywhere */ }
  } finally { fs.closeSync(fd); }
  try {
    if (backup) {
      try { JSON.parse(fs.readFileSync(file, 'utf8')); fs.copyFileSync(file, file + '.bak'); } catch { /* no good previous version */ }
    }
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}

const DEFAULTS = { voiceModel: 'fast', voiceSpeak: true, voiceRate: 1, voiceName: '', model: 'claude-sonnet-5-5', maxTokens: 16000, workspace: '', folders: [], disabledPlugins: [], theme: 'system', disabledSkills: [], deletedBundled: [], disabledConnectors: [] };

function getSettings() {
  const saved = readJSON(path.join(dir(), 'settings.json'), {});
  // One-time migration: the old default of 8192 cut large files off mid-write
  if (saved.maxTokens === 8192 && !saved.tokensV2) {
    saved.maxTokens = DEFAULTS.maxTokens;
    saved.tokensV2 = true;
    try { writeJSON(path.join(dir(), 'settings.json'), saved); } catch {}
  }
  return { ...DEFAULTS, ...saved };
}
function setSettings(patch) {
  const next = { ...getSettings(), ...patch };
  writeJSON(path.join(dir(), 'settings.json'), next);
  return next;
}

// API key: encrypted with the OS keychain via safeStorage
const keyFile = () => path.join(dir(), 'apikey.bin');
function setApiKey(key) {
  fs.mkdirSync(dir(), { recursive: true });
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('OS secure storage is not available; refusing to store the key in plain text.');
  }
  fs.writeFileSync(keyFile(), safeStorage.encryptString(key), { mode: 0o600 });
}
function getApiKey() {
  try {
    return safeStorage.decryptString(fs.readFileSync(keyFile()));
  } catch { return null; }
}
function hasApiKey() { return fs.existsSync(keyFile()); }
function clearApiKey() { try { fs.unlinkSync(keyFile()); } catch {} }

// ---------- conversations ----------
const safeId = (id) => String(id).replace(/[^a-zA-Z0-9_-]/g, '');
const convoFile = (id) => path.join(convoDir(), safeId(id) + '.json');
// Fields the sidebar menu can change. A running chat must not overwrite them when it saves messages.
const META = ['title', 'pinned', 'unread', 'project', 'group', 'archived'];

function listConvos() {
  try {
    return fs.readdirSync(convoDir())
      .filter((f) => f.endsWith('.json'))
      .map((f) => readJSON(path.join(convoDir(), f), null))
      .filter(Boolean)
      .map((c) => ({
        id: c.id, title: c.title, updated: c.updated, agent: c.agent,
        pinned: !!c.pinned, unread: !!c.unread, archived: !!c.archived,
        project: c.project || null, group: c.group || '',
      }))
      .sort((a, b) => b.updated - a.updated);
  } catch { return []; }
}
function getConvo(id) { return readJSON(convoFile(id), null); }

function saveConvo(c) {
  const onDisk = readJSON(convoFile(c.id), null);
  if (onDisk) for (const k of META) if (k in onDisk) c[k] = onDisk[k];   // keep menu changes made during a run
  c.updated = Date.now();
  writeJSON(convoFile(c.id), c);
}

/** Change sidebar metadata without touching messages or the "last updated" order. */
function updateConvo(id, patch) {
  const c = getConvo(id);
  if (!c) return null;
  for (const k of META) if (k in patch) c[k] = patch[k];
  if (patch.project) c.group = '';          // a chat lives in a project or a group, not both
  if (patch.group) c.project = null;
  writeJSON(convoFile(id), c);
  return { id: c.id, title: c.title, pinned: !!c.pinned, unread: !!c.unread, archived: !!c.archived, project: c.project || null, group: c.group || '' };
}
function deleteConvo(id) {
  for (const f of [convoFile(id), convoFile(id) + '.bak']) { try { fs.unlinkSync(f); } catch {} }   // the backup too, or it would come back
}

// ---------- projects: a named set of chats with shared instructions and an optional folder ----------
const projectsFile = () => path.join(dir(), 'projects.json');
function listProjects() { return readJSON(projectsFile(), []); }
function saveProject(p) {
  const all = listProjects();
  const name = String(p.name || '').trim().slice(0, 80);
  if (!name) throw new Error('A project needs a name.');
  const next = {
    id: p.id || 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    name,
    instructions: String(p.instructions || '').slice(0, 20000),
    folder: String(p.folder || ''),
  };
  const i = all.findIndex((x) => x.id === next.id);
  if (i >= 0) all[i] = next; else all.push(next);
  writeJSON(projectsFile(), all);
  return next;
}
function deleteProject(id) {
  writeJSON(projectsFile(), listProjects().filter((p) => p.id !== id));
  for (const c of listConvos()) if (c.project === id) updateConvo(c.id, { project: null });
}

module.exports = {
  getSettings, setSettings, setApiKey, getApiKey, hasApiKey, clearApiKey,
  listConvos, getConvo, saveConvo, updateConvo, deleteConvo,
  listProjects, saveProject, deleteProject,
  _setDir: (d) => { baseDir = d; },
};
