// Browse and install skills from Anthropic's public repository (github.com/anthropics/skills).
// Nothing is bundled from here: files are downloaded only when you click Install, after a license check.
const fs = require('fs');
const path = require('path');
const { parseFrontmatter, writeMarker, SKILL_NAME } = require('./skills');

const REPO = 'anthropics/skills';
const TREE_URL = `https://api.github.com/repos/${REPO}/git/trees/main?recursive=1`;
const RAW_BASE = `https://raw.githubusercontent.com/${REPO}/main/`;
const HEADERS = { 'User-Agent': 'AgentDesk', Accept: 'application/vnd.github+json' };
const LIMITS = { files: 400, bytes: 25 * 1024 * 1024 };
const CACHE_MS = 10 * 60 * 1000;

let cache = null;   // { at, list, groups }

/** 'Apache-2.0' | 'MIT' | 'restricted' (any other terms: do not copy) | 'none' (no license file) */
function classifyLicense(text) {
  if (!text || !text.trim()) return 'none';
  if (/Apache License/i.test(text) && /Version 2\.0/.test(text)) return 'Apache-2.0';
  if (/^\s*MIT License/im.test(text) && /Permission is hereby granted/i.test(text)) return 'MIT';
  return 'restricted';
}

async function getText(fetchFn, url) {
  const res = await fetchFn(url, { headers: HEADERS });
  if (!res.ok) {
    const rate = res.status === 403 || res.status === 429;
    throw new Error(rate ? 'GitHub is rate-limiting requests. Try again in a few minutes.' : `GitHub returned ${res.status} for ${url}`);
  }
  return res.text();
}

// Group the repo's file tree by skill folder: { name: { files: [{ path, size }] } }
async function getGroups(fetchFn) {
  const res = await fetchFn(TREE_URL, { headers: HEADERS });
  if (!res.ok) throw new Error(res.status === 403 || res.status === 429 ? 'GitHub is rate-limiting requests. Try again in a few minutes.' : `Could not read the skills list (GitHub ${res.status}).`);
  const json = await res.json();
  const groups = {};
  for (const e of json.tree || []) {
    if (e.type !== 'blob' || !e.path.startsWith('skills/')) continue;
    const [, name, ...rest] = e.path.split('/');
    if (!name || !rest.length) continue;
    (groups[name] = groups[name] || { files: [] }).files.push({ path: e.path, size: e.size || 0 });
  }
  for (const n of Object.keys(groups)) if (!groups[n].files.some((f) => f.path === `skills/${n}/SKILL.md`)) delete groups[n];
  return groups;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

/** [{ name, description, license, files, bytes }] sorted by name. Cached for ten minutes. */
async function listCatalog({ fetchFn = fetch, force = false } = {}) {
  if (!force && cache && Date.now() - cache.at < CACHE_MS) return cache.list;
  const groups = await getGroups(fetchFn);
  const names = Object.keys(groups).sort();
  const list = await mapLimit(names, 6, async (name) => {
    const g = groups[name];
    let description = '';
    let license = 'none';
    try { description = parseFrontmatter(await getText(fetchFn, RAW_BASE + `skills/${name}/SKILL.md`)).meta.description || ''; } catch { /* keep blank */ }
    const lic = g.files.find((f) => /^skills\/[^/]+\/LICENSE(\.txt|\.md)?$/i.test(f.path));
    if (lic) { try { license = classifyLicense(await getText(fetchFn, RAW_BASE + lic.path)); } catch { license = 'none'; } }
    return { name, description, license, files: g.files.length, bytes: g.files.reduce((a, f) => a + f.size, 0) };
  });
  cache = { at: Date.now(), list, groups };
  return list;
}

// A path from the network must stay inside the skill's own folder.
function safeRelative(prefix, repoPath) {
  const rel = repoPath.slice(prefix.length);
  const parts = rel.split('/');
  if (!rel || parts.some((p) => !p || p === '.' || p === '..' || p.includes('\\') || p.includes('\0'))) return null;
  return parts;
}

/** Download one skill into destDir/<name>. Returns { ok, name } or { ok:false, error }. */
async function installSkill(name, destDir, { fetchFn = fetch } = {}) {
  if (!SKILL_NAME.test(String(name))) return { ok: false, error: 'Invalid skill name.' };
  const target = path.join(destDir, name);
  if (fs.existsSync(target)) return { ok: false, error: `"${name}" is already installed.` };

  const list = await listCatalog({ fetchFn });
  const entry = list.find((s) => s.name === name);
  if (!entry) return { ok: false, error: `"${name}" was not found in Anthropic's repository.` };
  if (entry.license === 'restricted') return { ok: false, error: `"${name}" has restrictive license terms that do not allow copying, so it cannot be installed.` };
  const group = cache && cache.groups[name];
  if (!group) return { ok: false, error: 'Catalog is out of date. Refresh and try again.' };
  if (group.files.length > LIMITS.files || entry.bytes > LIMITS.bytes) return { ok: false, error: `"${name}" is too large to install (${group.files.length} files, ${(entry.bytes / 1048576).toFixed(1)} MB).` };

  const prefix = `skills/${name}/`;
  const tmp = path.join(destDir, `.installing-${name}-${process.pid}`);
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const f of group.files) {
      const parts = safeRelative(prefix, f.path);
      if (!parts) throw new Error(`Refusing unsafe path: ${f.path}`);
    }
    await mapLimit(group.files, 6, async (f) => {
      const parts = safeRelative(prefix, f.path);
      const res = await fetchFn(RAW_BASE + f.path.split('/').map(encodeURIComponent).join('/'), { headers: { 'User-Agent': 'AgentDesk' } });
      if (!res.ok) throw new Error(`Download failed for ${f.path} (${res.status})`);
      const file = path.join(tmp, ...parts);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    });
    writeMarker(tmp, { source: 'anthropic', license: entry.license === 'none' ? '' : entry.license, installedFrom: `github.com/${REPO}` });
    fs.renameSync(tmp, target);
    return { ok: true, name, license: entry.license };
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

// ---------- "Create with Claude": draft a skill from a one-line idea ----------
const DRAFT_SYSTEM = `You write "skills": short instruction files an AI assistant loads when a task matches.
Reply with ONLY a JSON object, no prose, with these keys:
- "name": lowercase letters, numbers and hyphens, at most 40 characters (e.g. "meeting-notes")
- "description": one sentence saying what the skill does AND when to use it
- "body": the instructions in Markdown. Imperative voice, concise, numbered steps where order matters. Include what to ask the user if key details are missing, and what a good result looks like. No front matter.`;

async function draftSkill(client, model, idea) {
  const res = await client.messages.create({
    model, max_tokens: 3000, system: DRAFT_SYSTEM,
    messages: [{ role: 'user', content: `Write a skill for: ${String(idea).slice(0, 2000)}` }],
  });
  const text = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('The model did not return a skill. Try rephrasing.');
  let obj;
  try { obj = JSON.parse(text.slice(a, b + 1)); } catch { throw new Error('The model returned something unreadable. Try again.'); }
  const name = String(obj.name || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return { name, description: String(obj.description || '').trim(), body: String(obj.body || '').trim() };
}

module.exports = { listCatalog, installSkill, classifyLicense, draftSkill, safeRelative, _resetCache: () => { cache = null; } };
