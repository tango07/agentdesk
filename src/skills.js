// Loads user-defined skills, agents and plugins from ~/.agentdesk
// A plugin is a folder: plugin.json (+ optional skills/, agents/, mcpServers) bundled together.
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = path.join(os.homedir(), '.agentdesk');
const SKILLS_DIR = path.join(HOME, 'skills');
const AGENTS_DIR = path.join(HOME, 'agents');
const PLUGINS_DIR = path.join(HOME, 'plugins');

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2].trim();
    // YAML block scalars: `key: >` (folded) or `key: |` (literal) followed by indented lines
    const block = value.match(/^([>|])[+-]?$/);
    if (block) {
      const parts = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === '')) parts.push(lines[++i].trim());
      value = parts.join(block[1] === '>' ? ' ' : '\n').replace(/\s+/g, block[1] === '>' ? ' ' : '$&').trim();
    } else if (value === '') {
      // `key:` then plain indented continuation lines
      const parts = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) parts.push(lines[++i].trim());
      value = parts.join(' ');
    } else {
      value = value.replace(/^["']|["']$/g, '');
    }
    meta[kv[1]] = value.trim();
  }
  return { meta, body: m[2] };
}

function safeRead(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return null; }
}

// Each installed skill folder may carry a small marker saying where it came from.
// origin: 'anthropic' (bundled or installed from Anthropic's repo) | 'agentdesk' (sample) | 'user' (created/imported)
const SOURCE_FILE = '.agentdesk-source.json';
function readMarker(skillDir) {
  try { return JSON.parse(fs.readFileSync(path.join(skillDir, SOURCE_FILE), 'utf8')); } catch { return {}; }
}

// Skill = folder containing SKILL.md (same layout as Claude skills)
function loadSkills(dir = SKILLS_DIR, source = '') {
  const out = [];
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const text = safeRead(path.join(dir, e.name, 'SKILL.md'));
    if (text == null) continue;
    const { meta, body } = parseFrontmatter(text);
    const marker = readMarker(path.join(dir, e.name));
    out.push({
      name: meta.name || e.name,
      folder: e.name,
      description: meta.description || '',
      dir: path.join(dir, e.name),
      source,                                   // plugin name, or '' for a standalone skill
      origin: marker.source || 'user',
      license: marker.license || '',
      bundled: !!marker.bundled,
      body,
    });
  }
  return out;
}

// Agent = a single .md file; body is its system prompt
function loadAgents(dir = AGENTS_DIR, source = '') {
  const out = [];
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.md')) continue;
    const text = safeRead(path.join(dir, e.name));
    if (text == null) continue;
    const { meta, body } = parseFrontmatter(text);
    out.push({
      name: meta.name || e.name.replace(/\.md$/, ''),
      description: meta.description || '',
      model: meta.model || null,
      source,
      system: body.trim(),
    });
  }
  return out;
}

// ---------- plugins ----------
function readJSON(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

function listPlugins(disabled = [], dir = PLUGINS_DIR) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const pdir = path.join(dir, e.name);
    const manifest = readJSON(path.join(pdir, 'plugin.json')) || {};
    const mcpFile = readJSON(path.join(pdir, '.mcp.json')) || {};
    const name = manifest.name || e.name;
    out.push({
      id: e.name,
      name,
      description: manifest.description || '',
      version: manifest.version || '',
      dir: pdir,
      enabled: !disabled.includes(name),
      skills: loadSkills(path.join(pdir, 'skills'), name),
      agents: loadAgents(path.join(pdir, 'agents'), name),
      mcpServers: manifest.mcpServers || mcpFile.mcpServers || {},
    });
  }
  return out;
}

function loadAllSkills(disabledPlugins = [], disabledSkills = []) {
  const all = loadSkills(SKILLS_DIR, '').filter((s) => !disabledSkills.includes(s.folder));
  for (const p of listPlugins(disabledPlugins)) if (p.enabled) all.push(...p.skills);
  return all;
}

// ---------- creating, editing and removing skills ----------
const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

function skillText({ name, description, body }) {
  // descriptions live on one line in the frontmatter (the loader reads `key: value` lines)
  return `---\nname: ${name}\ndescription: ${oneLine(description)}\n---\n\n${String(body || '').trim()}\n`;
}

function writeMarker(dir, marker) {
  fs.writeFileSync(path.join(dir, SOURCE_FILE), JSON.stringify(marker) + '\n');
}

function createSkill({ name, description, body }, dir = SKILLS_DIR) {
  name = String(name || '').trim().toLowerCase();
  if (!SKILL_NAME.test(name)) return { ok: false, error: 'Use lowercase letters, numbers and hyphens for the name (for example "meeting-notes").' };
  if (!oneLine(description)) return { ok: false, error: 'Add a short description. It tells the assistant when to use the skill.' };
  if (!String(body || '').trim()) return { ok: false, error: 'Add the instructions the assistant should follow.' };
  const target = path.join(dir, name);
  if (fs.existsSync(target)) return { ok: false, error: `A skill named "${name}" already exists.` };
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'SKILL.md'), skillText({ name, description, body }));
  writeMarker(target, { source: 'user' });
  return { ok: true, name };
}

