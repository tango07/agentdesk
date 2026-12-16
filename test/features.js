// Tests for attachments, plugins and MCP (uses a real MCP server over stdio).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildAttachment, folderAttachment, maxBytesFor } = require('../src/attachments');
const skills = require('../src/skills');
const { McpManager } = require('../src/mcp');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdesk-feat-'));

(async () => {
  // ---------- attachments ----------
  let a = buildAttachment('pic.PNG', Buffer.from('fakepng'));
  assert(a.ok && a.kind === 'image');
  assert.strictEqual(a.blocks[0].text, '[Attached file: pic.PNG]');
  assert.strictEqual(a.blocks[1].source.media_type, 'image/png');
  assert.strictEqual(a.blocks[1].source.data, Buffer.from('fakepng').toString('base64'));

  a = buildAttachment('doc.pdf', Buffer.from('%PDF-1.4'));
  assert(a.ok && a.kind === 'pdf' && a.blocks[1].type === 'document' && a.blocks[1].source.media_type === 'application/pdf');

  a = buildAttachment('notes.md', Buffer.from('# hello\nworld'));
  assert(a.ok && a.kind === 'text');
  assert(a.blocks[0].text.startsWith('<attached_file name="notes.md">') && a.blocks[0].text.includes('world'));

  a = buildAttachment('weird"name.txt', Buffer.from('x'));
  assert(!a.blocks[0].text.includes('weird"name'), 'quotes in file names are sanitised');

  a = buildAttachment('blob.bin', Buffer.from([1, 2, 0, 3, 4]));
  assert(!a.ok && /unsupported/.test(a.error), 'binary rejected');

  a = buildAttachment('big.txt', Buffer.alloc(400 * 1024, 'a'));
  assert(!a.ok && /300 KB/.test(a.error), 'large text rejected');

  assert(maxBytesFor('x.png') === 5 * 1024 * 1024 && maxBytesFor('x.pdf') === 32 * 1024 * 1024 && maxBytesFor('x.js') === 300 * 1024);
  assert(folderAttachment('/a/b').blocks[0].text.startsWith('[Folder added: /a/b] You now'));

  // ---------- plugins ----------
  const src = path.join(tmp, 'src-plugin');
  fs.mkdirSync(path.join(src, 'skills/s1'), { recursive: true });
  fs.mkdirSync(path.join(src, 'agents'));
  fs.writeFileSync(path.join(src, 'plugin.json'), JSON.stringify({ name: 'demo', description: 'd', version: '2.0', mcpServers: { echo: { command: 'x' } } }));
  fs.writeFileSync(path.join(src, 'skills/s1/SKILL.md'), '---\nname: s1\ndescription: skill one\n---\nbody');
  fs.writeFileSync(path.join(src, 'agents/a1.md'), '---\nname: a1\n---\nprompt');
  fs.mkdirSync(path.join(src, 'node_modules/junk'), { recursive: true });

  const pdir = path.join(tmp, 'plugins');
  let r = skills.installPlugin(src, pdir);
  assert(r.ok && r.name === 'demo');
  assert(!fs.existsSync(path.join(pdir, 'demo/node_modules')), 'node_modules not copied');

  let list = skills.listPlugins([], pdir);
  assert.strictEqual(list.length, 1);
  assert.deepStrictEqual([list[0].name, list[0].version, list[0].enabled, list[0].skills.length, list[0].agents.length], ['demo', '2.0', true, 1, 1]);
  assert.strictEqual(list[0].skills[0].source, 'demo');
  assert(list[0].mcpServers.echo);
  assert.strictEqual(skills.listPlugins(['demo'], pdir)[0].enabled, false);

  r = skills.installPlugin(src, pdir);   // reinstall = update, no error
  assert(r.ok);

  const notPlugin = path.join(tmp, 'empty');
  fs.mkdirSync(notPlugin);
  assert(!skills.installPlugin(notPlugin, pdir).ok, 'non-plugin folder rejected');

  assert.strictEqual(skills.removePlugin('../escape', pdir), false, 'cannot delete outside plugins dir');
  assert.strictEqual(skills.removePlugin('demo', pdir), true);
  assert.strictEqual(skills.listPlugins([], pdir).length, 0);

  // ---------- MCP: real server round trip ----------
  const server = path.join(__dirname, 'fixtures', 'echo-mcp-server.js');
  const mcp = new McpManager();
  await mcp.sync([
    { name: 'echo srv', command: process.execPath, args: [server], env: {}, cwd: tmp },
    { name: 'broken', command: '/definitely/not/a/command', args: [] },
  ]);
  const st = Object.fromEntries(mcp.status().map((s) => [s.name, s]));
  assert.strictEqual(st['echo srv'].status, 'connected');
  assert.strictEqual(st['echo srv'].tools, 2);
  assert.strictEqual(st.broken.status, 'error', 'bad server reported, does not crash');

  const defs = mcp.toolDefs();
  const names = defs.map((d) => d.name).sort();
  assert.deepStrictEqual(names, ['mcp__echo_srv__echo', 'mcp__echo_srv__fail']);
  assert(names.every((n) => /^[a-zA-Z0-9_-]{1,64}$/.test(n)), 'tool names valid for the API');
  assert.strictEqual(defs[0].input_schema.type, 'object');
  assert(mcp.isMcpTool('mcp__echo_srv__echo') && !mcp.isMcpTool('read_file'));

  let res = await mcp.call('mcp__echo_srv__echo', { text: 'hi' });
  assert.deepStrictEqual(res, { content: 'echo: hi', is_error: false });
  res = await mcp.call('mcp__echo_srv__fail', {});
  assert(res.is_error && res.content === 'boom');
  res = await mcp.call('mcp__nope__x', {});
  assert(res.is_error);

  const clientBefore = mcp.entries.get('echo srv').client;
  await mcp.sync([
    { name: 'echo srv', command: process.execPath, args: [server], env: {}, cwd: tmp },
    { name: 'broken', command: '/definitely/not/a/command', args: [] },
  ]);
  assert.strictEqual(mcp.entries.get('echo srv').client, clientBefore, 'unchanged config keeps connection');

  await mcp.closeAll();
  assert.strictEqual(mcp.status().length, 0);

  // ---------- preview panel backend ----------
  const prev = require('../src/preview');
  const { executeTool } = require('../src/tools');
  const pws = path.join(tmp, 'pws');
  fs.mkdirSync(pws);
  const roots = [pws];

  let w = await executeTool('write_file', { path: 'site/index.html', content: '<h1>Hi</h1>' }, { getRoots: () => roots, approve: async () => true });
  assert(!w.is_error && w.file === path.join(pws, 'site/index.html'), 'write_file reports the absolute file path');
  w = await executeTool('edit_file', { path: 'site/index.html', old_string: 'Hi', new_string: 'Yo' }, { getRoots: () => roots, approve: async () => true });
  assert(!w.is_error && w.file, 'edit_file reports the file path too');

  assert.deepStrictEqual(['a.html', 'b.SVG', 'c.md', 'd.png', 'e.pdf', 'f.js', 'g'].map(prev.kindFor), ['html', 'svg', 'markdown', 'image', 'pdf', 'text', 'text']);

  let pr = prev.readPreview(path.join(pws, 'site/index.html'), roots);
  assert(pr.ok && pr.kind === 'html' && pr.text === '<h1>Yo</h1>' && pr.url.startsWith('file://'));

  pr = prev.readPreview('/etc/hosts', roots);
  assert(!pr.ok, 'cannot preview files outside granted folders');
  pr = prev.readPreview(path.join(pws, 'missing.html'), roots);
  assert(!pr.ok && /can't be found/.test(pr.error), 'missing file gives a friendly message');
  fs.writeFileSync(path.join(pws, 'bin.dat'), Buffer.from([0, 1, 2, 0]));
  assert(!prev.readPreview(path.join(pws, 'bin.dat'), roots).ok, 'binary file refused');
  fs.writeFileSync(path.join(pws, 'p.png'), Buffer.from('x'));
  pr = prev.readPreview(path.join(pws, 'p.png'), roots);
  assert(pr.ok && pr.kind === 'image' && pr.text === '', 'images are not read as text');
  fs.writeFileSync(path.join(pws, 'big.txt'), 'a'.repeat(1.5 * 1024 * 1024));
  pr = prev.readPreview(path.join(pws, 'big.txt'), roots);
  assert(pr.ok && pr.truncated && pr.text.length === 1024 * 1024, 'large files truncated at 1 MB');

  // snippets land in the temp preview folder, which is then readable
  const snipDir = path.join(tmp, 'snips');
  const sf = prev.writeSnippet('<p>x</p>', 'html', snipDir);
  assert(sf.endsWith('.html') && fs.readFileSync(sf, 'utf8') === '<p>x</p>');
  assert(prev.readPreview(sf, [snipDir]).ok);
  assert.throws(() => prev.writeSnippet('x', 'python', snipDir), /no preview/);

  // ---------- chat options: pin / unread / rename / archive / group / project ----------
  const store = require('../src/store');
  store._setDir(path.join(tmp, 'userdata'));
  store.saveConvo({ id: 'c1', title: 'First', agent: '', messages: [{ role: 'user', content: 'hi' }] });
  store.saveConvo({ id: 'c2', title: 'Second', agent: '', messages: [] });

  const convos = store.listConvos();
  assert.deepStrictEqual(convos.map((c) => c.id).sort(), ['c1', 'c2']);
  assert(convos.every((c) => !c.pinned && !c.unread && !c.archived && c.project === null && c.group === ''));

  const before = store.getConvo('c1').updated;
  await new Promise((r) => setTimeout(r, 5));
  let u = store.updateConvo('c1', { pinned: true, unread: true, title: 'Renamed' });
  assert(u.pinned && u.unread && u.title === 'Renamed');
  assert.strictEqual(store.getConvo('c1').updated, before, 'menu changes do not reorder chats by "updated"');
  assert.strictEqual(store.getConvo('c1').messages.length, 1, 'messages untouched');
  assert.strictEqual(store.updateConvo('nope', { pinned: true }), null);

  // a running chat saving its messages must not wipe changes made from the menu meanwhile
  const stale = store.getConvo('c1');
  store.updateConvo('c1', { title: 'Renamed again', archived: true });
  stale.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'ok' }] });
  store.saveConvo(stale);
  const merged = store.getConvo('c1');
  assert.strictEqual(merged.title, 'Renamed again');
  assert.strictEqual(merged.archived, true);
  assert.strictEqual(merged.messages.length, 2, 'new messages still saved');

  // projects and groups are exclusive
  const proj = store.saveProject({ name: '  Website  ', instructions: 'Use TypeScript', folder: '/tmp/site' });
  assert(proj.id && proj.name === 'Website');
  assert.throws(() => store.saveProject({ name: '   ' }), /needs a name/);
  store.updateConvo('c2', { group: 'Ideas' });
  store.updateConvo('c2', { project: proj.id });
  let c2 = store.listConvos().find((c) => c.id === 'c2');
  assert.strictEqual(c2.project, proj.id);
  assert.strictEqual(c2.group, '', 'adding to a project clears the group');
  store.updateConvo('c2', { group: 'Ideas' });
  c2 = store.listConvos().find((c) => c.id === 'c2');
  assert(c2.group === 'Ideas' && c2.project === null, 'moving to a group clears the project');

  store.updateConvo('c2', { project: proj.id });
  proj.instructions = 'Changed';
  store.saveProject(proj);
  assert.strictEqual(store.listProjects().length, 1, 'saving an existing project updates it');
  assert.strictEqual(store.listProjects()[0].instructions, 'Changed');
  store.deleteProject(proj.id);
  assert.strictEqual(store.listProjects().length, 0);
  assert.strictEqual(store.listConvos().find((c) => c.id === 'c2').project, null, 'deleting a project keeps its chats');

  store.deleteConvo('c1');
  assert.deepStrictEqual(store.listConvos().map((c) => c.id), ['c2']);

  // ---------- skills: bundled samples, markers, create / edit / remove / import, enable ----------
  const SK = skills;
  const samples = path.join(__dirname, '..', 'samples');
  const bundled = fs.readdirSync(path.join(samples, 'skills')).filter((n) => !n.startsWith('.'));
  for (const n of ['docx', 'pdf', 'pptx', 'xlsx', 'frontend-design']) {
    assert(bundled.includes(n), `${n} is bundled`);
    const dir = path.join(samples, 'skills', n);
    assert(/Apache License/.test(fs.readFileSync(path.join(dir, 'LICENSE.txt'), 'utf8')), `${n} keeps its Apache-2.0 license file`);
    assert.strictEqual(SK.readMarker(dir).source, 'anthropic');
    const { meta } = SK.parseFrontmatter(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'));
    assert(meta.name === n && meta.description.length > 20, `${n} has name + description`);
  }
  assert(!bundled.includes('pdf-reading'), 'proprietary skill is not bundled');
  assert(!bundled.some((n) => /__pycache__/.test(n)));
  assert(!fs.readdirSync(path.join(samples, 'skills', 'docx', 'scripts')).includes('__pycache__'), 'no python caches shipped');

  const sdir = path.join(tmp, 'myskills');
  let copied = SK.seedBundledSkills(samples, ['pptx'], sdir);
  assert(copied.includes('docx') && !copied.includes('pptx'), 'skip list is respected');
  assert.deepStrictEqual(SK.seedBundledSkills(samples, ['pptx'], sdir), [], 'second run copies nothing');
  fs.writeFileSync(path.join(sdir, 'docx', 'SKILL.md'), '---\nname: docx\ndescription: edited by user\n---\nx');
  SK.seedBundledSkills(samples, [], sdir);
  assert(/edited by user/.test(fs.readFileSync(path.join(sdir, 'docx', 'SKILL.md'), 'utf8')), 'existing skills are never overwritten');
  assert(fs.existsSync(path.join(sdir, 'pptx')), 'unskipped skill is added later');

  let loaded = SK.loadSkills(sdir);
  const docx = loaded.find((k) => k.folder === 'docx');
  assert(docx.origin === 'anthropic' && docx.license === 'Apache-2.0' && docx.bundled);

  assert(!SK.createSkill({ name: 'Bad Name!', description: 'd', body: 'b' }, sdir).ok);
  assert(!SK.createSkill({ name: 'ok-name', description: '', body: 'b' }, sdir).ok);
  assert(!SK.createSkill({ name: 'ok-name', description: 'd', body: '  ' }, sdir).ok);
  assert(!SK.createSkill({ name: 'docx', description: 'd', body: 'b' }, sdir).ok, 'cannot clobber an existing skill');
  let cs = SK.createSkill({ name: 'Meeting-Notes', description: 'Summarise\nmeetings.', body: '1. Read.\n2. Summarise.' }, sdir);
  assert(cs.ok && cs.name === 'meeting-notes');
  const mine = SK.loadSkills(sdir).find((k) => k.folder === 'meeting-notes');
  assert(mine.origin === 'user' && mine.description === 'Summarise meetings.' && mine.body.includes('2. Summarise.'), 'created skill round-trips through the loader');

  assert(SK.updateSkill('meeting-notes', { description: 'New desc', body: 'New body' }, sdir).ok);
  assert.strictEqual(SK.loadSkills(sdir).find((k) => k.folder === 'meeting-notes').body.trim(), 'New body');
  assert(!SK.updateSkill('docx', { description: 'x', body: 'y' }, sdir).ok, 'installed skills are read-only');
  assert(!SK.updateSkill('../etc', { description: 'x', body: 'y' }, sdir).ok, 'edit cannot escape the skills folder');
  assert.strictEqual(SK.readSkillText('../etc', sdir), null);

  const enabledNames = (disabled) => SK.loadAllSkills([], disabled).map((k) => k.folder);   // uses the real ~/.agentdesk path
  assert(Array.isArray(enabledNames(['nothing'])));

  const imp = path.join(tmp, 'to-import');
  fs.mkdirSync(path.join(imp, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(imp, 'SKILL.md'), '---\nname: Imported Thing\ndescription: imported\n---\nbody');
  fs.writeFileSync(path.join(imp, 'helper.py'), 'print(1)');
  let im = SK.importSkillFolder(imp, sdir);
  assert(im.ok && im.name === 'imported-thing' && fs.existsSync(path.join(sdir, 'imported-thing', 'helper.py')));
  assert(!fs.existsSync(path.join(sdir, 'imported-thing', 'node_modules')));
  assert(!SK.importSkillFolder(imp, sdir).ok, 'importing twice is refused');
  assert(!SK.importSkillFolder(notPlugin, sdir).ok, 'folder without SKILL.md refused');

  let rm = SK.removeSkill('pptx', sdir);
  assert(rm.ok && rm.bundled && !fs.existsSync(path.join(sdir, 'pptx')));
  assert(!SK.removeSkill('../..', sdir).ok, 'remove cannot escape the skills folder');
  assert.strictEqual(SK.removeSkill('meeting-notes', sdir).bundled, false);

  // skill folders are readable (not writable) by the assistant, so skills can ship reference files and scripts
  const { executeTool: ex2 } = require('../src/tools');
  const skillDir = path.join(sdir, 'docx');
  const wsOnly = path.join(tmp, 'ws-only');
  fs.mkdirSync(wsOnly);
  const sctx = { getRoots: () => [wsOnly], getReadOnlyRoots: () => [skillDir], approve: async () => true };
  let rr = await ex2('read_file', { path: path.join(skillDir, 'SKILL.md') }, sctx);
  assert(!rr.is_error && rr.content.includes('edited by user'), 'skill files are readable');
  rr = await ex2('list_dir', { path: path.join(skillDir, 'scripts') }, sctx);
  assert(!rr.is_error, 'skill folders can be listed');
  rr = await ex2('write_file', { path: path.join(skillDir, 'evil.txt'), content: 'x' }, sctx);
  assert(rr.is_error && !fs.existsSync(path.join(skillDir, 'evil.txt')), 'skill folders are not writable');
  rr = await ex2('read_file', { path: path.join(sdir, 'imported-thing', 'helper.py') }, sctx);
  assert(rr.is_error, 'only enabled skill folders are readable, not the whole skills directory');
  rr = await ex2('read_file', { path: 'SKILL.md' }, { getRoots: () => [], getReadOnlyRoots: () => [skillDir], approve: async () => true });
  assert(rr.is_error, 'relative paths never resolve into a skill folder');
  rr = await ex2('load_skill', { name: 'docx' }, { getRoots: () => [], skills: [{ name: 'docx', dir: skillDir, body: 'BODY' }] });
  assert(!rr.is_error && rr.content.includes(skillDir) && rr.content.includes('read_file'), 'load_skill explains how to reach bundled files');

  // multi-line YAML descriptions (several of Anthropic's skills use them)
  const fm = (yaml) => SK.parseFrontmatter(`---\n${yaml}\n---\nbody`).meta;
  assert.strictEqual(fm('name: a\ndescription: >\n  Line one\n  line two\nlicense: x').description, 'Line one line two');
  assert.strictEqual(fm('name: a\ndescription: >-\n  Folded\n\n  more\nlicense: x').description, 'Folded more');
  assert.strictEqual(fm('description: |-\n  First\n  Second').description, 'First\nSecond');
  assert.strictEqual(fm('description:\n  plain\n  continued').description, 'plain continued');
  assert.strictEqual(fm('description: "quoted: value"\nname: z').description, 'quoted: value');
  assert.strictEqual(fm('description: >\n  Folded text\nname: after').name, 'after', 'keys after a block scalar still parse');

  // ---------- Anthropic catalog installer (fake GitHub) ----------
  const catalog = require('../src/catalog');
  assert.strictEqual(catalog.classifyLicense('Apache License\nVersion 2.0, January 2004'), 'Apache-2.0');
  assert.strictEqual(catalog.classifyLicense('MIT License\n\nPermission is hereby granted, free of charge'), 'MIT');
  assert.strictEqual(catalog.classifyLicense('© Anthropic. All rights reserved. users may not copy'), 'restricted');
  assert.strictEqual(catalog.classifyLicense(''), 'none');

  const APACHE = 'Apache License\nVersion 2.0, January 2004';
  const remote = {
    'skills/good/SKILL.md': '---\nname: good\ndescription: A good skill\n---\nDo good things.',
    'skills/good/LICENSE.txt': APACHE,
    'skills/good/scripts/run.py': 'print("hi")',
    'skills/nolic/SKILL.md': '---\nname: nolic\ndescription: No license here\n---\nbody',
    'skills/locked/SKILL.md': '---\nname: locked\ndescription: Proprietary\n---\nbody',
    'skills/locked/LICENSE.txt': 'All rights reserved. You may not reproduce or copy.',
    'skills/evil/SKILL.md': '---\nname: evil\ndescription: path trick\n---\nbody',
    'skills/evil/../../escape.txt': 'nope',
    'skills/big/SKILL.md': '---\nname: big\ndescription: huge\n---\nbody',
    'skills/notskill/README.md': 'no SKILL.md here',
  };
  const sizes = { 'skills/big/SKILL.md': 50 * 1024 * 1024 };
  let fetchCalls = 0;
  const fakeFetch = async (url) => {
    fetchCalls++;
    if (url.includes('/git/trees/')) {
      return { ok: true, status: 200, json: async () => ({ tree: [...Object.keys(remote).map((p) => ({ path: p, type: 'blob', size: sizes[p] || remote[p].length })), { path: 'skills/good', type: 'tree' }, { path: 'README.md', type: 'blob', size: 1 }] }) };
    }
    const p = decodeURIComponent(url.split('/main/')[1]);
    if (!(p in remote)) return { ok: false, status: 404, text: async () => '' };
    return { ok: true, status: 200, text: async () => remote[p], arrayBuffer: async () => Buffer.from(remote[p]) };
  };

  catalog._resetCache();
  const cat = await catalog.listCatalog({ fetchFn: fakeFetch, force: true });
  assert.deepStrictEqual(cat.map((c) => c.name), ['big', 'evil', 'good', 'locked', 'nolic'], 'only folders with SKILL.md are listed');
  assert.deepStrictEqual(cat.find((c) => c.name === 'good'), { name: 'good', description: 'A good skill', license: 'Apache-2.0', files: 3, bytes: remote['skills/good/SKILL.md'].length + APACHE.length + remote['skills/good/scripts/run.py'].length });
  assert.strictEqual(cat.find((c) => c.name === 'nolic').license, 'none');
  assert.strictEqual(cat.find((c) => c.name === 'locked').license, 'restricted');
  const callsAfterList = fetchCalls;
  await catalog.listCatalog({ fetchFn: fakeFetch });
  assert.strictEqual(fetchCalls, callsAfterList, 'catalog is cached');

  const cdir = path.join(tmp, 'installed');
  let ins = await catalog.installSkill('good', cdir, { fetchFn: fakeFetch });
  assert(ins.ok && ins.license === 'Apache-2.0');
  assert.strictEqual(fs.readFileSync(path.join(cdir, 'good/scripts/run.py'), 'utf8'), 'print("hi")', 'nested files are downloaded');
  assert.deepStrictEqual(SK.readMarker(path.join(cdir, 'good')), { source: 'anthropic', license: 'Apache-2.0', installedFrom: 'github.com/anthropics/skills' });
  assert.strictEqual(SK.loadSkills(cdir)[0].origin, 'anthropic');
  assert(!fs.readdirSync(cdir).some((n) => n.startsWith('.installing')), 'temp folder cleaned up');
  assert(!(await catalog.installSkill('good', cdir, { fetchFn: fakeFetch })).ok, 'already installed');
  assert(/restrictive license/.test((await catalog.installSkill('locked', cdir, { fetchFn: fakeFetch })).error), 'restricted license is refused');
  assert(!fs.existsSync(path.join(cdir, 'locked')));
  assert((await catalog.installSkill('nolic', cdir, { fetchFn: fakeFetch })).ok, 'no-license skills install (user is warned in the UI)');
  const ev = await catalog.installSkill('evil', cdir, { fetchFn: fakeFetch });
  assert(!ev.ok && /unsafe path/.test(ev.error) && !fs.existsSync(path.join(cdir, 'evil')) && !fs.existsSync(path.join(tmp, 'escape.txt')), 'path traversal in the file list is refused');
  assert(/too large/.test((await catalog.installSkill('big', cdir, { fetchFn: fakeFetch })).error));
  assert(!(await catalog.installSkill('../x', cdir, { fetchFn: fakeFetch })).ok && !(await catalog.installSkill('missing', cdir, { fetchFn: fakeFetch })).ok);
  assert.strictEqual(catalog.safeRelative('skills/a/', 'skills/a/b/c.txt').join('/'), 'b/c.txt');
  assert.strictEqual(catalog.safeRelative('skills/a/', 'skills/a/../x'), null);

  catalog._resetCache();
  await assert.rejects(catalog.listCatalog({ force: true, fetchFn: async () => ({ ok: false, status: 403 }) }), /rate-limiting/);

  // "Create with Claude" draft: tolerant of surrounding prose, strict about content
  const draftClient = (text) => ({ messages: { create: async () => ({ content: [{ type: 'text', text }] }) } });
  const dr = await catalog.draftSkill(draftClient('Sure!\n```json\n{"name":"Meeting Notes!","description":"Summarise meetings","body":"1. Read"}\n```'), 'm', 'meeting notes');
  assert.deepStrictEqual(dr, { name: 'meeting-notes', description: 'Summarise meetings', body: '1. Read' });
  await assert.rejects(catalog.draftSkill(draftClient('no json here'), 'm', 'x'), /did not return a skill/);
  await assert.rejects(catalog.draftSkill(draftClient('{ broken'), 'm', 'x'), /did not return|unreadable/);

  // ---------- connectors ----------
  const C = require('../src/connectors');
  assert.deepStrictEqual(C.splitArgs('-y @scope/pkg "/My Folder/x" \'a b\''), ['-y', '@scope/pkg', '/My Folder/x', 'a b']);
  assert.deepStrictEqual(C.parseEnv('A=1\n# comment\n\nB = two=2'), { A: '1', B: 'two=2' });
  assert.throws(() => C.parseEnv('oops'), /KEY=value/);
  assert.deepStrictEqual(C.parseHeaders('Authorization: Bearer x\nX-Y: a:b'), { Authorization: 'Bearer x', 'X-Y': 'a:b' });
  assert.throws(() => C.parseHeaders('nocolon'), /Name: value/);

  assert(!C.buildConnector({ name: 'bad name', type: 'local', command: 'x' }).ok, 'names cannot contain spaces');
  assert(!C.buildConnector({ name: 'a', type: 'local', command: '  ' }).ok);
  assert(!C.buildConnector({ name: 'a', type: 'remote', url: 'not a url' }).ok);
  assert(!C.buildConnector({ name: 'a', type: 'remote', url: 'http://example.com/mcp' }).ok, 'plain http only for localhost');
  assert(C.buildConnector({ name: 'a', type: 'remote', url: 'http://localhost:3000/mcp' }).ok);
  assert.deepStrictEqual(C.buildConnector({ name: 'm', type: 'local', command: 'npx', args: '-y pkg', env: 'K=v' }), { ok: true, name: 'm', config: { command: 'npx', args: ['-y', 'pkg'], env: { K: 'v' } } });
  assert.deepStrictEqual(C.buildConnector({ name: 'r', type: 'remote', url: 'https://x.io/mcp', headers: 'Authorization: Bearer t' }).config, { url: 'https://x.io/mcp/'.replace(/\/$/, ''), headers: { Authorization: 'Bearer t' } });

  const mcpFile = path.join(tmp, 'cfg', 'mcp.json');
  assert(C.saveConnector({ name: 'one', type: 'local', command: 'node', args: '"a b" c' }, { file: mcpFile }).ok);
  assert(!C.saveConnector({ name: 'one', type: 'local', command: 'node' }, { file: mcpFile }).ok, 'duplicate name refused');
  assert(C.saveConnector({ name: 'one', type: 'local', command: 'node2' }, { originalName: 'one', file: mcpFile }).ok, 'editing keeps the name');
  assert(C.saveConnector({ name: 'two', type: 'remote', url: 'https://x.io/mcp', headers: 'K: v' }, { file: mcpFile }).ok);
  assert(C.saveConnector({ name: 'one-renamed', type: 'local', command: 'node' }, { originalName: 'one', file: mcpFile }).ok);
  assert.deepStrictEqual(Object.keys(C.readConfig(mcpFile).mcpServers).sort(), ['one-renamed', 'two'], 'rename replaces the old entry');
  assert.strictEqual(fs.statSync(mcpFile).mode & 0o077, 0, 'config file is private (may hold tokens)');
  const desc = C.describeConnectors(mcpFile);
  assert.deepStrictEqual(desc.find((d) => d.name === 'two'), { name: 'two', type: 'remote', url: 'https://x.io/mcp', headers: 'K: v' });
  assert(C.removeConnector('two', mcpFile) && !C.removeConnector('two', mcpFile));
  fs.writeFileSync(mcpFile, '{ not json');
  assert.deepStrictEqual(C.readConfig(mcpFile), { mcpServers: {} }, 'corrupt config is tolerated');
  assert(C.PRESETS.every((p) => C.buildConnector(p.build('/tmp/x')).ok), 'all templates produce valid connectors');

  // ---------- remote connector: real streamable-HTTP MCP server on localhost ----------
  const http = require('http');
  const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
  const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const T = require('@modelcontextprotocol/sdk/types.js');
  const seenAuth = [];
  const httpServer = http.createServer(async (req, res) => {
    if (req.url !== '/mcp') { res.writeHead(404).end(); return; }
    seenAuth.push(req.headers.authorization);
    let body = '';
    for await (const chunk of req) body += chunk;
    const server = new Server({ name: 'remote-echo', version: '1.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler(T.ListToolsRequestSchema, async () => ({ tools: [{ name: 'shout', description: 'Uppercase', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] }));
    server.setRequestHandler(T.CallToolRequestSchema, async (r) => ({ content: [{ type: 'text', text: String(r.params.arguments.text).toUpperCase() }] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined);
  });
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  const port = httpServer.address().port;
  const rmcp = new McpManager();
  await rmcp.sync([
    { name: 'cloud', url: `http://127.0.0.1:${port}/mcp`, headers: { Authorization: 'Bearer secret-token' } },
    { name: 'dead', url: 'http://127.0.0.1:1/mcp' },
  ]);
  const rst = Object.fromEntries(rmcp.status().map((s) => [s.name, s]));
  assert.strictEqual(rst.cloud.status, 'connected', rst.cloud.error);
  assert.strictEqual(rst.dead.status, 'error', 'unreachable remote reported, not thrown');
  assert((await rmcp.call('mcp__cloud__shout', { text: 'hi' })).content === 'HI');
  assert(seenAuth.length > 0 && seenAuth.every((h) => h === 'Bearer secret-token'), 'custom headers are sent on every request');
  await rmcp.closeAll();
  await new Promise((r) => httpServer.close(r));

  // ---------- user-level store: new settings defaults exist ----------
  const defaults = store.getSettings();
  assert(Array.isArray(defaults.disabledSkills) && Array.isArray(defaults.deletedBundled) && Array.isArray(defaults.disabledConnectors));

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('Feature tests passed');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
