const $ = (id) => document.getElementById(id);
const messagesEl = $('messages');
const inputEl = $('input');

let convoId = newId();
let running = false;
let curText = null;      // { el, buf } for the assistant text segment being streamed
const toolEls = new Map();

function newId() { return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

// ---------- rendering helpers ----------
function scrollDown() { messagesEl.scrollTop = messagesEl.scrollHeight; }

const ICONS = { image: '🖼', pdf: '📄', text: '📎', folder: '📁' };

function chipEl(kind, label) {
  const c = document.createElement('div');
  c.className = 'chip';
  const s = document.createElement('span');
  s.textContent = (ICONS[kind] || '📎') + ' ' + label;
  c.appendChild(s);
  return c;
}

// parts: { text, chips: [{kind,label}], images: [dataUrl] }
function addUser(text, chips = [], images = []) {
  const d = document.createElement('div');
  d.className = 'msg user';
  if (chips.length) {
    const row = document.createElement('div');
    row.className = 'chips';
    for (const c of chips) row.appendChild(chipEl(c.kind, c.label));
    d.appendChild(row);
  }
  for (const src of images) {
    const img = document.createElement('img');
    img.className = 'thumb';
    img.src = src;
    d.appendChild(img);
  }
  if (text) {
    const t = document.createElement('div');
    t.textContent = text;
    d.appendChild(t);
  }
  messagesEl.appendChild(d);
  scrollDown();
}

// Turn a stored user message (string or content blocks) back into chips/images/text
function addStoredUser(content) {
  if (typeof content === 'string') return addUser(content);
  const chips = [], images = [];
  let text = '';
  for (const b of content) {
    if (b.type === 'image' && b.source && b.source.type === 'base64') {
      images.push(`data:${b.source.media_type};base64,${b.source.data}`);
    } else if (b.type === 'document') {
      // label comes from the preceding "[Attached file: …]" marker
    } else if (b.type === 'text') {
      let m;
      if ((m = b.text.match(/^\[Attached file: (.*)\]$/))) {
        chips.push({ kind: b.text.toLowerCase().endsWith('.pdf]') ? 'pdf' : 'image', label: m[1] });
      } else if ((m = b.text.match(/^<attached_file name="([^"]*)">/))) {
        chips.push({ kind: 'text', label: m[1] });
      } else if ((m = b.text.match(/^\[Folder added: (.*?)\] You now/))) {
        chips.push({ kind: 'folder', label: m[1] });
      } else {
        text += (text ? '\n' : '') + b.text;
      }
    }
  }
  addUser(text, chips, images);
}

function startText() {
  const el = document.createElement('div');
  el.className = 'msg assistant';
  messagesEl.appendChild(el);
  curText = { el, buf: '' };
}

function appendText(t) {
  if (!curText) startText();
  curText.buf += t;
  curText.el.innerHTML = renderMarkdown(curText.buf);
  scrollDown();
}

function toolLabel(name, input) {
  const i = input || {};
  if (name === 'run_command') return `$ ${i.command}`;
  if (name === 'request_folder_access') return `request_folder_access  ${i.path || ''}`;
  if (i.pattern) return `${name}  ${i.pattern}${i.path ? '  in ' + i.path : ''}`;
  if (i.path) return `${name}  ${i.path}`;
  if (i.name) return `${name}  ${i.name}`;
  return name;
}

function addTool(id, name, input) {
  curText = null;
  const d = document.createElement('details');
  d.className = 'tool';
  const s = document.createElement('summary');
  s.textContent = toolLabel(name, input);
  const pre = document.createElement('pre');
  pre.textContent = '…running';
  d.append(s, pre);
  messagesEl.appendChild(d);
  toolEls.set(id, { d, pre });
  scrollDown();
}

// live output of a running command: open the card and keep the newest lines in view
function appendToolOutput(id, text) {
  const t = toolEls.get(id);
  if (!t) return;
  if (!t.streamed) { t.streamed = true; t.pre.textContent = ''; t.d.open = true; }
  t.pre.textContent += text;
  t.pre.scrollTop = t.pre.scrollHeight;
  scrollDown();
}

function finishTool(id, content, isError) {
  const t = toolEls.get(id);
  if (!t) return;
  t.pre.textContent = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
  if (isError) t.d.classList.add('err');
}

function addApproval(evt) {
  curText = null;
  const d = document.createElement('div');
  d.className = 'approval';
  d.dataset.approval = evt.id;
  const title = document.createElement('div');
  title.className = 'approval-title';
  title.textContent = 'Permission needed: ' + evt.description;
  const pre = document.createElement('pre');
  if (evt.diff) {
    // a real before/after diff; "+" lines green, "-" lines red
    pre.className = 'diff';
    for (const line of evt.diff.split('\n')) {
      const s = document.createElement('span');
      s.className = 'dl ' + (line.startsWith('+ ') ? 'add' : line.startsWith('- ') ? 'del' : line === '@@' ? 'sep' : '');
      s.textContent = line === '@@' ? '⋯' : line;
      pre.appendChild(s);
    }
  } else {
    pre.textContent = evt.name === 'write_file' ? evt.input.content
      : evt.name === 'edit_file' ? `- ${evt.input.old_string}\n+ ${evt.input.new_string}`
      : evt.name === 'run_command' ? evt.input.command
      : JSON.stringify(evt.input, null, 2);
  }
  const row = document.createElement('div');
  row.className = 'row';
  const mk = (label, decision, cls) => {
    const b = document.createElement('button');
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = () => { window.api.respondApproval(evt.id, decision); d.remove(); };
    return b;
  };
  row.append(mk('Allow', 'allow', 'primary'));
  if (evt.alwaysLabel !== null) row.append(mk(evt.alwaysLabel || 'Always allow this run', 'always'));
  row.append(mk('Deny', 'deny'));
  d.append(title);
  if (evt.warning) { const w = document.createElement('div'); w.className = 'warning'; w.textContent = '⚠ ' + evt.warning; d.append(w); }
  d.append(pre, row);
  messagesEl.appendChild(d);
  scrollDown();
}

function addFolderRequest(evt) {
  curText = null;
  const d = document.createElement('div');
  d.className = 'approval';
  d.dataset.approval = evt.id;
  const title = document.createElement('div');
  title.className = 'approval-title';
  title.textContent = evt.path
    ? 'Allow access to this folder?'
    : 'The assistant wants access to a folder';
  d.appendChild(title);
  if (evt.path) {
    const p = document.createElement('pre');
    p.textContent = evt.path;
    d.appendChild(p);
  }
  if (evt.reason) {
    const r = document.createElement('div');
    r.className = 'muted';
    r.textContent = evt.reason;
    d.appendChild(r);
  }
  const row = document.createElement('div');
  row.className = 'row';
  const mk = (label, decision, cls) => {
    const b = document.createElement('button');
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = () => { window.api.respondApproval(evt.id, decision); d.remove(); setTimeout(refreshHeader, 400); };
    return b;
  };
  if (evt.path) row.append(mk('Allow this folder', 'allow', 'primary'), mk('Choose another…', 'choose'));
  else row.append(mk('Choose folder…', 'choose', 'primary'));
  row.append(mk('Deny', 'deny'));
  d.appendChild(row);
  messagesEl.appendChild(d);
  scrollDown();
}

function addNote(text, cls) {
  const d = document.createElement('div');
  d.className = 'note ' + (cls || '');
  d.textContent = text;
  messagesEl.appendChild(d);
  scrollDown();
}

function renderStored(messages) {
  messagesEl.innerHTML = '';
  toolEls.clear();
  curText = null;
  const results = {};
  for (const m of messages) {
    if (m.role === 'user' && Array.isArray(m.content)) {
      for (const b of m.content) if (b.type === 'tool_result') results[b.tool_use_id] = b;
    }
  }
  for (const m of messages) {
    if (m.role === 'user' && (typeof m.content === 'string' || !m.content.some((b) => b.type === 'tool_result'))) { addStoredUser(m.content); curText = null; }
    else if (m.role === 'assistant') {
      for (const b of m.content) {
        if (b.type === 'text' && b.text) { curText = null; appendText(b.text); curText = null; }
        else if (b.type === 'tool_use') {
          addTool(b.id, b.name, b.input);
          const r = results[b.id];
          if (r) finishTool(b.id, r.content, r.is_error);
        }
      }
    }
  }
  curText = null;
  scrollDown();
}

// ---------- state ----------
function setRunning(v) {
  running = v;
  $('send').classList.toggle('hidden', v);
  $('stop').classList.toggle('hidden', !v);
  inputEl.disabled = v;
  if (!v) inputEl.focus();
}

function showBanner(text) {
  const b = $('banner');
  if (!text) { b.classList.add('hidden'); return; }
  b.textContent = text;
  b.classList.remove('hidden');
}

// ---------- sidebar: sections, rows and the chat options menu ----------
let convoList = [];
let projects = [];
let showArchived = false;
let newChatProject = null;   // project a not-yet-saved chat will be created in

const currentConvo = () => convoList.find((c) => c.id === convoId);

async function refreshSidebar() {
  [convoList, projects] = await Promise.all([window.api.listConvos(), window.api.listProjects()]);
  renderSidebar();
  updateHeaderTitle();
}

function updateHeaderTitle() {
  const c = currentConvo();
  const proj = newChatProject && projects.find((p) => p.id === newChatProject);
  $('convo-title').textContent = c ? c.title || 'Untitled' : proj ? `New chat · ${proj.name}` : 'New chat';
  $('convo-menu-btn').classList.toggle('hidden', !c);
}

function sectionLabel(text, extra) {
  const h = document.createElement('div');
  h.className = 'side-label';
  const s = document.createElement('span');
  s.textContent = text;
  h.appendChild(s);
  if (extra) h.appendChild(extra);
  return h;
}

function convoRow(c) {
  const row = document.createElement('div');
  row.className = 'convo' + (c.id === convoId ? ' active' : '');
  const t = document.createElement('span');
  t.className = 'ctitle';
  t.textContent = c.title || 'Untitled';
  row.appendChild(t);
  if (c.unread) { const d = document.createElement('i'); d.className = 'dot'; d.title = 'Unread'; row.appendChild(d); }
  const more = document.createElement('button');
  more.className = 'more';
  more.textContent = '⋯';
  more.title = 'Chat options';
  more.onclick = (e) => { e.stopPropagation(); openChatMenu(c, more.getBoundingClientRect()); };
  row.appendChild(more);
  row.onclick = () => openConvo(c.id);
  row.addEventListener('contextmenu', (e) => { e.preventDefault(); openChatMenu(c, { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }); });
  return row;
}

function renderSidebar() {
  const el = $('convo-list');
  el.innerHTML = '';
  const live = convoList.filter((c) => !c.archived);
  const pinned = live.filter((c) => c.pinned);
  const rest = live.filter((c) => !c.pinned);
  const add = (label, items, extra) => { el.appendChild(sectionLabel(label, extra)); items.forEach((c) => el.appendChild(convoRow(c))); };

  if (pinned.length) add('Pinned', pinned);

  for (const p of projects) {
    const btns = document.createElement('span');
    btns.className = 'side-btns';
    const plus = document.createElement('button');
    plus.textContent = '+';
    plus.title = 'New chat in this project';
    plus.onclick = () => newChat(p.id);
    const edit = document.createElement('button');
    edit.textContent = '✎';
    edit.title = 'Edit project';
    edit.onclick = async () => { await openProjectModal(p); refreshSidebar(); };
    btns.append(plus, edit);
    const items = rest.filter((c) => c.project === p.id);
    el.appendChild(sectionLabel('📂 ' + p.name, btns));
    if (!items.length) { const e = document.createElement('div'); e.className = 'muted small empty-row'; e.textContent = 'No chats yet'; el.appendChild(e); }
    items.forEach((c) => el.appendChild(convoRow(c)));
  }

  const projectIds = new Set(projects.map((p) => p.id));
  const groups = [...new Set(rest.filter((c) => c.group && !(c.project && projectIds.has(c.project))).map((c) => c.group))].sort();
  for (const g of groups) add(g, rest.filter((c) => c.group === g && !(c.project && projectIds.has(c.project))));

  const recents = rest.filter((c) => !c.group && !(c.project && projectIds.has(c.project)));
  if (recents.length || (!pinned.length && !projects.length && !groups.length)) add('Recents', recents);

  const archived = convoList.filter((c) => c.archived);
  if (archived.length) {
    const tog = document.createElement('button');
    tog.className = 'archived-toggle';
    tog.textContent = (showArchived ? '▾ ' : '▸ ') + `Archived (${archived.length})`;
    tog.onclick = () => { showArchived = !showArchived; renderSidebar(); };
    el.appendChild(tog);
    if (showArchived) archived.forEach((c) => el.appendChild(convoRow(c)));
  }
}

async function openConvo(id) {
  if (running) return;
  const c = await window.api.getConvo(id);
  if (!c) return;
  convoId = id;
  newChatProject = null;
  if (c.unread) await window.api.updateConvo(id, { unread: false });
  if (c.agent) $('agent-select').value = c.agent;
  renderStored(c.messages);
  refreshSidebar();
  window.api.replayPending(id);   // a permission request that was only shown in the popup
}

// "Open in AgentDesk" from the popup, or a click on a system notification
window.api.onOpenConvo(async (id) => {
  if (running && id !== convoId) { addNote('Finish or stop the current run first, then open that chat from the sidebar.', 'hint'); return; }
  if (id === convoId && !running) { const c = await window.api.getConvo(id); if (c) { renderStored(c.messages); window.api.replayPending(id); refreshSidebar(); } return; }
  await openConvo(id);
});
// chats that finished while you were away get their unread dot as soon as you are back
window.addEventListener('focus', () => { refreshSidebar(); });

function newChat(projectId) {
  if (running) return;
  pending.forEach((a) => window.api.discardAttachment(a.id));
  pending = [];
  renderPending();
  convoId = newId();
  newChatProject = typeof projectId === 'string' ? projectId : null;
  messagesEl.innerHTML = '';
  const proj = newChatProject && projects.find((p) => p.id === newChatProject);
  addNote(proj ? `New chat in project "${proj.name}". Its instructions${proj.folder ? ' and folder' : ''} apply.`
    : 'Pick a workspace folder (top right) if you want me to create files or run commands.', 'hint');
  refreshSidebar();
  inputEl.focus();
}

// ---------- small modals ----------
function askText(title, initial = '', placeholder = '') {
  return new Promise((resolve) => {
    const m = $('input-modal');
    $('im-title').textContent = title;
    const inp = $('im-input');
    inp.value = initial;
    inp.placeholder = placeholder;
    m.classList.remove('hidden');
    inp.focus();
    inp.select();
    const done = (v) => {
      m.classList.add('hidden');
      $('im-ok').onclick = $('im-cancel').onclick = inp.onkeydown = null;
      resolve(v);
    };
    $('im-ok').onclick = () => done(inp.value.trim() || null);
    $('im-cancel').onclick = () => done(null);
    inp.onkeydown = (e) => {
      if (e.key === 'Enter') done(inp.value.trim() || null);
      if (e.key === 'Escape') done(null);
    };
  });
}

// Create or edit a project. Resolves to the saved project, or null if cancelled/deleted.
function openProjectModal(project) {
  return new Promise((resolve) => {
    const p = project || {};
    const m = $('project-modal');
    $('pm-name').value = p.name || '';
    $('pm-instr').value = p.instructions || '';
    let folder = p.folder || '';
    const showFolder = () => { $('pm-folder').textContent = folder || 'No folder'; };
    showFolder();
    $('pm-err').textContent = '';
    $('pm-delete').classList.toggle('hidden', !p.id);
    m.classList.remove('hidden');
    $('pm-name').focus();
    const close = (v) => { m.classList.add('hidden'); resolve(v); };
    $('pm-pick').onclick = async () => { const f = await window.api.pickFolder(); if (f) { folder = f; showFolder(); } };
    $('pm-clear').onclick = () => { folder = ''; showFolder(); };
    $('pm-cancel').onclick = () => close(null);
    $('pm-delete').onclick = async () => {
      if (!confirm(`Delete project "${p.name}"? Its chats are kept and move back to Recents.`)) return;
      await window.api.deleteProject(p.id);
      close(null);
    };
    $('pm-save').onclick = async () => {
      const r = await window.api.saveProject({ id: p.id, name: $('pm-name').value, instructions: $('pm-instr').value, folder });
      if (!r.ok) { $('pm-err').textContent = r.error; return; }
      close(r.project);
    };
  });
}

// ---------- chat options menu (sidebar ⋯, right-click, and the ⋯ by the chat title) ----------
let menuKeyHandler = null;
function closeCtxMenu() {
  const el = $('ctx-menu');
  el.classList.add('hidden');
  el.innerHTML = '';
  if (menuKeyHandler) { document.removeEventListener('keydown', menuKeyHandler, true); menuKeyHandler = null; }
}

function placeMenu(anchor) {
  const el = $('ctx-menu');
  el.style.left = '0px'; el.style.top = '0px';
  const w = el.offsetWidth, h = el.offsetHeight, pad = 8;
  let left = Math.min(anchor.left, window.innerWidth - w - pad);
  let top = anchor.bottom + 4;
  if (top + h > window.innerHeight - pad) top = Math.max(pad, anchor.top - h - 4);   // flip above if no room below
  el.style.left = Math.max(pad, left) + 'px';
  el.style.top = Math.max(pad, top) + 'px';
}

function openChatMenu(c, anchor) {
  const el = $('ctx-menu');
  const keys = {};
  let view = 'main';

  const item = (label, o = {}) => {
    const b = document.createElement('button');
    b.className = 'ctx-item' + (o.danger ? ' danger' : '');
    const l = document.createElement('span');
    l.textContent = (o.check ? '✓ ' : '') + label;
    b.appendChild(l);
    const r = document.createElement('span');
    r.className = 'ctx-key';
    r.textContent = o.chevron ? '›' : o.key === 'Backspace' ? '⌫' : o.key ? o.key.toUpperCase() : '';
    b.appendChild(r);
    b.onclick = (e) => { e.stopPropagation(); o.run(); };
    if (o.key) keys[o.key.toLowerCase()] = o.run;
    el.appendChild(b);
  };
  const sep = () => { const s = document.createElement('div'); s.className = 'ctx-sep'; el.appendChild(s); };
  const patch = async (p) => { closeCtxMenu(); await window.api.updateConvo(c.id, p); refreshSidebar(); };

  const header = (title) => {
    const h = document.createElement('button');
    h.className = 'ctx-item ctx-back';
    h.textContent = '‹ ' + title;
    h.onclick = (e) => { e.stopPropagation(); show('main'); };
    el.appendChild(h);
  };
  const searchBox = (placeholder, onInput) => {
    const i = document.createElement('input');
    i.className = 'ctx-search';
    i.placeholder = placeholder;
    i.oninput = () => onInput(i.value);
    i.onclick = (e) => e.stopPropagation();
    el.appendChild(i);
    setTimeout(() => i.focus(), 0);
    return i;
  };

  function show(v) {
    view = v;
    el.innerHTML = '';
    Object.keys(keys).forEach((k) => delete keys[k]);
    el.classList.remove('hidden');

    if (v === 'main') {
      item(c.unread ? 'Mark as read' : 'Mark as unread', { key: 'u', run: () => patch({ unread: !c.unread }) });
      sep();
      item(c.pinned ? 'Unpin' : 'Pin', { key: 'p', run: () => patch({ pinned: !c.pinned }) });
      item('Rename', { key: 'r', run: async () => {
        closeCtxMenu();
        const name = await askText('Rename chat', c.title || '');
        if (name) { await window.api.updateConvo(c.id, { title: name }); refreshSidebar(); }
      } });
      item('Add to project', { chevron: true, run: () => show('project') });
      item('Move to group', { chevron: true, run: () => show('group') });
      sep();
      item(c.archived ? 'Unarchive' : 'Archive', { key: 'a', run: () => patch({ archived: !c.archived }) });
      item('Delete', { danger: true, key: 'Backspace', run: async () => {
        closeCtxMenu();
        if (!confirm('Delete this chat? This cannot be undone.')) return;
        await window.api.deleteConvo(c.id);
        if (c.id === convoId) newChat();
        refreshSidebar();
      } });
    } else if (v === 'project') {
      header('Add to project');
      const list = document.createElement('div');
      list.className = 'ctx-list';
      const draw = (q) => {
        list.innerHTML = '';
        const mk = (label, run, o = {}) => {
          const b = document.createElement('button');
          b.className = 'ctx-item';
          b.textContent = (o.check ? '✓ ' : '') + label;
          b.onclick = (e) => { e.stopPropagation(); run(); };
          list.appendChild(b);
        };
        mk('+ New project' + (q.trim() ? `: "${q.trim()}"` : '…'), async () => {
          closeCtxMenu();
          const created = await openProjectModal({ name: q.trim() });
          if (created) await window.api.updateConvo(c.id, { project: created.id });
          refreshSidebar();
        });
        for (const p of projects.filter((x) => x.name.toLowerCase().includes(q.trim().toLowerCase()))) {
          mk(p.name, () => patch({ project: p.id }), { check: c.project === p.id });
        }
        if (c.project) mk('Remove from project', () => patch({ project: null }));
      };
      searchBox('Search or create a project', draw);
      el.appendChild(list);
      draw('');
    } else if (v === 'group') {
      header('Move to group');
      const groups = [...new Set(convoList.map((x) => x.group).filter(Boolean))].sort();
      const list = document.createElement('div');
      list.className = 'ctx-list';
      const draw = (q) => {
        list.innerHTML = '';
        const mk = (label, run, o = {}) => {
          const b = document.createElement('button');
          b.className = 'ctx-item';
          b.textContent = (o.check ? '✓ ' : '') + label;
          b.onclick = (e) => { e.stopPropagation(); run(); };
          list.appendChild(b);
        };
        const typed = q.trim();
        if (typed && !groups.some((g) => g.toLowerCase() === typed.toLowerCase())) mk(`+ New group "${typed}"`, () => patch({ group: typed }));
        else if (!typed) mk('+ New group…', async () => {
          closeCtxMenu();
          const name = await askText('New group name');
          if (name) { await window.api.updateConvo(c.id, { group: name }); refreshSidebar(); }
        });
        for (const g of groups.filter((x) => x.toLowerCase().includes(typed.toLowerCase()))) mk(g, () => patch({ group: g }), { check: c.group === g });
        if (c.group) mk('Remove from group', () => patch({ group: '' }));
      };
      searchBox('Search or create a group', draw);
      el.appendChild(list);
      draw('');
    }
    placeMenu(anchor);
  }

  closeCtxMenu();
  show('main');
  // keyboard shortcuts shown in the menu (only on the main view, never while typing in a field)
  menuKeyHandler = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeCtxMenu(); return; }
    if (view !== 'main' || (e.target && e.target.tagName === 'INPUT')) return;
    const run = keys[e.key.toLowerCase()];
    if (run) { e.preventDefault(); run(); }
  };
  document.addEventListener('keydown', menuKeyHandler, true);
}
document.addEventListener('click', (e) => { if (!e.target.closest('#ctx-menu')) closeCtxMenu(); });

