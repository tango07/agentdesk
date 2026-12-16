// The small floating window shown when you are in another app: shows what finished (or what needs your
// permission) and lets you answer, allow or deny right there. One card per chat, newest on top.
(function () {
  const api = window.popupApi;
  const listEl = document.getElementById('cards');
  const MAX_CARDS = 3;
  const cards = new Map();   // convoId -> { el, parts..., model }

  // ----- sizing: the window height follows the content -----
  let sizeTimer = null;
  function fit() {
    if (sizeTimer) return;
    sizeTimer = requestAnimationFrame(() => {
      sizeTimer = null;
      api.resize(Math.ceil(document.getElementById('root').offsetHeight));
    });
  }

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  function applyTheme(theme) {
    if (theme === 'light' || theme === 'dark') document.documentElement.setAttribute('data-theme', theme);
    else document.documentElement.removeAttribute('data-theme');
  }

  // ----- one card -----
  function makeCard(model) {
    const c = { model, el: el('div', 'card') };
    const head = el('div', 'card-head');
    c.title = el('div', 'card-title');
    const x = el('button', 'x', '×');
    x.title = 'Dismiss';
    x.onclick = () => removeCard(model.convoId);
    head.append(el('i', 'dot'), c.title, x);
    c.status = el('div', 'card-status');
    c.body = el('div', 'card-body');
    c.actions = el('div', 'actions');
    const reply = el('div', 'reply');
    c.input = el('textarea');
    c.input.placeholder = 'Reply here…';
    c.input.rows = 1;
    c.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendReply(c); }
    });
    c.input.addEventListener('input', () => { c.input.style.height = '30px'; c.input.style.height = Math.min(c.input.scrollHeight, 90) + 'px'; fit(); });
    c.sendBtn = el('button', 'primary', 'Send');
    c.sendBtn.onclick = () => sendReply(c);
    reply.append(c.input, c.sendBtn);
    c.reply = reply;
    c.el.append(head, c.status, c.body, c.actions, reply);
    return c;
  }

  function renderDiff(diff) {
    const pre = el('pre', 'diff');
    for (const line of diff.split('\n').slice(0, 40)) {
      const s = el('span', 'dl ' + (line.startsWith('+ ') ? 'add' : line.startsWith('- ') ? 'del' : line === '@@' ? 'sep' : ''));
      s.textContent = line === '@@' ? '⋯' : line;
      pre.appendChild(s);
    }
    return pre;
  }

  function button(label, cls, fn) {
    const b = el('button', cls || '', label);
    b.onclick = fn;
    return b;
  }

  // Redraw everything that depends on the model. The reply box is kept as is, so typing is never lost.
  function paint(c) {
    const m = c.model;
    const kind = m.approval ? 'attn' : m.running ? 'running' : m.kind === 'error' ? 'error' : 'done';
    c.el.className = 'card ' + kind;
    c.title.textContent = m.title || 'Chat';
    c.status.textContent = m.approval ? (m.approval.folder ? 'Wants folder access' : 'Needs your permission')
      : m.running ? (m.activity || 'Working…') : m.kind === 'error' ? 'Something went wrong' : 'Finished';

    c.body.textContent = '';
    if (m.echo) c.body.appendChild(el('div', 'you', 'You: ' + m.echo));
    if (m.approval) {
      const a = m.approval;
      c.body.appendChild(el('div', null, a.description || ''));
      if (a.warning) c.body.appendChild(el('div', 'warning', '⚠ ' + a.warning));
      if (a.diff) c.body.appendChild(renderDiff(a.diff));
      else if (a.name === 'run_command' && a.input) c.body.appendChild(el('pre', 'approval-box', a.input.command));
      else if (a.name === 'write_file' && a.input) c.body.appendChild(el('pre', 'approval-box', String(a.input.content || '').slice(0, 1500)));
    } else if (m.text) {
      const t = el('div');
      if (m.kind === 'error') t.textContent = m.text; else t.innerHTML = window.renderMarkdown(m.text);   // renderer escapes HTML first
      c.body.appendChild(t);
    } else if (m.running) {
      c.body.appendChild(el('div', 'you', 'Thinking…'));
    }
    c.body.style.display = c.body.childNodes.length ? '' : 'none';
    c.body.scrollTop = c.body.scrollHeight;

    c.actions.textContent = '';
    if (m.approval) {
      const a = m.approval;
      const decide = (d) => { api.respondApproval(a.id, d); m.approval = null; m.running = true; m.activity = 'Working…'; paint(c); };
      if (a.folder && !a.path) c.actions.append(button('Choose folder in app…', 'primary', () => api.openChat(m.convoId)));
      else c.actions.append(button(a.folder ? 'Allow this folder' : 'Allow', 'primary', () => decide('allow')));
      c.actions.append(button('Deny', '', () => decide('deny')));
    } else if (m.running) {
      c.actions.append(button('Stop', '', () => api.stop(m.convoId)));
    }
    c.actions.append(button('Open in AgentDesk', '', () => api.openChat(m.convoId)));
    c.sendBtn.disabled = !!m.running;
    c.input.placeholder = m.approval ? 'Allow or deny first…' : m.running ? 'Working…' : 'Reply here…';
    c.input.disabled = !!(m.running || m.approval);
    c.reply.style.display = m.approval ? 'none' : '';
    fit();
  }

  async function sendReply(c) {
    const text = c.input.value.trim();
    const m = c.model;
    if (!text || m.running || m.approval) return;
    c.input.value = '';
    c.input.style.height = '30px';
    Object.assign(m, { running: true, kind: 'running', text: '', echo: text, activity: 'Working…' });
    paint(c);
    const res = await api.send({ convoId: m.convoId, text });
    if (res && res.error) { Object.assign(m, { running: false, kind: 'error', text: res.error }); paint(c); }
  }

  function removeCard(convoId) {
    const c = cards.get(convoId);
    if (!c) return;
    c.el.remove();
    cards.delete(convoId);
    if (cards.size === 0) api.hide(); else fit();
  }

  // ----- messages from the app -----
  api.onCard((d) => {
    applyTheme(d.theme);
    let c = cards.get(d.convoId);
    if (!c) {
      c = makeCard({ convoId: d.convoId });
      cards.set(d.convoId, c);
      listEl.prepend(c.el);
      while (cards.size > MAX_CARDS) {   // keep the newest few
        const oldest = [...cards.keys()].find((k) => k !== d.convoId);
        removeCard(oldest);
      }
    }
    const m = c.model;
    m.title = d.title;
    m.echo = '';
    if (d.kind === 'approval' || d.kind === 'folder_request') {
      m.running = false; m.kind = d.kind;
      m.approval = { ...d.approval, folder: d.kind === 'folder_request' };
    } else {
      m.approval = null; m.running = false; m.kind = d.kind; m.text = d.text || '';
    }
    paint(c);
  });

  api.onClear(() => { for (const id of [...cards.keys()]) { cards.get(id).el.remove(); cards.delete(id); } });

  // Live events: replies typed in this popup stream here; permission requests from runs started in the main window arrive here too.
  api.onEvent((evt) => {
    const c = cards.get(evt.convoId);
    if (!c) return;
    const m = c.model;
    switch (evt.type) {
      case 'turn_start': if (m.running) m.text = ''; break;
      case 'text': if (m.running) { m.text += evt.text; m.activity = 'Writing…'; } break;
      case 'tool_start': if (m.running) m.activity = 'Using ' + evt.name.replace(/^mcp__/, '').replace(/__/g, ' › ') + '…'; break;
      case 'approval':
        m.running = false; m.kind = 'approval';
        m.approval = { id: evt.id, name: evt.name, description: evt.description, input: evt.input, diff: evt.diff, warning: evt.warning };
        break;
      case 'folder_request':
        m.running = false; m.kind = 'folder_request';
        m.approval = { id: evt.id, folder: true, path: evt.path, description: (evt.path || 'A folder') + (evt.reason ? ' — ' + evt.reason : '') };
        break;
      case 'approval_resolved':
        if (m.approval && m.approval.id === evt.id) { m.approval = null; m.running = true; m.activity = 'Working…'; }
        break;
      case 'done':
        m.running = false; m.approval = null; m.kind = 'done';
        if (evt.finalText != null) m.text = evt.finalText;
        else if (evt.stopped) m.text = m.text || 'Stopped.';
        break;
      case 'error': m.running = false; m.approval = null; m.kind = 'error'; m.text = evt.message; break;
      default: return;
    }
    paint(c);
  });

  api.ready();
})();
