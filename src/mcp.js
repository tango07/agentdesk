// MCP (Model Context Protocol) client manager: starts stdio servers and exposes their tools to the agent.
const path = require('path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport, getDefaultEnvironment } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { SSEClientTransport } = require('@modelcontextprotocol/sdk/client/sse.js');

const withTimeout = (p, ms, what) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms);
  p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
});

// GUI apps on macOS don't inherit the shell PATH, so `npx`/`node`/`uvx` are often not found.
function augmentedPath() {
  const extra = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/usr/bin', '/bin'];
  const cur = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  return [...cur, ...extra.filter((e) => !cur.includes(e))].join(path.delimiter);
}

function toolName(server, tool, used) {
  let n = `mcp__${server}__${tool}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  let i = 2;
  const base = n;
  while (used.has(n)) n = base.slice(0, 60) + '_' + i++;
  used.add(n);
  return n;
}

class McpManager {
  constructor() {
    this.entries = new Map();   // server name -> { name, status, error, client, tools: [{full, name, description, schema}] }
    this.byTool = new Map();    // full tool name -> { entry, tool }
    this.sig = '';
    this.syncing = Promise.resolve();
  }

  /** configs: [{ name, command, args?, env?, cwd? }]. Idempotent: no-op when nothing changed. */
  sync(configs) {
    this.syncing = this.syncing.then(() => this._sync(configs)).catch(() => {});
    return this.syncing;
  }

  async _sync(configs) {
    const sig = JSON.stringify(configs);
    if (sig === this.sig) return;
    await this.closeAll();
    this.sig = sig;
    await Promise.all(configs.map((c) => this._start(c)));
    const used = new Set();
    for (const e of this.entries.values()) {
      for (const t of e.tools) {
        t.full = toolName(e.name, t.name, used);
        this.byTool.set(t.full, { entry: e, tool: t });
      }
    }
  }

  // Connect one client over the given transport and list its tools.
  async _connect(transport) {
    const client = new Client({ name: 'agentdesk', version: '0.1.0' });
    try {
      await withTimeout(client.connect(transport), 25000, 'connecting');
      const { tools } = await withTimeout(client.listTools(), 15000, 'listing tools');
      return { client, tools };
    } catch (err) {
      try { await client.close(); } catch {}
      throw err;
    }
  }

  async _start(c) {
    const entry = { name: c.name, status: 'connecting', error: '', client: null, tools: [] };
    this.entries.set(c.name, entry);
    try {
      let conn;
      if (c.url) {
        // Remote server: modern streamable HTTP first, then the older SSE transport.
        const url = new URL(c.url);
        const opts = c.headers && Object.keys(c.headers).length ? { requestInit: { headers: c.headers } } : {};
        try {
          conn = await this._connect(new StreamableHTTPClientTransport(url, opts));
        } catch (first) {
          try { conn = await this._connect(new SSEClientTransport(url, opts)); }
          catch { throw first; }
        }
      } else {
        if (!c.command) throw new Error('missing "command"');
        conn = await this._connect(new StdioClientTransport({
          command: c.command,
          args: c.args || [],
          cwd: c.cwd || undefined,
          env: { ...getDefaultEnvironment(), PATH: augmentedPath(), ...(c.env || {}) },
          stderr: 'ignore',
        }));
      }
      const { client, tools } = conn;
      entry.client = client;
      entry.tools = tools.map((t) => ({ name: t.name, description: t.description || '', schema: t.inputSchema || { type: 'object', properties: {} } }));
      entry.status = 'connected';
    } catch (err) {
      entry.status = 'error';
      entry.error = String(err && err.message ? err.message : err);
      try { if (entry.client) await entry.client.close(); } catch {}
      entry.client = null;
    }
  }

  toolDefs() {
    const out = [];
    for (const [full, { entry, tool }] of this.byTool) {
      out.push({
        name: full,
        description: `[${entry.name}] ${tool.description}`.slice(0, 1000),
        input_schema: tool.schema.type === 'object' ? tool.schema : { type: 'object', properties: {} },
      });
    }
    return out;
  }

  isMcpTool(name) { return this.byTool.has(name); }
  describe(name, input) {
    const m = this.byTool.get(name);
    return m ? `Use tool "${m.tool.name}" from "${m.entry.name}"` : name;
  }

  async call(name, input, signal) {
    const m = this.byTool.get(name);
    if (!m || !m.entry.client) return { content: `MCP tool unavailable: ${name}`, is_error: true };
    try {
      const res = await m.entry.client.callTool({ name: m.tool.name, arguments: input || {} }, undefined, { signal, timeout: 120000 });
      const parts = (res.content || []).map((c) => {
        if (c.type === 'text') return c.text;
        if (c.type === 'resource' && c.resource && c.resource.text) return c.resource.text;
        return `[${c.type} content not shown]`;
      });
      let text = parts.join('\n') || '(no output)';
      if (text.length > 30000) text = text.slice(0, 30000) + '\n...[truncated]';
      return { content: text, is_error: !!res.isError };
    } catch (err) {
      return { content: `MCP call failed: ${err && err.message ? err.message : err}`, is_error: true };
    }
  }

  status() {
    return [...this.entries.values()].map((e) => ({ name: e.name, status: e.status, error: e.error, tools: e.tools.length }));
  }

  async closeAll() {
    for (const e of this.entries.values()) { try { if (e.client) await e.client.close(); } catch {} }
    this.entries.clear();
    this.byTool.clear();
    this.sig = '';
  }
}

module.exports = { McpManager, augmentedPath };