$('convo-menu-btn').onclick = (e) => {
  e.stopPropagation();
  const c = currentConvo();
  if (c) openChatMenu(c, $('convo-menu-btn').getBoundingClientRect());
};

async function refreshHeader() {
  const s = await window.api.getSettings();
  const base = s.workspace ? s.workspace.split(/[\\/]/).filter(Boolean).pop() : '';
  $('workspace-btn').textContent = s.workspace ? '📁 ' + base : 'Choose workspace';
  $('workspace-btn').title = s.workspace || 'Folder the agent may read, write and run commands in';
  showBanner(s.hasKey ? '' : 'No API key yet. Open Settings and paste your Anthropic API key.');
  const [skills, agents] = await Promise.all([window.api.listSkills(), window.api.listAgents()]);
  $('skills-info').textContent = `${skills.length} skill(s), ${agents.length} agent(s) loaded`;
  const sel = $('agent-select');
  const prev = sel.value;
  sel.innerHTML = '';
  const def = document.createElement('option');
  def.value = '';
  def.textContent = 'Default assistant';
  sel.appendChild(def);
  for (const a of agents) {
    const o = document.createElement('option');
    o.value = a.name;
    o.textContent = a.name;
    o.title = a.description;
    o.dataset.model = a.model || '';
    sel.appendChild(o);
  }
  sel.value = prev;
}