// Only skills you created or imported can be edited; installed/bundled ones are view-only.
function updateSkill(folder, { description, body }, dir = SKILLS_DIR) {
  const target = path.resolve(dir, String(folder));
  if (!target.startsWith(path.resolve(dir) + path.sep) || !fs.existsSync(path.join(target, 'SKILL.md'))) return { ok: false, error: 'Skill not found.' };
  const marker = readMarker(target);
  if (marker.source && marker.source !== 'user') return { ok: false, error: 'This skill is read-only. Copy it into a new skill to change it.' };
  if (!oneLine(description) || !String(body || '').trim()) return { ok: false, error: 'Description and instructions are required.' };
  const { meta } = parseFrontmatter(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8'));
  fs.writeFileSync(path.join(target, 'SKILL.md'), skillText({ name: meta.name || folder, description, body }));
  return { ok: true };
}

function readSkillText(folder, dir = SKILLS_DIR) {
  const target = path.resolve(dir, String(folder));
  if (!target.startsWith(path.resolve(dir) + path.sep)) return null;
  return safeRead(path.join(target, 'SKILL.md'));
}

function removeSkill(folder, dir = SKILLS_DIR) {
  const target = path.resolve(dir, String(folder));
  if (!target.startsWith(path.resolve(dir) + path.sep) || !fs.existsSync(target)) return { ok: false };
  const marker = readMarker(target);
  fs.rmSync(target, { recursive: true, force: true });
  return { ok: true, bundled: !!marker.bundled };
}

// Import a skill folder (must contain SKILL.md) from anywhere on disk.
function importSkillFolder(src, dir = SKILLS_DIR) {
  const text = safeRead(path.join(src, 'SKILL.md'));
  if (text == null) return { ok: false, error: 'That folder has no SKILL.md, so it is not a skill.' };
  const { meta } = parseFrontmatter(text);
  const name = String(meta.name || path.basename(src)).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!SKILL_NAME.test(name)) return { ok: false, error: 'Could not work out a valid skill name from that folder.' };
  const target = path.join(dir, name);
  if (fs.existsSync(target)) return { ok: false, error: `A skill named "${name}" already exists. Remove it first to replace it.` };
  fs.mkdirSync(dir, { recursive: true });
  fs.cpSync(src, target, { recursive: true, filter: (s) => !['node_modules', '.git', '__pycache__'].includes(path.basename(s)) });
  writeMarker(target, { source: 'user', imported: true });
  return { ok: true, name };
}
function loadAllAgents(disabled = []) {
  const all = loadAgents(AGENTS_DIR, '');
  for (const p of listPlugins(disabled)) if (p.enabled) all.push(...p.agents);
  return all;
}

// Copy a plugin folder into ~/.agentdesk/plugins. Returns { ok, name } or { ok:false, error }.
function installPlugin(srcDir, dir = PLUGINS_DIR) {
  const manifest = readJSON(path.join(srcDir, 'plugin.json'));
  const hasContent = fs.existsSync(path.join(srcDir, 'skills')) || fs.existsSync(path.join(srcDir, 'agents')) ||
    (manifest && manifest.mcpServers) || fs.existsSync(path.join(srcDir, '.mcp.json'));
  if (!manifest && !hasContent) {
    return { ok: false, error: 'This folder is not a plugin: it needs a plugin.json, or skills/, agents/ or .mcp.json inside.' };
  }
  const id = String((manifest && manifest.name) || path.basename(srcDir)).replace(/[^a-zA-Z0-9._-]/g, '-');
  if (!id || id.startsWith('.')) return { ok: false, error: 'Invalid plugin name.' };
  const dest = path.join(dir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(srcDir, dest, { recursive: true, filter: (s) => path.basename(s) !== 'node_modules' && path.basename(s) !== '.git' });
  return { ok: true, name: id };
}

function removePlugin(id, dir = PLUGINS_DIR) {
  const dest = path.resolve(dir, id);
  if (!dest.startsWith(path.resolve(dir) + path.sep)) return false;   // never leave the plugins folder
  fs.rmSync(dest, { recursive: true, force: true });
  return true;
}

// Copy bundled skills into ~/.agentdesk/skills. Skips ones already there, and ones the user removed
// on purpose (`skip`), so a deleted skill never comes back. Returns the names that were copied.
function seedBundledSkills(samplesDir, skip = [], dir = SKILLS_DIR) {
  const copied = [];
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const e of fs.readdirSync(path.join(samplesDir, 'skills'), { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.') || skip.includes(e.name)) continue;
      const target = path.join(dir, e.name);
      if (fs.existsSync(target)) continue;
      fs.cpSync(path.join(samplesDir, 'skills', e.name), target, { recursive: true });
      copied.push(e.name);
    }
  } catch (err) {
    console.error('seedBundledSkills failed', err);
  }
  return copied;
}

// First run: create the folders and copy the sample agents (only when there are none yet).
function seedDefaults(samplesDir) {
  try {
    fs.mkdirSync(SKILLS_DIR, { recursive: true });
    fs.mkdirSync(AGENTS_DIR, { recursive: true });
    fs.mkdirSync(PLUGINS_DIR, { recursive: true });
    if (fs.readdirSync(AGENTS_DIR).length === 0) {
      fs.cpSync(path.join(samplesDir, 'agents'), AGENTS_DIR, { recursive: true });
    }
  } catch (e) {
    console.error('seedDefaults failed', e);
  }
}

module.exports = {
  HOME, SKILLS_DIR, AGENTS_DIR, PLUGINS_DIR,
  parseFrontmatter, loadSkills, loadAgents, loadAllSkills, loadAllAgents,
  listPlugins, installPlugin, removePlugin, seedDefaults, seedBundledSkills,
  createSkill, updateSkill, readSkillText, removeSkill, importSkillFolder, writeMarker, readMarker, SOURCE_FILE, SKILL_NAME,
};
