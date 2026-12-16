// Connectors = MCP servers you add yourself. Stored in ~/.agentdesk/mcp.json, the same shape as
// Claude Desktop's config, so you can paste entries between the two.
//   local:  { "command": "npx", "args": [...], "env": { "KEY": "value" } }
//   remote: { "url": "https://host/mcp", "headers": { "Authorization": "Bearer ..." } }
const fs = require('fs');
const path = require('path');
const { HOME } = require('./skills');

const MCP_FILE = path.join(HOME, 'mcp.json');
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,40}$/;

function readConfig(file = MCP_FILE) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { ...j, mcpServers: j && typeof j.mcpServers === 'object' && j.mcpServers ? j.mcpServers : {} };
  } catch { return { mcpServers: {} }; }
}
function writeConfig(cfg, file = MCP_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });   // may hold tokens
}

// "a --b 'c d'" -> ['a', '--b', 'c d']
function splitArgs(str) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(str || '')))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}
function parseEnv(text) {
  const env = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i < 1) throw new Error(`Environment line "${t}" should look like KEY=value.`);
    env[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return env;
}
function parseHeaders(text) {
  const h = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    const i = t.indexOf(':');
    if (i < 1) throw new Error(`Header line "${t}" should look like Name: value.`);
    h[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return h;
}

/** input: { name, type: 'local'|'remote', command, args (string), env (text), url, headers (text) } */
function buildConnector(input) {
  const name = String(input.name || '').trim();
  if (!NAME.test(name)) return { ok: false, error: 'Name: use letters, numbers, - or _ (no spaces), up to 40 characters.' };
  try {
    if (input.type === 'remote') {
      let u;
      try { u = new URL(String(input.url || '').trim()); } catch { return { ok: false, error: 'Enter a full URL, for example https://example.com/mcp.' }; }
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
      if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return { ok: false, error: 'Remote connectors must use https:// (http:// only for localhost).' };
      const headers = parseHeaders(input.headers);
      return { ok: true, name, config: { url: u.toString(), ...(Object.keys(headers).length ? { headers } : {}) } };
    }
    const command = String(input.command || '').trim();
    if (!command) return { ok: false, error: 'Enter the command that starts the server, for example npx.' };
    const args = Array.isArray(input.args) ? input.args.map(String) : splitArgs(input.args);
    const env = typeof input.env === 'object' && input.env ? input.env : parseEnv(input.env);
    return { ok: true, name, config: { command, ...(args.length ? { args } : {}), ...(Object.keys(env).length ? { env } : {}) } };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function saveConnector(input, { originalName, file = MCP_FILE } = {}) {
  const built = buildConnector(input);
  if (!built.ok) return built;
  const cfg = readConfig(file);
  if (built.name !== originalName && cfg.mcpServers[built.name]) return { ok: false, error: `A connector named "${built.name}" already exists.` };
  if (originalName && originalName !== built.name) delete cfg.mcpServers[originalName];
  cfg.mcpServers[built.name] = built.config;
  writeConfig(cfg, file);
  return { ok: true, name: built.name };
}

function removeConnector(name, file = MCP_FILE) {
  const cfg = readConfig(file);
  if (!(name in cfg.mcpServers)) return false;
  delete cfg.mcpServers[name];
  writeConfig(cfg, file);
  return true;
}

// What the UI shows for each connector, including saved text for editing
function describeConnectors(file = MCP_FILE) {
  return Object.entries(readConfig(file).mcpServers).map(([name, c]) => (c.url
    ? { name, type: 'remote', url: c.url, headers: Object.entries(c.headers || {}).map(([k, v]) => `${k}: ${v}`).join('\n') }
    : { name, type: 'local', command: c.command || '', args: (c.args || []).map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' '), env: Object.entries(c.env || {}).map(([k, v]) => `${k}=${v}`).join('\n') }));
}

// One-click starting points. They run with npx, so Node must be installed.
const PRESETS = [
  { id: 'filesystem', label: 'Filesystem', description: 'Read and write files in one folder you choose.', needsFolder: true,
    build: (folder) => ({ type: 'local', name: 'filesystem', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', folder] }) },
  { id: 'memory', label: 'Memory', description: 'A small knowledge graph the assistant can remember things in.',
    build: () => ({ type: 'local', name: 'memory', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] }) },
  { id: 'sequential-thinking', label: 'Sequential thinking', description: 'Step-by-step reasoning tool for hard problems.',
    build: () => ({ type: 'local', name: 'sequential-thinking', command: 'npx', args: ['-y', '@modelcontextprotocol/server-sequential-thinking'] }) },
];

module.exports = { MCP_FILE, readConfig, writeConfig, splitArgs, parseEnv, parseHeaders, buildConnector, saveConnector, removeConnector, describeConnectors, PRESETS };