// ---------- sending ----------
// ---------- attachments ----------
let pending = [];   // [{ id, name, kind, thumb? }]

function renderPending() {
  const el = $('pending');
  el.innerHTML = '';
  el.classList.toggle('hidden', pending.length === 0);
  for (const a of pending) {
    const c = chipEl(a.kind, a.name);
    const x = document.createElement('button');
    x.textContent = '×';
    x.title = 'Remove';
    x.onclick = () => { window.api.discardAttachment(a.id); pending = pending.filter((p) => p.id !== a.id); renderPending(); };
    c.appendChild(x);
    el.appendChild(c);
  }
}

function addPending(results) {
  for (const r of [].concat(results || [])) {
    if (!r) continue;
    if (r.error) addNote(r.error, 'error');
    else pending.push(r);
  }
  renderPending();
}

const MAX_BYTES = 32 * 1024 * 1024;
async function attachBrowserFiles(fileList) {
  for (const f of fileList) {
    if (f.size > MAX_BYTES) { addNote(`${f.name}: too large to attach.`, 'error'); continue; }
    addPending(await window.api.attachBlob(f.name || 'pasted-file', await f.arrayBuffer()));
  }
}

function toggleMenu(show) { $('attach-menu').classList.toggle('hidden', !show); }
$('attach-btn').onclick = (e) => { e.stopPropagation(); toggleMenu($('attach-menu').classList.contains('hidden')); };
document.addEventListener('click', () => toggleMenu(false));
$('m-files').onclick = async () => { toggleMenu(false); addPending(await window.api.attachFiles()); };
$('m-folder').onclick = async () => {
  toggleMenu(false);
  addPending(await window.api.attachFolder());
  refreshHeader();
};

