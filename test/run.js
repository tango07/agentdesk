// Plain-node tests (no Electron, no network): tools sandboxing, skills loader, agent loop.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { executeTool } = require('../src/tools');
const { loadSkills, loadAgents, parseFrontmatter } = require('../src/skills');
const { runAgent } = require('../src/agent');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdesk-'));
const ws = path.join(tmp, 'ws');
fs.mkdirSync(ws);
const allow = async () => true;
const deny = async () => false;
const ctx = (extra = {}) => ({ getRoots: () => [ws], skills: [], approve: allow, ...extra });

(async () => {
  // --- tools ---
  let r = await executeTool('write_file', { path: 'a/b.txt', content: 'hello world' }, ctx());
  assert(!r.is_error && fs.readFileSync(path.join(ws, 'a/b.txt'), 'utf8') === 'hello world');

  r = await executeTool('read_file', { path: 'a/b.txt' }, ctx());
  assert.strictEqual(r.content, 'hello world');

  r = await executeTool('list_dir', { path: '.' }, ctx());
  assert.strictEqual(r.content, 'a/');

  r = await executeTool('edit_file', { path: 'a/b.txt', old_string: 'world', new_string: 'there' }, ctx());
  assert(!r.is_error && fs.readFileSync(path.join(ws, 'a/b.txt'), 'utf8') === 'hello there');

  r = await executeTool('edit_file', { path: 'a/b.txt', old_string: 'zzz', new_string: 'x' }, ctx());
  assert(r.is_error, 'missing old_string must error');

  r = await executeTool('read_file', { path: '../../etc/passwd' }, ctx());
  assert(r.is_error && /outside the folders the user granted/.test(r.content), 'path traversal blocked');

  r = await executeTool('read_file', { path: path.join(tmp, 'secret.txt') }, ctx());
  assert(r.is_error, 'absolute path outside workspace blocked');

  r = await executeTool('write_file', { path: 'no.txt', content: 'x' }, ctx({ approve: deny }));
  assert(r.is_error && !fs.existsSync(path.join(ws, 'no.txt')), 'denied write must not happen');

  r = await executeTool('run_command', { command: 'echo hi && pwd' }, ctx());
  assert(!r.is_error && r.content.includes('hi') && r.content.includes('ws'));

  r = await executeTool('run_command', { command: 'exit 3' }, ctx());
  assert(r.is_error && /exit code 3/.test(r.content));

  r = await executeTool('write_file', { path: 'x', content: 'y' }, { getRoots: () => [], skills: [], approve: allow });
  assert(r.is_error && /request_folder_access/.test(r.content), 'no roots -> tells model to request access');

  // --- granted folders: second root usable by absolute path; relative stays on primary ---
  const other = path.join(tmp, 'Desktop');
  fs.mkdirSync(other);
  const roots = [ws];
  const multi = (extra = {}) => ({ getRoots: () => roots, skills: [], approve: allow, ...extra });

  r = await executeTool('write_file', { path: path.join(other, 'page.html'), content: '<h1>x</h1>' }, multi());
  assert(r.is_error, 'ungranted folder is blocked');
  assert(!fs.existsSync(path.join(other, 'page.html')));

  // request_folder_access grants it, and the grant takes effect mid-run
  r = await executeTool('request_folder_access', { path: other, reason: 'test' },
    multi({ requestFolder: async (p) => { roots.push(p); return p; } }));
  assert(!r.is_error && r.content.includes(other));

  r = await executeTool('write_file', { path: path.join(other, 'page.html'), content: '<h1>x</h1>' }, multi());
  assert(!r.is_error && fs.readFileSync(path.join(other, 'page.html'), 'utf8') === '<h1>x</h1>', 'granted folder works');

  r = await executeTool('write_file', { path: 'rel.txt', content: 'r' }, multi());
  assert(fs.existsSync(path.join(ws, 'rel.txt')), 'relative path goes to primary workspace');

  r = await executeTool('read_file', { path: path.join(other, '..', 'ws2-secret') }, multi());
  assert(r.is_error, 'sibling of granted folder still blocked');

  r = await executeTool('request_folder_access', { path: other, reason: 'x' }, multi({ requestFolder: async () => null }));
  assert(r.is_error && /did not grant/.test(r.content), 'denied request is reported');

  // ~ expansion
  const { expandHome } = require('../src/tools');
  assert.strictEqual(expandHome('~/Desktop'), path.join(os.homedir(), 'Desktop'));

  r = await executeTool('load_skill', { name: 'foo' }, ctx({ skills: [{ name: 'foo', dir: '/d', body: 'BODY' }] }));
  assert(!r.is_error && r.content.includes('BODY'));

  // --- skills / agents loader ---
  const sd = path.join(tmp, 'skills/my-skill');
  fs.mkdirSync(sd, { recursive: true });
  fs.writeFileSync(path.join(sd, 'SKILL.md'), '---\nname: my-skill\ndescription: does things\n---\nStep 1');
  const skills = loadSkills(path.join(tmp, 'skills'));
  assert.deepStrictEqual([skills[0].name, skills[0].description, skills[0].body], ['my-skill', 'does things', 'Step 1']);

  const ad = path.join(tmp, 'agents');
  fs.mkdirSync(ad);
  fs.writeFileSync(path.join(ad, 'bot.md'), '---\nname: bot\nmodel: m1\n---\nYou are bot.');
  const agents = loadAgents(ad);
  assert.strictEqual(agents[0].system, 'You are bot.');
  assert.strictEqual(agents[0].model, 'm1');
  assert.deepStrictEqual(parseFrontmatter('no frontmatter').meta, {});

  // --- agent loop with a fake client: tool call, then final answer ---
  const script = [
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'write_file', input: { path: 'out.txt', content: 'made by agent' } }] },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done!' }] },
  ];
  let call = 0;
  const seenMessages = [];
  const fakeClient = {
    messages: {
      stream(params) {
        seenMessages.push(params.messages.length);
        const resp = script[call++];
        const handlers = {};
        return {
          on(evt, cb) { handlers[evt] = cb; },
          async finalMessage() {
            for (const b of resp.content) if (b.type === 'text' && handlers.text) handlers.text(b.text);
            return { ...resp, usage: {} };
          },
        };
      },
    },
  };
  const events = [];
  const messages = [{ role: 'user', content: 'make a file' }];
  const res = await runAgent({
    client: fakeClient, model: 'm', system: 's', messages, tools: [],
    onEvent: (e) => events.push(e.type),
    runTool: (b) => executeTool(b.name, b.input, ctx()),
  });
  assert.strictEqual(res.stop_reason, 'end_turn');
  assert.strictEqual(fs.readFileSync(path.join(ws, 'out.txt'), 'utf8'), 'made by agent');
  assert.deepStrictEqual(messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.strictEqual(messages[2].content[0].tool_use_id, 't1');
  assert.deepStrictEqual(events, ['turn_start', 'usage', 'tool_start', 'tool_result', 'turn_start', 'text', 'usage']);

  // abort before start
  const ac = new AbortController();
  ac.abort();
  const stopped = await runAgent({ client: fakeClient, messages: [], signal: ac.signal, onEvent() {}, runTool() {} });
  assert.strictEqual(stopped.stopped, true);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('All tests passed');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