// drag & drop and paste
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove('dragging'); });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  if (e.dataTransfer && e.dataTransfer.files.length) await attachBrowserFiles([...e.dataTransfer.files]);
});
inputEl.addEventListener('paste', async (e) => {
  const files = [...(e.clipboardData ? e.clipboardData.files : [])];
  if (files.length) { e.preventDefault(); await attachBrowserFiles(files); }
});

async function sendMessage() {
  const text = inputEl.value.trim();
  if ((!text && pending.length === 0) || running) return;
  const sent = pending;
  pending = [];
  renderPending();
  inputEl.value = '';
  autosize();
  addUser(text, sent.map((a) => ({ kind: a.kind, label: a.name })));
  curText = null;
  setRunning(true);
  const projectId = newChatProject;
  newChatProject = null;
  if (window.voice) window.voice.onRunStarted();
  const res = await window.api.send({ convoId, text, agentName: $('agent-select').value, attachmentIds: sent.map((a) => a.id), projectId });
  if (res && res.error) { addNote(res.error, 'error'); setRunning(false); if (window.voice) window.voice.onRunDone({ error: res.error }); }
  refreshSidebar();
}

// The popup (shown when you are in another app) can start replies in a chat too. This window does not
// stream those live: it shows "working", still shows permission cards, and reloads the chat when it is done.
function handlePopupRun(evt) {
  switch (evt.type) {
    case 'approval': addApproval(evt); break;
    case 'folder_request': addFolderRequest(evt); break;
    case 'approval_resolved': removeApprovalCard(evt.id); break;
    case 'done': case 'error':
      window.api.getConvo(convoId).then((c) => { if (c) renderStored(c.messages); setRunning(false); refreshSidebar(); });
      break;
    default: if (!running) setRunning(true);
  }
}
function removeApprovalCard(id) {
  document.querySelectorAll('[data-approval]').forEach((n) => { if (n.dataset.approval === id) n.remove(); });
}

window.api.onEvent((evt) => {
  if (evt.convoId !== convoId) return;
  if (evt.type === 'approval_resolved') { removeApprovalCard(evt.id); return; }   // answered in the other window
  if (evt.origin === 'popup') { handlePopupRun(evt); return; }
  switch (evt.type) {
    case 'text': appendText(evt.text); break;
    case 'tool_start': addTool(evt.id, evt.name, evt.input); break;
    case 'tool_output': appendToolOutput(evt.id, evt.text); break;
    case 'tool_result':
      finishTool(evt.id, evt.content, evt.is_error);
      if (evt.file && !evt.is_error) openPreview(evt.file);   // files the agent writes open in the side panel
      break;
    case 'approval': addApproval(evt); if (window.voice) window.voice.onApproval(evt); break;
    case 'folder_request': addFolderRequest(evt); if (window.voice) window.voice.onApproval(evt); break;
    case 'turn_start': curText = null; break;
    case 'error': addNote(evt.message, 'error'); setRunning(false); if (window.voice) window.voice.onRunDone({ error: evt.message }); break;
    case 'context_trimmed':
      addNote(`This chat is getting long: cleared ${evt.cleared} old tool output${evt.cleared === 1 ? '' : 's'} (${fmtTokens(Math.round(evt.chars / 3.5))} tokens) from what the assistant sees. Your view is unchanged.`, 'hint');
      break;
    case 'retry':
      // the failed attempt's partial text is dropped; the retry streams it again from the start
      if (evt.discard && curText) { curText.el.remove(); curText = null; }
      addNote(`Connection problem (${evt.reason}). Retrying ${evt.attempt}/${evt.of}…`, 'hint');
      break;
    case 'done':
      if (evt.stopped) addNote('Stopped.', 'hint');
      else if (evt.stopReason === 'max_turns') addContinueNote('I stopped after the maximum number of steps for one reply.');
      else if (evt.stopReason === 'max_tokens') addContinueNote('The reply was cut off because it reached the maximum length.');
      if (evt.usage) addUsageNote(evt.usage, evt.chatUsage);
      setRunning(false);
      refreshSidebar();
      if (window.voice) window.voice.onRunDone({ stopped: !!evt.stopped, text: evt.finalText });
      break;
  }
});

function fmtTokens(n) { return n >= 10000 ? (n / 1000).toFixed(0) + 'k' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n || 0); }

// Tokens in = fresh input + cache writes + cache reads. "cached" is the share served from the prompt cache.
function usageLine(u) {
  const inp = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
  const pct = inp ? Math.round(((u.cache_read_input_tokens || 0) / inp) * 100) : 0;
  return { inp, text: `${fmtTokens(inp)} in · ${fmtTokens(u.output_tokens || 0)} out` + (pct ? ` · ${pct}% cached` : '') };
}

function addUsageNote(u, chat) {
  const run = usageLine(u);
  if (!run.inp && !u.output_tokens) return;
  let t = 'This reply: ' + run.text;
  if (chat) t += '   |   Chat total: ' + usageLine(chat).text;
  addNote(t, 'usage hint');
}

function addContinueNote(text) {
  const d = document.createElement('div');
  d.className = 'note hint';
  d.textContent = text;
  const b = document.createElement('button');
  b.className = 'continue';
  b.textContent = 'Continue';
  b.onclick = () => { b.disabled = true; inputEl.value = 'Continue'; sendMessage(); };
  d.appendChild(b);
  messagesEl.appendChild(d);
  scrollDown();
}

function autosize() {
  inputEl.style.height = 'auto';
  inputEl.style.height = Math.min(inputEl.scrollHeight, 200) + 'px';
}

// ---------- wiring ----------
$('send').onclick = sendMessage;
$('stop').onclick = () => window.api.stop(convoId);
$('new-chat').onclick = newChat;
inputEl.addEventListener('input', autosize);
inputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendMessage(); }
});
// choosing an agent that declares a model preselects that model (you can still change it)
$('agent-select').onchange = async () => {
  const opt = $('agent-select').selectedOptions[0];
  if (opt && opt.dataset.model) {
    await window.api.setSettings({ model: opt.dataset.model });
    loadModels();
  }
};
$('workspace-btn').onclick = async () => { await window.api.chooseWorkspace(); refreshHeader(); };

// ---------- preview side panel ----------
const pv = { tabs: [], active: null };
const PREVIEWABLE = new Set(['html', 'svg', 'markdown', 'image', 'pdf']);
const basename = (p) => String(p).split(/[\\/]/).pop();

function showPreviewPanel(show) {
  $('preview').classList.toggle('hidden', !show);
  $('preview-toggle').textContent = show ? 'Preview ◂' : 'Preview ▸';
}

async function openPreview(file, nameOverride) {
  const r = await window.api.previewRead(file);
  let tab = pv.tabs.find((t) => t.path === file);
  const isNew = !tab;
  if (isNew) { tab = { path: file, name: nameOverride || basename(file), mode: 'view', bust: 0 }; pv.tabs.push(tab); }
  tab.bust = Date.now();
  if (r.ok) {
    Object.assign(tab, { error: null, kind: r.kind, text: r.text, url: r.url, truncated: r.truncated });
    if (isNew) tab.mode = PREVIEWABLE.has(r.kind) ? 'view' : 'code';
  } else {
    Object.assign(tab, { error: r.error, kind: 'text', text: '', url: '' });
  }
  pv.active = file;
  showPreviewPanel(true);
  renderPreview();
}

async function openSnippet(content, lang) {
  const r = await window.api.previewSnippet(content, lang);
  if (!r.ok) { addNote(r.error, 'error'); return; }
  const ext = r.path.split('.').pop();
  await openPreview(r.path, 'Snippet.' + ext);
}

function closeTab(file) {
  pv.tabs = pv.tabs.filter((t) => t.path !== file);
  if (pv.active === file) pv.active = pv.tabs.length ? pv.tabs[pv.tabs.length - 1].path : null;
  renderPreview();
  if (!pv.tabs.length) showPreviewPanel(false);
}

function renderPreview() {
  const tabsEl = $('pv-tabs');
  tabsEl.innerHTML = '';
  for (const t of pv.tabs) {
    const el = document.createElement('div');
    el.className = 'pv-tab' + (t.path === pv.active ? ' active' : '');
    el.title = t.path;
    const s = document.createElement('span');
    s.textContent = t.name;
    const x = document.createElement('button');
    x.className = 'x';
    x.textContent = '×';
    x.onclick = (e) => { e.stopPropagation(); closeTab(t.path); };
    el.append(s, x);
    el.onclick = () => { pv.active = t.path; renderPreview(); };
    tabsEl.appendChild(el);
  }
  const tab = pv.tabs.find((t) => t.path === pv.active);
  const body = $('pv-body');
  body.innerHTML = '';
  const canView = !!tab && !tab.error && PREVIEWABLE.has(tab.kind);
  $('pv-seg').classList.toggle('hidden', !canView);
  $('pv-view').classList.toggle('on', canView && tab.mode === 'view');
  $('pv-code').classList.toggle('on', canView && tab.mode === 'code');
  for (const id of ['pv-reveal', 'pv-reload', 'pv-open', 'pv-copy']) $(id).disabled = !tab;
  if (!tab) {
    body.innerHTML = '<div class="pv-empty muted">Files the assistant creates appear here.<br/>Use <b>Preview</b> on an HTML code block to see it rendered.</div>';
    return;
  }
  if (tab.error) {
    const d = document.createElement('div');
    d.className = 'pv-error';
    const m = document.createElement('div');
    m.textContent = tab.error;
    const b = document.createElement('button');
    b.textContent = 'Try again';
    b.onclick = () => openPreview(tab.path);
    d.append(m, b);
    body.appendChild(d);
    return;
  }
  const src = tab.url + (tab.url.includes('?') ? '&' : '?') + 'v=' + tab.bust;
  if (tab.mode === 'view' && tab.kind === 'html') {
    // Sandboxed without allow-same-origin: the page can run its scripts but can't touch the app.
    const f = document.createElement('iframe');
    f.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals');
    f.src = src;
    body.appendChild(f);
  } else if (tab.mode === 'view' && (tab.kind === 'svg' || tab.kind === 'image')) {
    const img = document.createElement('img');
    img.className = 'pv-img';
    img.src = src;
    body.appendChild(img);
  } else if (tab.mode === 'view' && tab.kind === 'pdf') {
    const f = document.createElement('iframe');
    f.src = src;
    body.appendChild(f);
  } else if (tab.mode === 'view' && tab.kind === 'markdown') {
    const d = document.createElement('div');
    d.className = 'pv-md msg assistant';
    d.innerHTML = renderMarkdown(tab.text);
    body.appendChild(d);
  } else {
    const pre = document.createElement('pre');
    pre.className = 'pv-code';
    pre.textContent = tab.kind === 'image' || tab.kind === 'pdf' ? '(binary file: switch to Preview)' : tab.text + (tab.truncated ? '\n…[file truncated at 1 MB]' : '');
    body.appendChild(pre);
  }
}

const activeTab = () => pv.tabs.find((t) => t.path === pv.active);
$('pv-view').onclick = () => { const t = activeTab(); if (t) { t.mode = 'view'; renderPreview(); } };
$('pv-code').onclick = () => { const t = activeTab(); if (t) { t.mode = 'code'; renderPreview(); } };
$('pv-reload').onclick = () => { const t = activeTab(); if (t) openPreview(t.path); };
$('pv-reveal').onclick = () => { const t = activeTab(); if (t) window.api.previewReveal(t.path); };
$('pv-open').onclick = () => { const t = activeTab(); if (t) window.api.previewOpen(t.path); };
$('pv-copy').onclick = () => {
  const t = activeTab();
  if (!t) return;
  navigator.clipboard.writeText(t.text || t.path);
  $('pv-copy').textContent = 'Copied';
  setTimeout(() => ($('pv-copy').textContent = 'Copy'), 1200);
};
$('pv-hide').onclick = () => showPreviewPanel(false);
$('preview-toggle').onclick = () => showPreviewPanel($('preview').classList.contains('hidden'));

// drag the left edge to resize
$('pv-resizer').addEventListener('mousedown', (e) => {
  e.preventDefault();
  document.body.classList.add('resizing');
  const move = (ev) => {
    const w = Math.min(window.innerWidth * 0.75, Math.max(320, window.innerWidth - ev.clientX));
    $('preview').style.setProperty('--pv-width', w + 'px');
  };
  const up = () => { document.body.classList.remove('resizing'); window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
});

// ---------- theme (system / light / night) ----------
const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : { matches: false };
let themeChoice = 'system';

function isDarkNow() {
  const t = document.documentElement.getAttribute('data-theme');
  return t ? t === 'dark' : !!darkQuery.matches;
}

function paintThemeControls() {
  $('theme-toggle').textContent = isDarkNow() ? '☀️' : '🌙';
  $('theme-toggle').title = isDarkNow() ? 'Switch to day mode' : 'Switch to night mode';
  document.querySelectorAll('#theme-seg button').forEach((b) => b.classList.toggle('on', b.dataset.themeChoice === themeChoice));
}

function applyTheme(choice, persist) {
  themeChoice = ['light', 'dark'].includes(choice) ? choice : 'system';
  if (themeChoice === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', themeChoice);
  try { localStorage.setItem('agentdesk-theme', themeChoice); } catch { /* ignore */ }
  if (persist) window.api.setTheme(themeChoice);   // also switches native dialogs/scrollbars
  paintThemeControls();
}

$('theme-toggle').onclick = () => applyTheme(isDarkNow() ? 'light' : 'dark', true);
document.querySelectorAll('#theme-seg button').forEach((b) => { b.onclick = () => applyTheme(b.dataset.themeChoice, true); });
if (darkQuery.addEventListener) darkQuery.addEventListener('change', paintThemeControls);

// ---------- model picker ----------
// A custom in-app menu (not a native <select>): native popups are drawn by macOS and can spill outside the window.
let modelState = { models: [], current: '' };

// "Claude Sonnet 5.5" -> "Sonnet 5.5"; a short hint for the well-known families.
const shortModelName = (m) => (m.name || m.id).replace(/^Claude\s+/i, '');
function modelHint(m) {
  const s = (m.id + ' ' + m.name).toLowerCase();
  if (s.includes('opus')) return 'For complex work and everyday tasks';
  if (s.includes('sonnet')) return 'Most efficient for simpler tasks';
  if (s.includes('haiku')) return 'Fastest for quick answers';
  return '';
}

function renderModelMenu() {
  const { models, current } = modelState;
  const cur = models.find((m) => m.id === current);
  $('model-btn').textContent = (cur ? shortModelName(cur) : current || 'Choose model') + ' ▾';
  $('model-btn').title = current;
  const menu = $('model-menu');
  menu.innerHTML = '';
  for (const m of models) {
    const b = document.createElement('button');
    b.className = m.id === current ? 'sel' : '';
    b.title = m.id;   // the raw id is only a hover tooltip, not repeated in the list
    const text = document.createElement('span');
    text.className = 'mtext';
    const n = document.createElement('span');
    n.className = 'mname';
    n.textContent = shortModelName(m);
    text.appendChild(n);
    const hint = modelHint(m);
    if (hint) {
      const h = document.createElement('span');
      h.className = 'mhint';
      h.textContent = hint;
      text.appendChild(h);
    }
    b.appendChild(text);
    if (m.id === current) {
      const tick = document.createElement('span');
      tick.className = 'tick';
      tick.textContent = '✓';
      b.appendChild(tick);
    }
    b.onclick = async (e) => {
      e.stopPropagation();
      modelState.current = m.id;
      await window.api.setSettings({ model: m.id });
      renderModelMenu();
      menu.classList.add('hidden');
    };
    menu.appendChild(b);
  }
}

async function loadModels(force) {
  modelState = await window.api.listModels(force);
  renderModelMenu();
}

// If anything ever scrolls the page sideways, snap it back so the layout can't shift.
for (const el of [document.documentElement, document.body, document.querySelector('main')]) {
  el.addEventListener('scroll', () => { if (el.scrollLeft) el.scrollLeft = 0; });
}

$('model-btn').onclick = (e) => {
  e.stopPropagation();
  const menu = $('model-menu');
  const open = menu.classList.contains('hidden');
  menu.classList.toggle('hidden', !open);
  if (open) {
    // Scroll only the menu itself to the selected model. (scrollIntoView would also scroll the page and shift the layout.)
    const sel = menu.querySelector('.sel');
    if (sel) menu.scrollTop = Math.max(0, sel.offsetTop - menu.clientHeight / 2 + sel.offsetHeight / 2);
    // Safety net: if the menu would still poke outside the window, nudge it back in.
    menu.style.transform = '';
    const r = menu.getBoundingClientRect();
    if (r.right > window.innerWidth - 8) menu.style.transform = `translateX(${window.innerWidth - 8 - r.right}px)`;
    else if (r.left < 8) menu.style.transform = `translateX(${8 - r.left}px)`;
  }
};
document.addEventListener('click', () => $('model-menu').classList.add('hidden'));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { $('model-menu').classList.add('hidden'); toggleMenu(false); } });

messagesEl.addEventListener('click', (e) => {
  if (e.target.classList.contains('pv-btn')) {
    const block = e.target.closest('.code');
    openSnippet(block.querySelector('code').textContent, block.dataset.lang);
    return;
  }
  if (e.target.classList.contains('copy')) {
    const code = e.target.closest('.code').querySelector('code').textContent;
    navigator.clipboard.writeText(code);
    e.target.textContent = 'Copied';
    setTimeout(() => (e.target.textContent = 'Copy'), 1200);
  }
});

// "while you are away" notification choice: applies immediately
function paintNotifySeg(mode) {
  document.querySelectorAll('#notify-seg button').forEach((b) => b.classList.toggle('on', b.dataset.notify === mode));
}
document.querySelectorAll('#notify-seg button').forEach((b) => {
  b.onclick = async () => { paintNotifySeg(b.dataset.notify); await window.api.setSettings({ notify: b.dataset.notify }); };
});
$('notify-test').onclick = () => window.api.testPopup();

// settings modal
async function openSettings() {
  const s = await window.api.getSettings();
  $('model-input').value = s.model;
  $('tokens-input').value = s.maxTokens;
  paintNotifySeg(s.notify || 'popup');
  if (window.paintVoiceSettings) window.paintVoiceSettings();
  $('key-input').value = '';
  $('key-status').textContent = s.hasKey ? '(saved securely)' : '(not set)';
  setKeyMsg('', '');
  renderFolders(s.folders || []);
  renderPlugins();
  $('settings').classList.remove('hidden');
}

async function renderPlugins() {
  const el = $('plugin-list');
  const { plugins, userMcp } = await window.api.listPlugins();
  el.innerHTML = '';
  if (!plugins.length && !userMcp.length) {
    const none = document.createElement('div');
    none.className = 'muted small';
    none.textContent = 'No plugins installed';
    el.appendChild(none);
  }
  const mcpLine = (m) => {
    const d = document.createElement('div');
    d.className = 'sub' + (m.status === 'error' ? ' err' : '');
    d.textContent = m.status === 'connected' ? `✓ MCP ${m.name}: ${m.tools} tool(s)`
      : m.status === 'error' ? `✗ MCP ${m.name}: ${m.error}`
      : `… MCP ${m.name}: ${m.status}`;
    return d;
  };
  for (const p of plugins) {
    const row = document.createElement('div');
    row.className = 'plugin-row';
    const meta = document.createElement('div');
    meta.className = 'meta';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = p.name + (p.version ? ' v' + p.version : '');
    const sub = document.createElement('div');
    sub.className = 'sub';
    sub.textContent = [p.description, `${p.skills} skill(s)`, `${p.agents} agent(s)`].filter(Boolean).join(' · ');
    meta.append(name, sub);
    if (p.enabled) for (const m of p.mcp) meta.appendChild(mcpLine(m));
    const ctrl = document.createElement('div');
    ctrl.className = 'ctrl';
    const lab = document.createElement('label');
    lab.style.fontWeight = 'normal';
    lab.style.flexDirection = 'row';
    lab.style.alignItems = 'center';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = p.enabled;
    cb.onchange = async () => { await window.api.togglePlugin(p.name, cb.checked); renderPlugins(); refreshHeader(); };
    lab.append(cb, document.createTextNode(' On'));
    const rm = document.createElement('button');
    rm.textContent = 'Remove';
    rm.onclick = async () => {
      if (!confirm(`Remove plugin "${p.name}"? Its files are deleted from your plugins folder.`)) return;
      await window.api.removePlugin(p.id);
      renderPlugins();
      refreshHeader();
    };
    ctrl.append(lab, rm);
    row.append(meta, ctrl);
    el.appendChild(row);
  }
  if (userMcp.length) {
    const row = document.createElement('div');
    row.className = 'plugin-row';
    const meta = document.createElement('div');
    meta.className = 'meta';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = 'Your MCP servers (mcp.json)';
    meta.appendChild(name);
    userMcp.forEach((m) => meta.appendChild(mcpLine(m)));
    row.appendChild(meta);
    el.appendChild(row);
  }
}
$('plugin-install').onclick = async () => {
  const r = await window.api.installPlugin();
  if (r && !r.ok) alert(r.error);
  renderPlugins();
  refreshHeader();
};
$('plugin-open').onclick = () => window.api.openPlugins();
$('plugin-reload').onclick = async () => { await window.api.reloadPlugins(); renderPlugins(); };

function setKeyMsg(text, kind) {
  const el = $('key-msg');
  el.textContent = text;
  el.className = 'key-msg ' + (kind || '') + (text ? '' : ' hidden');
}

function renderFolders(folders) {
  const el = $('folder-list');
  el.innerHTML = '';
  if (!folders.length) {
    const none = document.createElement('div');
    none.className = 'muted small';
    none.textContent = 'None yet';
    el.appendChild(none);
    return;
  }
  for (const f of folders) {
    const row = document.createElement('div');
    row.className = 'folder-row';
    const t = document.createElement('code');
    t.textContent = f;
    const x = document.createElement('button');
    x.textContent = 'Remove';
    x.onclick = async () => {
      await window.api.removeFolder(f);
      renderFolders((await window.api.getSettings()).folders || []);
      refreshHeader();
    };
    row.append(t, x);
    el.appendChild(row);
  }
}
$('open-settings').onclick = openSettings;
$('settings-close').onclick = async () => {
  await window.api.setSettings({
    model: $('model-input').value.trim() || 'claude-sonnet-5-5',
    maxTokens: parseInt($('tokens-input').value, 10) || 16000,
  });
  $('settings').classList.add('hidden');
  refreshHeader();
  loadModels();
};
$('key-save').onclick = async () => {
  const k = $('key-input').value.trim();
  if (!k) { setKeyMsg('Paste your API key first.', 'bad'); return; }
  $('key-save').disabled = true;
  setKeyMsg('Verifying key with Anthropic…', '');
  try {
    const r = await window.api.setKey(k);
    if (!r.ok) {
      setKeyMsg('✗ ' + r.error, 'bad');
    } else {
      $('key-input').value = '';
      $('key-status').textContent = '(saved securely)';
      if (r.verified) setKeyMsg('✓ Key verified and saved. You can start chatting.', 'good');
      else setKeyMsg('! ' + r.warning, 'warn');
      refreshHeader();
      loadModels(true);   // fetch the live model list with the new key
    }
  } catch (e) {
    setKeyMsg('✗ ' + e.message, 'bad');
  } finally {
    $('key-save').disabled = false;
  }
};
$('key-clear').onclick = async () => {
  await window.api.clearKey();
  $('key-status').textContent = '(not set)';
  setKeyMsg('Key removed.', '');
  refreshHeader();
};
$('open-home').onclick = () => window.api.openHome();

(async function init() {
  const st = await window.api.getSettings();
  applyTheme(st.theme, false);   // settings are the source of truth; localStorage only prevents a flash
  await refreshHeader();
  loadModels();
  newChat();
  const s = await window.api.getSettings();
  if (!s.hasKey) openSettings();
})();
